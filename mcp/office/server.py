#!/usr/bin/env python3
"""
Sigma office MCP server（stdio，一行一条 JSON-RPC）。

把 docx / xlsx / pdf / pptx 的确定性操作暴露成 MCP 工具：
- Word：read_docx / write_docx / edit_docx / search_docx
- Excel：read_xlsx / write_xlsx / edit_xlsx
- PDF：read_pdf（扫描页以图片块返回，交给主模型的多模态能力）
- PPT：read_pptx / convert_pptx（PPTD DSL → PPTX）

依赖按需导入：缺库时服务照常启动，调用对应工具会返回可操作的安装提示。
日志只写 stderr，stdout 只用于协议消息。
"""
from __future__ import annotations

import base64
import json
import os
import sys
from pathlib import Path
from typing import Any

# MCP stdio 协议固定是 UTF-8；中文 Windows 上 Python 默认可能是 GBK，
# 不强制会导致中文路径的请求解析失败、结果在下游变成乱码。
for stream in (sys.stdin, sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass

ROOT = Path(__file__).resolve().parent
TOOLS_DIR = ROOT / "tools"
for entry in (str(ROOT), str(TOOLS_DIR)):
    if entry not in sys.path:
        sys.path.insert(0, entry)

from base import ToolParameter  # noqa: E402

from docx_reader import ReadDocxTool  # noqa: E402
from docx_writer import WriteDocxTool  # noqa: E402
from docx_editor import EditDocxTool  # noqa: E402
from docx_search import SearchDocxTool  # noqa: E402
from xlsx_read import ReadXlsxTool  # noqa: E402
from xlsx_write import WriteXlsxTool  # noqa: E402
from xlsx_edit import EditXlsxTool  # noqa: E402
from pdf_read import ReadPdfTool  # noqa: E402
from pptx_read import ReadPptxTool  # noqa: E402
from pptx_convert import ConvertPptxTool  # noqa: E402

PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {"name": "sigma-office", "version": "0.1.0"}
MIME_BY_SUFFIX = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
}
MAX_IMAGE_ATTACHMENTS = 20


def log(message: str) -> None:
    print(f"[sigma-office] {message}", file=sys.stderr, flush=True)


def parameter_schema(parameter: ToolParameter) -> dict[str, Any]:
    schema: dict[str, Any] = {"type": parameter.type}
    if parameter.description:
        schema["description"] = parameter.description
    if parameter.enum:
        schema["enum"] = list(parameter.enum)
    if parameter.default is not None:
        schema["default"] = parameter.default
    return schema


def build_schema(parameters: list[ToolParameter]) -> dict[str, Any]:
    properties = {parameter.name: parameter_schema(parameter) for parameter in parameters}
    required = [parameter.name for parameter in parameters if parameter.required]
    schema: dict[str, Any] = {"type": "object", "properties": properties}
    if required:
        schema["required"] = required
    # 不写 additionalProperties: false：部分工具通过 **kwargs 接收合同/报告等扩展字段。
    return schema


def create_tools(cwd: str) -> dict[str, Any]:
    classes = [
        ReadDocxTool,
        WriteDocxTool,
        EditDocxTool,
        SearchDocxTool,
        ReadXlsxTool,
        WriteXlsxTool,
        EditXlsxTool,
        ReadPdfTool,
        ReadPptxTool,
        ConvertPptxTool,
    ]
    return {cls.name: cls(cwd) for cls in classes}


def tool_descriptors(tools: dict[str, Any]) -> list[dict[str, Any]]:
    descriptors = []
    for name, tool in tools.items():
        descriptors.append({
            "name": name,
            "description": tool.description,
            "inputSchema": build_schema(tool.parameters),
        })
    return descriptors


def image_blocks(details: Any) -> list[dict[str, Any]]:
    if not isinstance(details, dict):
        return []
    files = details.get("image_files")
    if not isinstance(files, list):
        return []
    blocks: list[dict[str, Any]] = []
    for raw in files[:MAX_IMAGE_ATTACHMENTS]:
        path = Path(str(raw))
        try:
            data = path.read_bytes()
        except OSError as error:
            log(f"读取页面图片失败: {path} ({error})")
            continue
        mime = MIME_BY_SUFFIX.get(path.suffix.lower(), "image/png")
        blocks.append({
            "type": "image",
            "data": base64.b64encode(data).decode("ascii"),
            "mimeType": mime,
        })
    # 图片已经进响应，临时文件不再需要；顺手清掉，避免扫描件越积越多。
    for raw in files:
        try:
            Path(str(raw)).unlink()
        except OSError:
            pass
    for parent in {Path(str(raw)).parent for raw in files}:
        if parent.name.startswith("sigma_office_pdf_"):
            try:
                parent.rmdir()
            except OSError:
                pass
    return blocks


def call_tool(tools: dict[str, Any], params: Any) -> dict[str, Any]:
    if not isinstance(params, dict):
        return {"content": [{"type": "text", "text": "tools/call 参数必须是对象"}], "isError": True}
    name = params.get("name")
    tool = tools.get(str(name)) if isinstance(name, str) else None
    if tool is None:
        return {"content": [{"type": "text", "text": f"未知工具: {name}"}], "isError": True}

    arguments = params.get("arguments")
    if arguments is None:
        arguments = {}
    if not isinstance(arguments, dict):
        return {"content": [{"type": "text", "text": "arguments 必须是对象"}], "isError": True}

    try:
        result = tool.execute(**arguments)
    except TypeError as error:
        return {"content": [{"type": "text", "text": f"参数不匹配: {error}"}], "isError": True}
    except Exception as error:  # 工具内部异常不应让 server 退出
        log(f"{name} 执行异常: {error}")
        return {"content": [{"type": "text", "text": f"执行失败: {error}"}], "isError": True}

    ok = bool(getattr(result, "success", False))
    content = str(getattr(result, "content", "") or ("" if ok else "工具执行失败"))
    details = getattr(result, "details", None)
    response: dict[str, Any] = {
        "content": [{"type": "text", "text": content}, *image_blocks(details)],
        "isError": not ok,
    }
    if isinstance(details, dict) and details:
        response["structuredContent"] = details
    return response


def send(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, default=str) + "\n")
    sys.stdout.flush()


def send_result(request_id: Any, result: Any) -> None:
    send({"jsonrpc": "2.0", "id": request_id, "result": result})


def send_error(request_id: Any, code: int, message: str) -> None:
    send({"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}})


def handle(message: dict[str, Any], tools: dict[str, Any]) -> None:
    method = message.get("method")
    request_id = message.get("id")
    if request_id is None:
        # 通知（initialized / cancelled 等）不需要回应。
        return

    if method == "initialize":
        send_result(request_id, {
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {"tools": {}},
            "serverInfo": SERVER_INFO,
        })
        return
    if method == "ping":
        send_result(request_id, {})
        return
    if method == "tools/list":
        send_result(request_id, {"tools": tool_descriptors(tools)})
        return
    if method == "tools/call":
        send_result(request_id, call_tool(tools, message.get("params")))
        return

    send_error(request_id, -32601, f"method not found: {method}")


def main() -> None:
    cwd = os.environ.get("OFFICE_CWD") or os.getcwd()
    tools = create_tools(cwd)
    log(f"就绪: {len(tools)} 个工具，cwd={cwd}")
    for line in sys.stdin:
        text = line.strip()
        if not text:
            continue
        try:
            message = json.loads(text)
        except json.JSONDecodeError:
            log("忽略非法 JSON 输入")
            continue
        if not isinstance(message, dict):
            continue
        try:
            handle(message, tools)
        except Exception as error:  # 协议层兜底
            log(f"处理消息失败: {error}")
            if message.get("id") is not None:
                send_error(message.get("id"), -32603, f"internal error: {error}")


if __name__ == "__main__":
    main()

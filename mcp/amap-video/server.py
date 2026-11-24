#!/usr/bin/env python3
"""高德地图视频 MCP server（stdio，一行一条 JSON-RPC）。

移植自 Sigma 副本的 map_video 技能：
  高德 JS API 2.0 + Playwright 逐帧截图 + ffmpeg 合成 mp4。

与 REST 版高德 MCP 的区别：
  这里需要「Web端(JS API) Key + 安全密钥 jscode」，不是 Web 服务 Key。

环境变量：
  AMAP_JS_KEY          必填，高德 Web端(JS API) Key
  AMAP_SECURITY_CODE   必填，与 JS API Key 配对的安全密钥
  FFMPEG_BIN           可选，ffmpeg 可执行文件路径；默认从 PATH 查找
"""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

for stream in (sys.stdin, sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass

ROOT = Path(__file__).resolve().parent
RENDERER = ROOT / "scripts" / "render.py"
PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {"name": "sigma-amap-video", "version": "0.1.0"}
DEFAULT_TIMEOUT_SECONDS = 3600


def log(message: str) -> None:
    print(f"[sigma-amap-video] {message}", file=sys.stderr, flush=True)


def env(name: str) -> str:
    return str(os.environ.get(name, "")).strip()


def api_key() -> str:
    return env("AMAP_JS_KEY")


def security_code() -> str:
    return env("AMAP_SECURITY_CODE")


TOOLS: list[dict[str, Any]] = [
    {
        "name": "map_video_generate",
        "description": (
            "高德真实地图视频：按 spec 渲染 mp4。支持 route（真实驾车/步行/骑行路线）、"
            "region（中国/省市行政区）、world（世界版图）、flight（航线示意）。"
            "需要高德 Web端(JS API) Key + 安全密钥；底层为高德 JS API + Playwright 逐帧截图 + ffmpeg。"
            "渲染耗时随分辨率和时长增长，长时间任务请把本 MCP 的调用超时调大或设为不设超时。"
        ),
        "inputSchema": {
            "type": "object",
            "required": ["spec", "output_path"],
            "additionalProperties": False,
            "properties": {
                "spec": {
                    "type": "object",
                    "description": (
                        "地图 spec：kind=route|region|world|flight，以及 title/subtitle/kicker/theme/"
                        "city/markers/route/region/world/flight 字段"
                    ),
                },
                "output_path": {"type": "string", "description": "输出 mp4 路径（绝对或相对当前工作目录）"},
                "duration": {"type": "number", "description": "时长秒，默认 6，范围 2~60"},
                "width": {"type": "integer", "description": "画布宽，默认 1920"},
                "height": {"type": "integer", "description": "画布高，默认 1080"},
                "fps": {"type": "integer", "description": "帧率，默认 30，范围 12~60"},
                "poster": {"type": "string", "description": "可选：同时输出一张海报 jpg"},
            },
        },
    },
    {
        "name": "map_video_status",
        "description": "查看高德地图视频配置：JS Key、安全密钥、Playwright、ffmpeg 是否就绪。",
        "inputSchema": {"type": "object", "additionalProperties": False, "properties": {}},
    },
]


def status() -> dict[str, Any]:
    ffmpeg = env("FFMPEG_BIN") or "ffmpeg"
    return {
        "provider": "amap-js-video",
        "key_configured": bool(api_key()),
        "security_code_configured": bool(security_code()),
        "playwright_available": importlib.util.find_spec("playwright") is not None,
        "ffmpeg": shutil.which(ffmpeg) or "",
        "renderer": str(RENDERER),
        "timeout_seconds": DEFAULT_TIMEOUT_SECONDS,
        "hint": (
            "需要 Web端(JS API) Key 与安全密钥，不是 Web 服务 Key；"
            "依赖 python playwright + chromium 与 ffmpeg。"
        ),
    }


def ensure_keys() -> None:
    if not api_key() or not security_code():
        raise RuntimeError(
            "未配置高德 JS API Key 或安全密钥：请在 MCP 设置 → 高德地图视频 → 凭据 中填写 "
            "AMAP_JS_KEY 和 AMAP_SECURITY_CODE。"
            "这里需要 Web端(JS API) Key + 安全密钥，不是 Web 服务 Key；"
            "如果 Key 配置了域名白名单，请允许 127.0.0.1 或清空白名单。"
        )


def validate_spec(spec: Any) -> dict[str, Any]:
    if not isinstance(spec, dict):
        raise RuntimeError("spec 必须是 JSON 对象")
    kind = str(spec.get("kind") or "region").strip().lower()
    if kind not in ("route", "region", "world", "flight"):
        raise RuntimeError("spec.kind 只能是 route / region / world / flight")
    if kind == "route":
        route = spec.get("route") or {}
        if not isinstance(route, dict) or not route.get("origin") or not route.get("destination"):
            raise RuntimeError("route 需要 origin 与 destination（地名或 [经度,纬度]）")
    if kind == "flight":
        flight = spec.get("flight") or {}
        if not isinstance(flight, dict):
            raise RuntimeError("flight 必须是对象")
        if not (flight.get("from") or spec.get("from")) or not (flight.get("to") or spec.get("to")):
            raise RuntimeError("flight 需要 from 与 to（城市名或 [经度,纬度]）")
    if kind == "region" and not isinstance(spec.get("region") or {}, dict):
        raise RuntimeError("region 必须是对象")
    if kind == "world" and not isinstance(spec.get("world") or {}, dict):
        raise RuntimeError("world 必须是对象")
    return spec


def generate(args: dict[str, Any]) -> dict[str, Any]:
    ensure_keys()
    spec = validate_spec(args.get("spec"))
    output_path = str(args.get("output_path") or "").strip()
    if not output_path:
        raise RuntimeError("output_path 不能为空")
    out = Path(output_path)
    if not out.is_absolute():
        out = Path.cwd() / out
    out = out.resolve()
    out.parent.mkdir(parents=True, exist_ok=True)

    duration = float(args.get("duration") or 6)
    duration = max(2.0, min(60.0, duration))
    width = max(320, int(args.get("width") or 1920))
    height = max(240, int(args.get("height") or 1080))
    fps = max(12, min(60, int(args.get("fps") or 30)))
    poster = str(args.get("poster") or "").strip()

    if not RENDERER.exists():
        raise RuntimeError(f"渲染器不存在: {RENDERER}")

    with tempfile.TemporaryDirectory(prefix="sigma-amap-video-") as temp:
        spec_file = Path(temp) / "spec.json"
        spec_file.write_text(json.dumps(spec, ensure_ascii=False), encoding="utf-8")
        cmd = [
            sys.executable,
            str(RENDERER),
            "--spec", str(spec_file),
            "--out", str(out),
            "--seconds", str(duration),
            "--fps", str(fps),
            "--width", str(width),
            "--height", str(height),
        ]
        if poster:
            poster_path = Path(poster)
            if not poster_path.is_absolute():
                poster_path = (Path.cwd() / poster_path).resolve()
            poster_path.parent.mkdir(parents=True, exist_ok=True)
            cmd.extend(["--poster", str(poster_path)])

        child_env = dict(os.environ)
        child_env["AMAP_JS_KEY"] = api_key()
        child_env["AMAP_SECURITY_CODE"] = security_code()
        if env("FFMPEG_BIN"):
            child_env["FFMPEG_BIN"] = env("FFMPEG_BIN")

        try:
            completed = subprocess.run(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=child_env,
                timeout=DEFAULT_TIMEOUT_SECONDS,
            )
        except subprocess.TimeoutExpired as error:
            raise RuntimeError(f"地图视频渲染超时（{DEFAULT_TIMEOUT_SECONDS} 秒）") from error

        stdout = completed.stdout.decode("utf-8", "replace")
        stderr = completed.stderr.decode("utf-8", "replace")
        if completed.returncode != 0:
            detail = (stderr or stdout).strip()
            hint = ""
            if "playwright" in detail.lower():
                hint = "\n依赖缺失：请运行 python -m pip install playwright 和 python -m playwright install chromium。"
            elif "ffmpeg" in detail.lower():
                hint = "\nffmpeg 不可用：请安装 ffmpeg，或在 MCP 配置里填写 FFMPEG_BIN。"
            elif "地图没有就绪" in detail or "INVALID_USER" in detail or "USERKEY" in detail:
                hint = "\n请检查 Key 是否为 Web端(JS API) Key、安全密钥是否配对、域名白名单是否允许 127.0.0.1。"
            raise RuntimeError(f"地图视频渲染失败（exit {completed.returncode}）：{detail[-1500:]}{hint}")

        if not out.exists() or out.stat().st_size == 0:
            raise RuntimeError("渲染器返回成功，但没有生成视频文件")

        return {
            "provider": "amap-js-video",
            "kind": str(spec.get("kind") or "region").lower(),
            "file_path": str(out),
            "bytes": out.stat().st_size,
            "duration": duration,
            "width": width,
            "height": height,
            "fps": fps,
            **({"poster": str(poster)} if poster else {}),
            "log_tail": (stdout or stderr).strip()[-800:],
        }


def send(message: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(message, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def respond(request_id: Any, result: Any) -> None:
    send({"jsonrpc": "2.0", "id": request_id, "result": result})


def respond_error(request_id: Any, code: int, message: str) -> None:
    send({"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}})


def handle(message: dict[str, Any]) -> None:
    request_id = message.get("id")
    method = message.get("method")
    params = message.get("params") or {}

    if method == "initialize":
        respond(request_id, {
            "protocolVersion": params.get("protocolVersion") or PROTOCOL_VERSION,
            "capabilities": {"tools": {}},
            "serverInfo": SERVER_INFO,
        })
        return
    if method == "notifications/initialized":
        return
    if method == "ping":
        respond(request_id, {})
        return
    if method == "tools/list":
        respond(request_id, {"tools": TOOLS})
        return
    if method == "tools/call":
        name = params.get("name")
        args = params.get("arguments") or {}
        try:
            if name == "map_video_status":
                respond(request_id, {"content": [{"type": "text", "text": json.dumps(status(), ensure_ascii=False, indent=2)}]})
                return
            if name == "map_video_generate":
                result = generate(args)
                respond(request_id, {"content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False, indent=2)}]})
                return
            respond(request_id, {"content": [{"type": "text", "text": f"未知工具: {name}"}], "isError": True})
        except Exception as error:  # noqa: BLE001 - 工具错误要回给模型
            respond(request_id, {"content": [{"type": "text", "text": str(error)}], "isError": True})
        return
    if request_id is not None:
        respond_error(request_id, -32601, f"不支持的方法: {method}")


def main() -> int:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            respond_error(None, -32700, "JSON 解析失败")
            continue
        try:
            handle(message)
        except Exception as error:  # noqa: BLE001
            log(f"未处理异常: {error}")
            if isinstance(message, dict) and message.get("id") is not None:
                respond_error(message.get("id"), -32603, str(error))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

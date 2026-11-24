from __future__ import annotations

import json
import sys
import threading
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional

EMPTY_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {},
}


@dataclass
class ToolResult:
    """工具结果：content 给模型看，data 给 UI/代码用。"""

    ok: bool
    content: str
    data: Any = None

    @classmethod
    def success(cls, content: str, data: Any = None) -> "ToolResult":
        return cls(True, content, data)

    @classmethod
    def failure(cls, content: str) -> "ToolResult":
        return cls(False, content, None)

    def to_dict(self) -> Dict[str, Any]:
        payload: Dict[str, Any] = {"ok": self.ok, "content": self.content}
        if self.data is not None:
            payload["data"] = self.data
        return payload


class ToolContext:
    """一次工具调用对应的上下文：取消检查、进度上报、日志。"""

    def __init__(
        self,
        call_id: Any,
        cancel_event: threading.Event,
        progress_fn: Callable[[str, Any], None],
    ) -> None:
        self.call_id = call_id
        self._cancel_event = cancel_event
        self._progress_fn = progress_fn

    @property
    def cancelled(self) -> bool:
        return self._cancel_event.is_set()

    def progress(self, message: str, data: Any = None) -> None:
        self._progress_fn(message, data)

    @staticmethod
    def log(message: str) -> None:
        """写 stderr，不会污染 JSON-RPC 协议流。"""
        print(message, file=sys.stderr, flush=True)


Handler = Callable[[Dict[str, Any], ToolContext], Any]


@dataclass
class Tool:
    name: str
    description: str
    handler: Handler
    input_schema: Dict[str, Any] = field(default_factory=lambda: dict(EMPTY_SCHEMA))


@dataclass
class Operation:
    """暴露给宿主的操作（等价于 Node 插件的 rpc 操作）。"""

    name: str
    description: str
    handler: Callable[[Dict[str, Any]], Any]
    input_schema: Dict[str, Any] = field(default_factory=lambda: dict(EMPTY_SCHEMA))


class Plugin:
    """一个 Python 插件的全部声明与执行入口。"""

    def __init__(
        self,
        id: str,
        name: Optional[str] = None,
        version: str = "0.1.0",
        description: str = "",
    ) -> None:
        self.id = id
        self.name = name or id
        self.version = version
        self.description = description
        self.config: Dict[str, Any] = {}
        self.tools: List[Tool] = []
        self.operations: List[Operation] = []

    def configure(self, config: Dict[str, Any]) -> None:
        """宿主在 initialize 时注入配置；插件可覆盖以做校验。"""
        self.config = config

    def tool(
        self,
        name: Optional[str] = None,
        description: str = "",
        input_schema: Optional[Dict[str, Any]] = None,
    ) -> Callable[[Handler], Handler]:
        def decorator(fn: Handler) -> Handler:
            self.add_tool(Tool(
                name=name or fn.__name__,
                description=description or (fn.__doc__ or "").strip(),
                handler=fn,
                input_schema=input_schema or dict(EMPTY_SCHEMA),
            ))
            return fn
        return decorator

    def add_tool(self, tool: Tool) -> None:
        if any(existing.name == tool.name for existing in self.tools):
            raise ValueError(f"工具名重复: {tool.name}")
        self.tools.append(tool)

    def operation(
        self,
        name: Optional[str] = None,
        description: str = "",
        input_schema: Optional[Dict[str, Any]] = None,
    ) -> Callable[[Callable[[Dict[str, Any]], Any]], Callable[[Dict[str, Any]], Any]]:
        """注册宿主可调用的操作；权限由插件 manifest 的 permissions 声明。"""

        def decorator(fn: Callable[[Dict[str, Any]], Any]) -> Callable[[Dict[str, Any]], Any]:
            if any(existing.name == (name or fn.__name__) for existing in self.operations):
                raise ValueError(f"操作名重复: {name or fn.__name__}")
            self.operations.append(Operation(
                name=name or fn.__name__,
                description=description or (fn.__doc__ or "").strip(),
                handler=fn,
                input_schema=input_schema or dict(EMPTY_SCHEMA),
            ))
            return fn
        return decorator

    def describe(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "version": self.version,
            "description": self.description,
            "tools": [
                {
                    "name": tool.name,
                    "description": tool.description,
                    "inputSchema": tool.input_schema,
                }
                for tool in self.tools
            ],
            "operations": [
                {
                    "name": operation.name,
                    "description": operation.description,
                    "inputSchema": operation.input_schema,
                }
                for operation in self.operations
            ],
        }

    def invoke(self, name: str, arguments: Dict[str, Any], context: ToolContext) -> ToolResult:
        tool = next((item for item in self.tools if item.name == name), None)
        if tool is None:
            return ToolResult.failure(f"未知工具: {name}")
        try:
            value = tool.handler(arguments or {}, context)
        except Exception as exc:  # noqa: BLE001 - 工具异常必须变成可读结果
            return ToolResult.failure(f"工具执行失败: {exc}")
        return normalize_result(value)

    def invoke_operation(self, name: str, arguments: Dict[str, Any]) -> Any:
        operation = next((item for item in self.operations if item.name == name), None)
        if operation is None:
            raise ValueError(f"未知操作: {name}")
        return operation.handler(arguments or {})


def normalize_result(value: Any) -> ToolResult:
    if isinstance(value, ToolResult):
        return value
    if isinstance(value, str):
        return ToolResult.success(value)
    if value is None:
        return ToolResult.success("(空结果)")
    if isinstance(value, dict):
        if "content" in value:
            return ToolResult(
                ok=bool(value.get("ok", True)),
                content=str(value.get("content", "")),
                data=value.get("data"),
            )
        try:
            text = json.dumps(value, ensure_ascii=False)
        except (TypeError, ValueError):
            text = str(value)
        return ToolResult.success(text, value)
    return ToolResult.success(str(value), value)

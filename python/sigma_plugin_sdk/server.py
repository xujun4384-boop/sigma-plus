from __future__ import annotations

import json
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, Optional

from .plugin import Plugin, ToolContext

PROTOCOL_VERSION = 1


class JsonRpcServer:
    """最小 JSON-RPC stdio 服务端：initialize / tool/invoke / 进度 / 取消。"""

    def __init__(self, plugin: Plugin, out=None) -> None:
        self.plugin = plugin
        self._out = out or sys.stdout
        self._lock = threading.Lock()
        self._cancel_events: Dict[Any, threading.Event] = {}
        self._executor = ThreadPoolExecutor(max_workers=8, thread_name_prefix="sigma-tool")
        self._closed = False

    def serve(self) -> None:
        try:
            for line in sys.stdin:
                if self._closed:
                    break
                text = line.strip()
                if not text:
                    continue
                try:
                    message = json.loads(text)
                except json.JSONDecodeError:
                    continue
                self._handle(message)
        finally:
            self._executor.shutdown(wait=False, cancel_futures=True)

    def _send(self, payload: Dict[str, Any]) -> None:
        line = json.dumps(payload, ensure_ascii=False)
        with self._lock:
            self._out.write(line + "\n")
            self._out.flush()

    def _respond(self, request_id: Any, result: Any = None, error: Optional[Dict[str, Any]] = None) -> None:
        message: Dict[str, Any] = {"jsonrpc": "2.0", "id": request_id}
        if error is not None:
            message["error"] = error
        else:
            message["result"] = result
        self._send(message)

    def _notify(self, method: str, params: Any) -> None:
        self._send({"jsonrpc": "2.0", "method": method, "params": params})

    def _handle(self, message: Dict[str, Any]) -> None:
        method = message.get("method")
        request_id = message.get("id")
        params = message.get("params") or {}

        if request_id is None:
            if method == "notifications/cancelled":
                event = self._cancel_events.get(params.get("requestId"))
                if event is not None:
                    event.set()
            return

        if method == "initialize":
            try:
                config = params.get("config")
                self.plugin.configure(config if isinstance(config, dict) else {})
                self._respond(request_id, {
                    "protocolVersion": PROTOCOL_VERSION,
                    "plugin": self.plugin.describe(),
                })
            except Exception as exc:  # noqa: BLE001
                self._respond(request_id, error={"code": -32603, "message": str(exc)})
            return

        if method == "ping":
            self._respond(request_id, {})
            return

        if method == "shutdown":
            self._respond(request_id, {"ok": True})
            self._closed = True
            return

        if method == "tool/invoke":
            self._start_tool(request_id, params)
            return

        if method == "operation/invoke":
            self._start_operation(request_id, params)
            return

        self._respond(request_id, error={"code": -32601, "message": f"不支持的方法: {method}"})

    def _start_operation(self, request_id: Any, params: Dict[str, Any]) -> None:
        name = str(params.get("name", ""))
        arguments = params.get("arguments") or {}
        if not isinstance(arguments, dict):
            arguments = {}

        def run() -> None:
            try:
                self._respond(request_id, self.plugin.invoke_operation(name, arguments))
            except Exception as exc:  # noqa: BLE001
                self._respond(request_id, error={"code": -32603, "message": str(exc)})

        self._executor.submit(run)

    def _start_tool(self, request_id: Any, params: Dict[str, Any]) -> None:
        name = str(params.get("name", ""))
        arguments = params.get("arguments") or {}
        if not isinstance(arguments, dict):
            arguments = {}

        event = threading.Event()
        self._cancel_events[request_id] = event

        def run() -> None:
            context = ToolContext(
                call_id=request_id,
                cancel_event=event,
                progress_fn=lambda message, data=None: self._notify(
                    "notifications/progress",
                    {"requestId": request_id, "message": message, "data": data},
                ),
            )
            try:
                result = self.plugin.invoke(name, arguments, context)
                self._respond(request_id, result.to_dict())
            except Exception as exc:  # noqa: BLE001
                self._respond(request_id, error={"code": -32603, "message": str(exc)})
            finally:
                self._cancel_events.pop(request_id, None)

        self._executor.submit(run)

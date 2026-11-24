"""Sigma Plus Python 插件 SDK。

插件作者只需要：

    from sigma_plugin_sdk import Plugin, ToolResult, ToolContext

    plugin = Plugin(id="my-plugin", name="My Plugin")

    @plugin.tool(name="my_tool", description="...", input_schema={...})
    def my_tool(args, ctx: ToolContext) -> ToolResult:
        return ToolResult.success("ok")

    @plugin.operation(name="my_action", description="...")
    def my_action(args):
        return {"ok": True}

宿主的 python 运行时会用 stdio JSON-RPC 加载这个模块。
"""

from .plugin import Operation, Plugin, Tool, ToolContext, ToolResult

__all__ = ["Operation", "Plugin", "Tool", "ToolContext", "ToolResult"]

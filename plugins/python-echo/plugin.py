from sigma_plugin_sdk import Plugin, ToolContext, ToolResult

plugin = Plugin(
    id="python-echo",
    name="Python Echo",
    version="0.1.0",
    description="Python 桥的端到端示例插件",
)


@plugin.tool(
    name="py_echo",
    description="回显输入文本",
    input_schema={
        "type": "object",
        "additionalProperties": False,
        "required": ["text"],
        "properties": {
            "text": {"type": "string", "description": "要回显的文本"},
        },
    },
)
def py_echo(args, context: ToolContext) -> ToolResult:
    if context.cancelled:
        return ToolResult.failure("任务已取消")
    context.progress("准备回显")
    text = str(args.get("text", ""))
    return ToolResult.success(f"py-echo: {text}", {"text": text})


@plugin.tool(
    name="py_config",
    description="返回插件从宿主收到的配置值",
    input_schema={
        "type": "object",
        "additionalProperties": False,
        "properties": {},
    },
)
def py_config(args, context: ToolContext) -> ToolResult:
    return ToolResult.success(str(plugin.config.get("greeting", "")))


@plugin.operation(
    name="greet",
    description="返回带配置问候语的文本，供宿主或界面调用",
    input_schema={
        "type": "object",
        "additionalProperties": False,
        "required": ["text"],
        "properties": {
            "text": {"type": "string", "description": "要拼接的文本"},
        },
    },
)
def greet(args):
    text = str(args.get("text", ""))
    greeting = str(plugin.config.get("greeting", ""))
    return {"text": f"{greeting} {text}".strip()}

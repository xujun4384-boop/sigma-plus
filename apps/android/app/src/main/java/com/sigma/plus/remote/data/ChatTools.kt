package com.sigma.plus.remote.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

/**
 * 工具调用的展示口径，与电脑端 `plugins/ui-chat` 的 TOOL_KINDS / TOOL_ACTIONS / TOOL_VERBS 一一对应。
 * 两端对同一次调用必须给出同一个类别和同一句摘要，避免手机和电脑说得不一样。
 */
enum class ToolKind { Read, Edit, Write, Shell, Search, Todo, Skill, Generic }

private val TOOL_KINDS = mapOf(
    "read" to ToolKind.Read,
    "edit" to ToolKind.Edit,
    "write" to ToolKind.Write,
    "shell" to ToolKind.Shell,
    "shell_wait" to ToolKind.Shell,
    "shell_kill" to ToolKind.Shell,
    "glob" to ToolKind.Search,
    "grep" to ToolKind.Search,
    "todo_write" to ToolKind.Todo,
    "skill" to ToolKind.Skill,
)

fun toolKindOf(name: String): ToolKind = TOOL_KINDS[name] ?: ToolKind.Generic

/** 动作标签来自类别，不依赖文件名猜测；结果回填后也不会被文件类型覆盖。 */
val ToolKind.action: String
    get() = when (this) {
        ToolKind.Read -> "READ"
        ToolKind.Edit -> "EDIT"
        ToolKind.Write -> "WRITE"
        ToolKind.Shell -> "CMD"
        ToolKind.Search -> "GLOB"
        ToolKind.Todo -> "TODO"
        ToolKind.Skill -> "SKILL"
        ToolKind.Generic -> "TOOL"
    }

/** 摘要与「正在…」文案里的动词。 */
val ToolKind.verb: String
    get() = when (this) {
        ToolKind.Read -> "读取"
        ToolKind.Edit -> "编辑"
        ToolKind.Write -> "写入"
        ToolKind.Shell -> "执行"
        ToolKind.Search -> "搜索"
        ToolKind.Todo -> "更新待办"
        ToolKind.Skill -> "加载技能"
        ToolKind.Generic -> "调用"
    }

/** 工具条目：动作标签 + 名称 + 路径，和电脑端一种结构。 */
data class ToolEntry(
    val type: String,
    val name: String,
    val detail: String? = null,
    /** 文件类工具的真实路径：摘要按它去重。 */
    val path: String? = null,
)

private val argsJson = Json { ignoreUnknownKeys = true }

private fun argsObject(args: String): JsonObject? {
    if (args.isBlank()) return null
    return runCatching { argsJson.parseToJsonElement(args) as? JsonObject }.getOrNull()
}

/** 调用参数 → 条目；拿不到路径或命令时退回工具名，保证总有可读的一行。 */
fun toolEntriesOf(name: String, args: String): List<ToolEntry> {
    val data = argsObject(args)
    val kind = toolKindOf(name)
    val filePath = data?.str("file_path") ?: if (kind == ToolKind.Search) data?.str("path") else null
    if (!filePath.isNullOrBlank() && (kind == ToolKind.Read || kind == ToolKind.Edit || kind == ToolKind.Write)) {
        // 动作不能被文件类型替代：同样一个 .md，必须看得出是读取还是修改。
        return listOf(ToolEntry(kind.action, basenameOf(filePath), filePath, filePath))
    }
    return when (kind) {
        ToolKind.Shell -> listOf(
            ToolEntry(kind.action, compact(data?.str("command").orEmpty(), 90).ifBlank { name }),
        )
        ToolKind.Search -> listOf(
            ToolEntry(
                type = if (name == "glob") "GLOB" else "GREP",
                name = compact(data?.str("pattern").orEmpty(), 60).ifBlank { name },
                detail = filePath?.takeIf { it.isNotBlank() },
            ),
        )
        ToolKind.Todo -> {
            val count = data?.arr("todos")?.size
            listOf(ToolEntry(kind.action, if (count == null) "更新待办" else "$count 项待办"))
        }
        ToolKind.Skill -> listOf(ToolEntry(kind.action, data?.str("name") ?: "加载技能"))
        else -> listOf(ToolEntry(kind.action, name.ifBlank { "工具" }))
    }
}

/**
 * 分组摘要：「思考 2 段 · 写入 1 个文件 · 读取 5 个文件 · 执行 2 条命令 · 失败 1 次」。
 * 文件类按路径去重，其余按次数；只统计已经返回结果的调用，和电脑端一致。
 */
fun toolSummary(tools: List<ChatTool>, reasoningCount: Int): String {
    val settled = tools.filter { it.status != ToolStatus.Running }
    val files = linkedMapOf<ToolKind, MutableSet<String>>()
    val calls = mutableMapOf<ToolKind, Int>()
    for (tool in settled) {
        val kind = toolKindOf(tool.name)
        if (kind == ToolKind.Read || kind == ToolKind.Edit || kind == ToolKind.Write) {
            val entry = toolEntriesOf(tool.name, tool.args).firstOrNull()
            files.getOrPut(kind) { mutableSetOf() }.add(entry?.path ?: entry?.name ?: tool.name)
        } else {
            calls[kind] = (calls[kind] ?: 0) + 1
        }
    }
    val parts = mutableListOf<String>()
    if (reasoningCount > 0) parts += if (reasoningCount == 1) "思考" else "思考 $reasoningCount 段"
    for (kind in listOf(ToolKind.Write, ToolKind.Edit, ToolKind.Read)) {
        val count = files[kind]?.size ?: 0
        if (count > 0) parts += "${kind.verb} $count 个文件"
    }
    for (kind in listOf(ToolKind.Search, ToolKind.Shell, ToolKind.Skill, ToolKind.Todo, ToolKind.Generic)) {
        val count = calls[kind] ?: 0
        if (count == 0) continue
        parts += when (kind) {
            ToolKind.Shell -> "执行 $count 条命令"
            ToolKind.Search -> "搜索 $count 次"
            ToolKind.Skill -> "加载 $count 个技能"
            ToolKind.Todo -> "更新待办 $count 次"
            else -> "调用 $count 个工具"
        }
    }
    val failed = settled.count { it.status == ToolStatus.Failed }
    if (failed > 0) parts += "失败 $failed 次"
    return parts.joinToString(" · ")
}

/** 正在执行的那条工具的可读名字，用于「正在读取 xxx」。 */
fun toolLabelOf(tool: ChatTool): String =
    toolEntriesOf(tool.name, tool.args).firstOrNull()?.name ?: toolTitle(tool.name)

private fun basenameOf(path: String): String {
    val parts = path.split('/', '\\').filter { it.isNotEmpty() }
    return parts.lastOrNull() ?: path
}

/** 单行化并截断：命令和搜索词照原样展示会撑爆一行。 */
private fun compact(text: String, max: Int): String {
    val flat = text.replace(Regex("\\s+"), " ").trim()
    return if (flat.length > max) "${flat.take(max)}…" else flat
}

package com.sigma.plus.remote.data

import android.net.Uri
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

object Methods {
    const val MODELS_LIST = "models.list"
    const val MODELS_SELECTION = "models.selection"
    const val MODELS_SET_SELECTION = "models.setSelection"
    const val SESSIONS_LIST = "sessions.list"
    const val SESSIONS_READ = "sessions.read"
    const val SESSIONS_DELETE = "sessions.delete"
    const val SESSIONS_MARK_READ = "sessions.markRead"
    const val AGENT_RUN = "agent.run"
    const val AGENT_CANCEL = "agent.cancel"
    const val AGENT_ACTIVE = "agent.active"
    const val APPROVALS_LIST = "approvals.list"
    const val APPROVALS_ANSWER = "approvals.answer"
    const val QUESTIONS_LIST = "questions.list"
    const val QUESTIONS_ANSWER = "questions.answer"
    const val WORKSPACE_STATE = "workspace.state"
    const val WORKSPACE_SELECT = "workspace.select"
    const val WORKSPACE_ADD_EXTRA = "workspace.addExtra"
    const val WORKSPACE_REMOVE_EXTRA = "workspace.removeExtra"
    const val FS_LIST = "fs.list"
    const val FS_BROWSE = "fs.browse"
    const val SETTINGS_DATA = "settings.data"
    const val SCHEDULE_LIST = "schedule.list"
    const val SCHEDULE_CREATE = "schedule.create"
    const val SCHEDULE_EDIT = "schedule.edit"
    const val SCHEDULE_RUN = "schedule.run"
    const val NOTIFICATIONS_PENDING = "notifications.pending"
    const val NOTIFICATIONS_ACK = "notifications.ack"
    const val ARTIFACTS_LIST = "artifacts.list"
    const val ARTIFACTS_READ = "artifacts.read"
    const val FILES_UPLOAD = "files.upload"
    const val USAGE_SNAPSHOT = "usage.snapshot"
}

data class PairingLink(
    val relayUrl: String,
    val hostId: String,
    val code: String,
    /** 电脑名：二维码里带上的，用于多主机列表在首次连接前就能显示。 */
    val name: String? = null,
)

fun parsePairingLink(text: String): PairingLink? {
    val trimmed = text.trim()
    if (!trimmed.startsWith("sigma-remote://", ignoreCase = true)) return null
    val uri = Uri.parse(trimmed)
    val relay = uri.getQueryParameter("relay")?.trim().orEmpty()
    val host = uri.getQueryParameter("host")?.trim().orEmpty()
    val code = uri.getQueryParameter("code")?.trim().orEmpty()
    if (relay.isEmpty() || host.isEmpty() || code.isEmpty()) return null
    val name = uri.getQueryParameter("name")?.trim()?.takeIf { it.isNotEmpty() }
    return PairingLink(relayUrl = relay, hostId = host, code = code, name = name)
}

fun normalizePairingCode(code: String): String = code.filter { it.isLetterOrDigit() }.uppercase()

enum class SessionStatus { Running, Completed, Interrupted, Failed }

fun parseSessionStatus(value: String?): SessionStatus = when (value) {
    "running" -> SessionStatus.Running
    "completed" -> SessionStatus.Completed
    "failed" -> SessionStatus.Failed
    else -> SessionStatus.Interrupted
}

data class SessionSummary(
    val id: String,
    val title: String,
    val updatedAt: String,
    /** 电脑端格式化好的展示时间：手机直接显示，不自行换算时区。 */
    val updatedAtLabel: String? = null,
    /** 对话轮数：一条用户输入算一轮，不含模型的过程旁白。 */
    val turnCount: Int,
    val status: SessionStatus = SessionStatus.Interrupted,
    /** 上次看过之后又完成的回合数；0 表示没有未读。旧宿主不下发时按 0 处理。 */
    val unreadCount: Int = 0,
    val model: String?,
    val provider: String?,
)

data class ModelInfo(
    val provider: String,
    val id: String,
    val name: String? = null,
    /** 厂商显示名：电脑端随模型信息一起下发，缺省时用 provider id。 */
    val providerName: String? = null,
    /** 该模型支持的思考档位；由电脑端适配器下发，不在移动端硬编码模型能力。 */
    val reasoningEfforts: List<String> = emptyList(),
    val defaultReasoning: String? = null,
) {
    val label: String get() = name ?: id
    val providerLabel: String get() = providerName?.takeIf { it.isNotBlank() } ?: provider
}

/** 发送参数：模式与思考档位跟随本次提交，运行中修改不会影响正在执行的回合。 */
data class RunSettings(
    val mode: String = "agent",
    val reasoning: String = "",
)

/** 移动端沿用桌面端的档位 id，只负责把 id 转成可读标签。 */
fun reasoningLabel(effort: String): String = when (effort) {
    "" -> "思考：默认"
    "off" -> "思考：关闭"
    "low" -> "思考：低"
    "medium" -> "思考：中"
    "high" -> "思考：高"
    "max" -> "思考：最高"
    else -> "思考：$effort"
}

/** 工作区目录项：path 原样回传给 fs.list（主目录是相对路径，附加目录是绝对路径）。 */
data class FileEntry(
    val name: String,
    val path: String,
    val isDirectory: Boolean,
)

/** 目标文件夹 + 附加目录，与电脑端共用同一份状态。 */
data class WorkspaceInfo(
    val root: String,
    val extras: List<String>,
) {
    val rootName: String get() = nameOf(root)

    val roots: List<String> get() = listOf(root) + extras

    companion object {
        fun nameOf(path: String): String {
            val trimmed = path.trimEnd('/', '\\')
            val name = trimmed.substringAfterLast('/').substringAfterLast('\\')
            return name.ifBlank { trimmed }
        }
    }
}

/** 目录选择器的一页：当前目录、上一级、盘符/根，以及可选子目录。 */
data class BrowseInfo(
    val path: String,
    val parent: String?,
    val roots: List<String>,
    val dirs: List<FileEntry>,
)

/** 设置页只读快照：技能、MCP 服务、内核工具，全部来自电脑端当前状态。 */
data class ToolInfo(    val name: String,
    val description: String,
)

data class SkillInfo(
    val name: String,
    val description: String,
    val enabled: Boolean,
    val source: String?,
)

data class McpServerInfo(
    val id: String,
    val transport: String,
    val tools: List<String>,
    val error: String?,
)

data class SettingsSnapshot(
    val tools: List<ToolInfo> = emptyList(),
    val skills: List<SkillInfo> = emptyList(),
    val mcp: List<McpServerInfo> = emptyList(),
)

/** 厂商用量：余额 / 配额，与电脑端 ui-usage 面板同一份数据。 */
data class UsageMeter(
    val label: String,
    val kind: String,
    val amount: Double? = null,
    val currency: String? = null,
    val used: Double? = null,
    val limit: Double? = null,
    val percentOnly: Boolean = false,
    val resetAt: String? = null,
)

data class UsageResult(
    val id: String,
    val label: String,
    val ok: Boolean,
    val error: String? = null,
    val missingKey: Boolean = false,
    val meters: List<UsageMeter> = emptyList(),
)

data class UsageSnapshot(
    val items: List<UsageResult> = emptyList(),
    val fetchedAt: String = "",
)

data class ActiveRunInfo(
    val runId: String,
    val sessionId: String? = null,
    val origin: String? = null,
    val startedAt: String? = null,
    val streamingText: String = "",
    val streamingReasoning: String = "",
)

data class ApprovalUi(
    val id: String,
    val title: String,
    val detail: String?,
    val reason: String?,
)

data class QuestionOptionUi(
    val label: String,
    val description: String?,
)

data class QuestionItemUi(
    val id: String,
    val question: String,
    val header: String?,
    val detail: String?,
    val options: List<QuestionOptionUi>,
    val multiSelect: Boolean,
    val required: Boolean,
)

data class QuestionUi(
    val id: String,
    val sessionId: String,
    val questions: List<QuestionItemUi>,
)

enum class ToolStatus { Running, Done, Failed }

data class ChatTool(
    val callId: String,
    val name: String,
    val args: String,
    val status: ToolStatus,
    val output: String,
    /** 这个工具自己上报的文件改动：write / edit 的行数就来自这里。 */
    val changes: List<FileChange> = emptyList(),
)

/** 一轮对话里的过程步骤：思考、过程旁白、工具调用。最终回答不在这里。 */
sealed interface ChatStep {
    data class Reasoning(val text: String) : ChatStep
    data class Narration(val text: String) : ChatStep
    data class Tool(val tool: ChatTool) : ChatStep
}

data class TurnUsage(
    val inputTokens: Int = 0,
    val outputTokens: Int = 0,
    val cacheReadTokens: Int = 0,
    val cacheWriteTokens: Int = 0,
    val reasoningTokens: Int = 0,
) {
    /** 提示侧 token：输入与缓存读写互斥计数，合起来才是本轮实际占用的上下文。 */
    val promptTokens: Int get() = inputTokens + cacheReadTokens + cacheWriteTokens
    val totalTokens: Int get() = promptTokens + outputTokens
}

/** 工具上报的文件改动：path 是展示路径，full 是绝对路径；二进制或外部修改可能没有行数。 */
data class FileChange(
    val path: String,
    val full: String,
    val added: Int?,
    val removed: Int?,
    val created: Boolean,
)

/** 一轮对话 = 一条用户消息 + 过程步骤 + 最终回答 + 结尾统计。 */
data class ChatTurn(
    val key: Long,
    val user: String = "",
    val steps: List<ChatStep> = emptyList(),
    val response: String = "",
    /** 最终回答的事件时间；与 startedAt 分开，回答可能跨越多分钟。 */
    val respondedAt: Long? = null,
    /** 模型调用次数：每条 assistant 消息对应一次调用。 */
    val calls: Int = 0,
    val startedAt: Long = 0L,
    val endedAt: Long? = null,
    val usage: TurnUsage? = null,
    val modelId: String? = null,
    val contextWindow: Int? = null,
    val changes: List<FileChange> = emptyList(),
    val error: String? = null,
) {
    val durationMs: Long? get() = endedAt?.let { (it - startedAt).coerceAtLeast(0L) }
}

data class ChatState(
    val sessionId: String? = null,
    val title: String = "新会话",
    val turns: List<ChatTurn> = emptyList(),
    val streamingText: String = "",
    val streamingReasoning: String = "",
    val running: Boolean = false,
    val runId: String? = null,
    val lastSeq: Long = 0,
    val loading: Boolean = false,
    val error: String? = null,
    /** 更早的历史还没取完：界面据此显示「加载更早」入口并允许向上翻页。 */
    val hasMore: Boolean = false,
    /** 正在取更早的一页；同一时刻只允许一个请求在飞。 */
    val loadingOlder: Boolean = false,
    /** 已加载窗口里最早那条事件的 seq，作为下一次向上翻页的游标。 */
    val oldestSeq: Long = 0,
    /** 会话现场所属的工作区根目录：切换工作区后旧现场不能混进新工作区的列表。 */
    val workspaceRoot: String? = null,
)

/** assistant 消息的内容块：文本后面还有 toolCall 的，是过程旁白而不是最终回答。 */
sealed interface AssistantBlock {
    data class Reasoning(val text: String) : AssistantBlock
    data class Text(val text: String, val hasToolAfter: Boolean) : AssistantBlock
    data class ToolCall(val callId: String, val name: String, val arguments: String) : AssistantBlock
}

fun assistantBlocks(message: JsonObject): List<AssistantBlock> {
    val content = message["content"]
    if (content is JsonPrimitive) {
        val text = messageText(message)
        return if (text.isBlank()) emptyList() else listOf(AssistantBlock.Text(text, hasToolAfter = false))
    }
    val blocks = (content as? JsonArray)?.mapNotNull { it as? JsonObject } ?: return emptyList()
    return blocks.mapIndexedNotNull { index, block ->
        when (block.str("type")) {
            "reasoning" -> block.str("text")
                ?.takeIf { it.isNotBlank() }
                ?.let { AssistantBlock.Reasoning(it) }
            "text" -> {
                val text = block.str("text")?.takeIf { it.isNotBlank() } ?: return@mapIndexedNotNull null
                val hasToolAfter = blocks.drop(index + 1).any { it.str("type") == "toolCall" }
                AssistantBlock.Text(text, hasToolAfter)
            }
            "toolCall" -> {
                val callId = block.str("id")?.takeIf { it.isNotBlank() } ?: return@mapIndexedNotNull null
                AssistantBlock.ToolCall(
                    callId = callId,
                    name = block.str("name") ?: "tool",
                    arguments = block.scalar("arguments").orEmpty(),
                )
            }
            else -> null
        }
    }
}

fun parseUsage(data: JsonObject?): TurnUsage? {
    if (data == null) return null
    return TurnUsage(
        inputTokens = data.int("inputTokens") ?: 0,
        outputTokens = data.int("outputTokens") ?: 0,
        cacheReadTokens = data.int("cacheReadTokens") ?: 0,
        cacheWriteTokens = data.int("cacheWriteTokens") ?: 0,
        reasoningTokens = data.int("reasoningTokens") ?: 0,
    )
}

/** 工具结果里的 changes：不同工具都会用同一套字段描述改了哪个文件、增删多少行。 */
fun parseChanges(payload: JsonObject?): List<FileChange> {
    val rows = payload?.arr("changes") ?: return emptyList()
    return rows.mapNotNull { raw ->
        val obj = raw as? JsonObject ?: return@mapNotNull null
        val full = obj.str("full").orEmpty()
        val path = obj.str("path")?.takeIf { it.isNotBlank() } ?: full
        if (path.isBlank() && full.isBlank()) return@mapNotNull null
        FileChange(
            path = path,
            full = full.ifBlank { path },
            added = obj.int("added"),
            removed = obj.int("removed"),
            created = obj.bool("created") == true,
        )
    }
}

fun JsonObject.str(key: String): String? =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

/** 标量统一转成字符串：工具参数既可能是字符串，也可能是已经解析过的对象。 */
fun JsonObject.scalar(key: String): String? = when (val value = this[key]) {
    null -> null
    is JsonPrimitive -> value.contentOrNull
    else -> value.toString()
}

fun JsonObject.obj(key: String): JsonObject? = this[key] as? JsonObject
fun JsonObject.arr(key: String): JsonArray? = this[key] as? JsonArray
fun JsonObject.bool(key: String): Boolean? = (this[key] as? JsonPrimitive)?.booleanOrNull
fun JsonObject.int(key: String): Int? = (this[key] as? JsonPrimitive)?.intOrNull
fun JsonObject.long(key: String): Long? = (this[key] as? JsonPrimitive)?.longOrNull
fun JsonObject.dbl(key: String): Double? = (this[key] as? JsonPrimitive)?.doubleOrNull

/** 模型信息兼容字符串数组；清单来源是电脑端的 LlmModelInfo。 */
fun JsonObject.stringList(key: String): List<String> =
    arr(key)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty()

/** 方便测试与远端解码共用同一模型字段映射。 */
fun parseModelInfo(obj: JsonObject): ModelInfo? {
    val provider = obj.str("provider") ?: return null
    val id = obj.str("id") ?: return null
    return ModelInfo(
        provider = provider,
        id = id,
        name = obj.str("name"),
        providerName = obj.str("providerName"),
        reasoningEfforts = obj.stringList("reasoningEfforts"),
        defaultReasoning = obj.str("defaultReasoning"),
    )
}

fun parseWorkspaceInfo(obj: JsonObject?): WorkspaceInfo? {
    val root = obj?.str("root") ?: return null
    val extras = obj.arr("extras")?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty()
    return WorkspaceInfo(root = root, extras = extras)
}

fun parseFileEntries(array: JsonArray?): List<FileEntry> = array?.mapNotNull { raw ->
    val item = raw as? JsonObject ?: return@mapNotNull null
    val name = item.str("name") ?: return@mapNotNull null
    val path = item.str("path") ?: return@mapNotNull null
    FileEntry(name = name, path = path, isDirectory = item.str("type") == "directory")
}.orEmpty()

fun parseBrowseInfo(obj: JsonObject?): BrowseInfo? {
    val path = obj?.str("path") ?: return null
    return BrowseInfo(
        path = path,
        parent = obj.str("parent"),
        roots = obj.arr("roots")?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty(),
        dirs = parseFileEntries(obj.arr("dirs")),
    )
}

fun parseSettingsSnapshot(obj: JsonObject?): SettingsSnapshot {
    val tools = obj?.arr("tools")?.mapNotNull { raw ->
        val item = raw as? JsonObject ?: return@mapNotNull null
        val name = item.str("name") ?: return@mapNotNull null
        ToolInfo(name = name, description = item.str("description").orEmpty())
    }.orEmpty()

    val skills = obj?.arr("skills")?.mapNotNull { raw ->
        val item = raw as? JsonObject ?: return@mapNotNull null
        val name = item.str("name") ?: return@mapNotNull null
        SkillInfo(
            name = name,
            description = item.str("description").orEmpty(),
            enabled = item.bool("enabled") != false,
            source = item.str("source"),
        )
    }.orEmpty()

    val mcp = obj?.arr("mcp")?.mapNotNull { raw ->
        val item = raw as? JsonObject ?: return@mapNotNull null
        val id = item.str("id") ?: return@mapNotNull null
        McpServerInfo(
            id = id,
            transport = item.str("transport") ?: "stdio",
            tools = item.arr("tools")?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty(),
            error = item.str("error"),
        )
    }.orEmpty()

    return SettingsSnapshot(tools = tools, skills = skills, mcp = mcp)
}

fun parseUsageSnapshot(obj: JsonObject?): UsageSnapshot {
    val items = obj?.arr("items")?.mapNotNull { raw ->
        val item = raw as? JsonObject ?: return@mapNotNull null
        val id = item.str("id") ?: return@mapNotNull null
        val meters = item.arr("meters")?.mapNotNull { meterRaw ->
            val meter = meterRaw as? JsonObject ?: return@mapNotNull null
            UsageMeter(
                label = meter.str("label") ?: "",
                kind = meter.str("kind") ?: "amount",
                amount = meter.dbl("amount"),
                currency = meter.str("currency"),
                used = meter.dbl("used"),
                limit = meter.dbl("limit"),
                percentOnly = meter.bool("percentOnly") == true,
                resetAt = meter.str("resetAt"),
            )
        }.orEmpty()
        UsageResult(
            id = id,
            label = item.str("label") ?: id,
            ok = item.bool("ok") == true,
            error = item.str("error"),
            missingKey = item.bool("missingKey") == true,
            meters = meters,
        )
    }.orEmpty()
    return UsageSnapshot(items = items, fetchedAt = obj?.str("fetchedAt").orEmpty())
}

fun messageText(message: JsonObject): String {
    val content = message["content"]
    if (content is JsonPrimitive && content.isString) return content.content
    if (content is JsonArray) {
        return content.mapNotNull { block ->
            val obj = block as? JsonObject ?: return@mapNotNull null
            if (obj.str("type") == "text") obj.str("text") else null
        }.joinToString("")
    }
    return ""
}

fun messageReasoning(message: JsonObject): String {
    val content = message["content"] as? JsonArray ?: return ""
    return content.mapNotNull { block ->
        val obj = block as? JsonObject ?: return@mapNotNull null
        if (obj.str("type") == "reasoning") obj.str("text") else null
    }.joinToString("")
}

fun toolTitle(name: String): String = name.replace('_', ' ').replace('-', ' ').trim()

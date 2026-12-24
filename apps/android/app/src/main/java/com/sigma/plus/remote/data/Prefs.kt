package com.sigma.plus.remote.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKeys
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/**
 * 本机设置与已绑定电脑列表。
 *
 * 一台手机可以绑定多台电脑，所以「配对凭据 + 事件水位 + 上次会话/模型」都按 hostId 分开存；
 * 只有手机自己的名字、外观这类与本机相关的设置才是全局的。
 */
class Prefs(context: Context) {
    private val prefs: SharedPreferences = runCatching {
        @Suppress("DEPRECATION")
        val masterKeyAlias = MasterKeys.getOrCreate(MasterKeys.AES256_GCM_SPEC)
        @Suppress("DEPRECATION")
        EncryptedSharedPreferences.create(
            "sigma_remote",
            masterKeyAlias,
            context,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }.getOrElse {
        context.getSharedPreferences("sigma_remote_fallback", Context.MODE_PRIVATE)
    }

    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    /** 主机列表的解析结果；所有写入都经过本类，缓存不会与磁盘不一致。 */
    private var cachedHosts: List<PairedHost>? = null

    init {
        migrateLegacyPairing()
    }

    val deviceName: String?
        get() = prefs.getString(KEY_DEVICE_NAME, null)

    /** 外观模式：auto（跟随系统）/ light / dark，与电脑端三档一致。 */
    var themeMode: String
        get() = prefs.getString(KEY_THEME_MODE, "auto") ?: "auto"
        set(value) = prefs.edit().putString(KEY_THEME_MODE, value).apply()

    val hosts: List<PairedHost>
        get() = cachedHosts ?: decodeHosts(prefs.getString(KEY_HOSTS, null)).also { cachedHosts = it }

    val activeHostId: String?
        get() = prefs.getString(KEY_ACTIVE_HOST, null)

    /** 当前用于连接的电脑；active 失配时退回列表第一台，避免出现「有配对但连不上」。 */
    val activeHost: PairedHost?
        get() {
            val list = hosts
            return list.firstOrNull { it.hostId == activeHostId } ?: list.firstOrNull()
        }

    val hasPairing: Boolean
        get() = activeHost != null

    // ---- 兼容既有调用点：这些属性都指向「当前电脑」，不会跨主机串值 ----

    val relayUrl: String?
        get() = activeHost?.relayUrl

    val hostId: String?
        get() = activeHost?.hostId

    val deviceToken: String?
        get() = activeHost?.deviceToken

    var lastSeq: Long
        get() = activeHost?.lastSeq ?: 0L
        set(value) = updateActiveHost { it.copy(lastSeq = value) }

    /** 上次连接时宿主的事件流实例标识；变化说明宿主重启过，seq 水位要清零。 */
    var hostEpoch: String?
        get() = activeHost?.hostEpoch
        set(value) = updateActiveHost { it.copy(hostEpoch = value) }

    /** 只记用户最后正在查看的会话；返回列表时清除，不替用户决定下次打开哪里。 */
    var lastSessionId: String?
        get() = activeHost?.lastSessionId
        set(value) = updateActiveHost { it.copy(lastSessionId = value) }

    var lastProvider: String?
        get() = activeHost?.lastProvider
        set(value) = updateActiveHost { it.copy(lastProvider = value) }

    var lastModel: String?
        get() = activeHost?.lastModel
        set(value) = updateActiveHost { it.copy(lastModel = value) }

    /** 当前电脑的运行模式与每个模型的思考档位；旧安装没有这些键时回落为 Agent / 默认。 */
    var lastMode: String
        get() = prefs.getString(KEY_LAST_MODE, "agent") ?: "agent"
        set(value) = prefs.edit().putString(KEY_LAST_MODE, value).apply()

    fun reasoningFor(provider: String, model: String): String? =
        prefs.getString("$KEY_REASONING_PREFIX${provider.encodeForPrefKey()}/${model.encodeForPrefKey()}", null)

    fun setReasoningFor(provider: String, model: String, effort: String) {
        prefs.edit().putString(
            "$KEY_REASONING_PREFIX${provider.encodeForPrefKey()}/${model.encodeForPrefKey()}",
            effort,
        ).apply()
    }

    /** 厂商和模型 id 不参与业务解析，只编码成稳定的本机键名。 */
    private fun String.encodeForPrefKey(): String = java.net.URLEncoder.encode(this, Charsets.UTF_8.name())

    /** 当前电脑最近更改过的目标文件夹，最新的排在前面。 */
    fun recentWorkspacePaths(): List<String> {
        val hostId = activeHost?.hostId ?: return emptyList()
        return decodeStrings(prefs.getString(KEY_WORKSPACE_RECENT_PREFIX + hostId, null))
    }

    /** 记住一次目标文件夹选择；同一路径去重后移到最前，最多保留最近几条。 */
    fun rememberWorkspacePath(path: String) {
        val hostId = activeHost?.hostId ?: return
        val trimmed = path.trim()
        if (trimmed.isEmpty()) return
        val next = (listOf(trimmed) + recentWorkspacePaths().filterNot { it == trimmed })
            .take(MAX_RECENT_WORKSPACE_PATHS)
        prefs.edit().putString(KEY_WORKSPACE_RECENT_PREFIX + hostId, json.encodeToString(next)).apply()
    }

    /** 新增或更新一台电脑，并把它设为当前电脑。 */
    fun saveHost(host: PairedHost) {
        val list = hosts.toMutableList()
        val index = list.indexOfFirst { it.hostId == host.hostId }
        if (index >= 0) list[index] = host else list.add(host)
        writeHosts(list)
        prefs.edit().putString(KEY_ACTIVE_HOST, host.hostId).apply()
    }

    fun setActiveHost(hostId: String): PairedHost? {
        val host = hosts.firstOrNull { it.hostId == hostId } ?: return null
        prefs.edit().putString(KEY_ACTIVE_HOST, hostId).apply()
        return host
    }

    /** 解绑一台电脑；如果解绑的是当前电脑，自动切到列表里的下一台。 */
    fun removeHost(hostId: String) {
        val list = hosts.filterNot { it.hostId == hostId }
        writeHosts(list)
        if (this.hostId == hostId) {
            val next = list.firstOrNull()?.hostId
            prefs.edit().apply {
                if (next != null) putString(KEY_ACTIVE_HOST, next) else remove(KEY_ACTIVE_HOST)
            }.apply()
        }
    }

    fun updateHost(hostId: String, transform: (PairedHost) -> PairedHost) {
        val list = hosts
        val index = list.indexOfFirst { it.hostId == hostId }
        if (index < 0) return
        val next = list.toMutableList()
        next[index] = transform(next[index])
        writeHosts(next)
    }

    private fun updateActiveHost(transform: (PairedHost) -> PairedHost) {
        val hostId = activeHost?.hostId ?: return
        val list = hosts
        val index = list.indexOfFirst { it.hostId == hostId }
        if (index < 0) return
        val next = list.toMutableList()
        next[index] = transform(next[index])
        writeHosts(next)
    }

    private fun writeHosts(list: List<PairedHost>) {
        cachedHosts = list
        prefs.edit().putString(KEY_HOSTS, json.encodeToString(list)).apply()
    }

    private fun decodeHosts(raw: String?): List<PairedHost> {
        if (raw.isNullOrBlank()) return emptyList()
        return runCatching { json.decodeFromString<List<PairedHost>>(raw) }.getOrDefault(emptyList())
    }

    private fun decodeStrings(raw: String?): List<String> {
        if (raw.isNullOrBlank()) return emptyList()
        return runCatching { json.decodeFromString<List<String>>(raw) }.getOrDefault(emptyList())
    }

    /** 旧版本只有一份配对：迁移成列表里的第一台，旧键随后删除。 */
    private fun migrateLegacyPairing() {
        if (prefs.getString(KEY_HOSTS, null) != null) return
        val hostId = prefs.getString(KEY_HOST_ID, null)
        val relayUrl = prefs.getString(KEY_RELAY_URL, null)
        val deviceToken = prefs.getString(KEY_DEVICE_TOKEN, null)
        if (hostId.isNullOrBlank() || relayUrl.isNullOrBlank() || deviceToken.isNullOrBlank()) return
        val host = PairedHost(
            hostId = hostId,
            relayUrl = relayUrl,
            deviceId = prefs.getString(KEY_DEVICE_ID, null).orEmpty(),
            deviceToken = deviceToken,
            lastSeq = prefs.getLong(KEY_LAST_SEQ, 0L),
            hostEpoch = prefs.getString(KEY_HOST_EPOCH, null),
            lastSessionId = prefs.getString(KEY_LAST_SESSION_ID, null),
            lastProvider = prefs.getString(KEY_LAST_PROVIDER, null),
            lastModel = prefs.getString(KEY_LAST_MODEL, null),
        )
        writeHosts(listOf(host))
        prefs.edit()
            .putString(KEY_ACTIVE_HOST, hostId)
            .remove(KEY_RELAY_URL)
            .remove(KEY_HOST_ID)
            .remove(KEY_DEVICE_ID)
            .remove(KEY_DEVICE_TOKEN)
            .remove(KEY_LAST_SEQ)
            .remove(KEY_HOST_EPOCH)
            .remove(KEY_LAST_PROVIDER)
            .remove(KEY_LAST_MODEL)
            .remove(KEY_LAST_SESSION_ID)
            .apply()
    }

    private companion object {
        const val KEY_HOSTS = "paired_hosts"
        const val KEY_ACTIVE_HOST = "active_host"
        const val KEY_DEVICE_NAME = "device_name"
        const val KEY_THEME_MODE = "theme_mode"
        const val KEY_LAST_MODE = "last_run_mode"
        const val KEY_REASONING_PREFIX = "reasoning_by_model/"
        const val KEY_WORKSPACE_RECENT_PREFIX = "workspace_recent/"
        const val MAX_RECENT_WORKSPACE_PATHS = 6

        // 旧版单配对键：迁移后不再写入。
        const val KEY_RELAY_URL = "relay_url"
        const val KEY_HOST_ID = "host_id"
        const val KEY_DEVICE_ID = "device_id"
        const val KEY_DEVICE_TOKEN = "device_token"
        const val KEY_LAST_SEQ = "last_seq"
        const val KEY_HOST_EPOCH = "host_epoch"
        const val KEY_LAST_PROVIDER = "last_provider"
        const val KEY_LAST_MODEL = "last_model"
        const val KEY_LAST_SESSION_ID = "last_session_id"
    }
}

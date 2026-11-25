package com.sigma.plus.remote.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKeys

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

    val relayUrl: String? get() = prefs.getString(KEY_RELAY_URL, null)
    val hostId: String? get() = prefs.getString(KEY_HOST_ID, null)
    val deviceId: String? get() = prefs.getString(KEY_DEVICE_ID, null)
    val deviceToken: String? get() = prefs.getString(KEY_DEVICE_TOKEN, null)
    val deviceName: String? get() = prefs.getString(KEY_DEVICE_NAME, null)

    var lastSeq: Long
        get() = prefs.getLong(KEY_LAST_SEQ, 0L)
        set(value) = prefs.edit().putLong(KEY_LAST_SEQ, value).apply()

    /** 上次连接时宿主的事件流实例标识；变化说明宿主重启过，seq 水位要清零。 */
    var hostEpoch: String?
        get() = prefs.getString(KEY_HOST_EPOCH, null)
        set(value) = prefs.edit().putString(KEY_HOST_EPOCH, value).apply()

    var lastProvider: String?
        get() = prefs.getString(KEY_LAST_PROVIDER, null)
        set(value) = prefs.edit().putString(KEY_LAST_PROVIDER, value).apply()

    var lastModel: String?
        get() = prefs.getString(KEY_LAST_MODEL, null)
        set(value) = prefs.edit().putString(KEY_LAST_MODEL, value).apply()

    /** 外观模式：auto（跟随系统）/ light / dark，与电脑端三档一致。 */
    var themeMode: String
        get() = prefs.getString(KEY_THEME_MODE, "auto") ?: "auto"
        set(value) = prefs.edit().putString(KEY_THEME_MODE, value).apply()

    /** 只记用户最后正在查看的会话；返回列表时清除，不替用户决定下次打开哪里。 */
    var lastSessionId: String?
        get() = prefs.getString(KEY_LAST_SESSION_ID, null)
        set(value) = prefs.edit().putString(KEY_LAST_SESSION_ID, value).apply()

    val hasPairing: Boolean
        get() = !relayUrl.isNullOrBlank() && !hostId.isNullOrBlank() && !deviceToken.isNullOrBlank()

    fun savePairing(
        relayUrl: String,
        hostId: String,
        deviceId: String,
        deviceToken: String,
        deviceName: String,
    ) {
        prefs.edit()
            .putString(KEY_RELAY_URL, relayUrl)
            .putString(KEY_HOST_ID, hostId)
            .putString(KEY_DEVICE_ID, deviceId)
            .putString(KEY_DEVICE_TOKEN, deviceToken)
            .putString(KEY_DEVICE_NAME, deviceName)
            .putLong(KEY_LAST_SEQ, 0L)
            .remove(KEY_HOST_EPOCH)
            .apply()
    }

    fun clearPairing() {
        prefs.edit()
            .remove(KEY_RELAY_URL)
            .remove(KEY_HOST_ID)
            .remove(KEY_DEVICE_ID)
            .remove(KEY_DEVICE_TOKEN)
            .remove(KEY_DEVICE_NAME)
            .remove(KEY_LAST_SEQ)
            .remove(KEY_HOST_EPOCH)
            .apply()
    }

    private companion object {
        const val KEY_RELAY_URL = "relay_url"
        const val KEY_HOST_ID = "host_id"
        const val KEY_DEVICE_ID = "device_id"
        const val KEY_DEVICE_TOKEN = "device_token"
        const val KEY_DEVICE_NAME = "device_name"
        const val KEY_LAST_SEQ = "last_seq"
        const val KEY_HOST_EPOCH = "host_epoch"
        const val KEY_LAST_PROVIDER = "last_provider"
        const val KEY_LAST_MODEL = "last_model"
        const val KEY_LAST_SESSION_ID = "last_session_id"
        const val KEY_THEME_MODE = "theme_mode"
    }
}

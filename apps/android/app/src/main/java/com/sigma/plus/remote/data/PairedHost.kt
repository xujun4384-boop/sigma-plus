package com.sigma.plus.remote.data

import kotlinx.serialization.Serializable

/**
 * 一台已绑定的电脑。每台电脑有自己的设备令牌与事件水位：
 * 切换电脑时如果沿用同一份 lastSeq/epoch，新电脑的事件会被当成重复全部丢掉。
 */
@Serializable
data class PairedHost(
    val hostId: String,
    val relayUrl: String,
    val deviceId: String,
    val deviceToken: String,
    /** 电脑名：来自配对二维码，连接成功后用 ready 帧刷新。 */
    val name: String = "",
    val lastSeq: Long = 0L,
    val hostEpoch: String? = null,
    /** 上次查看的会话只属于这台电脑。 */
    val lastSessionId: String? = null,
    val lastProvider: String? = null,
    val lastModel: String? = null,
    val lastConnectedAt: Long? = null,
) {
    /** 列表里显示的名字：电脑没报名字时退回 hostId 短码，避免出现空标题。 */
    val displayName: String
        get() = name.ifBlank { "电脑 ${hostId.takeLast(6)}" }
}

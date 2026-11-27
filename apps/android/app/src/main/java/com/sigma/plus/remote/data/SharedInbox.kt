package com.sigma.plus.remote.data

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * 从系统分享面板进来的内容暂存区。
 *
 * MainActivity 只负责把内容放进来（文本或已落盘的附件），界面消费后立即清空；
 * 用应用级单例是因为分享可能发生在界面还没创建、或已进入后台的时候。
 */
class SharedInbox {
    private val _text = MutableStateFlow<String?>(null)
    val text: StateFlow<String?> = _text.asStateFlow()

    private val _attachment = MutableStateFlow<PendingAttachment?>(null)
    val attachment: StateFlow<PendingAttachment?> = _attachment.asStateFlow()

    fun shareText(value: String) {
        if (value.isBlank()) return
        _text.value = value
    }

    fun shareAttachment(value: PendingAttachment) {
        _attachment.value = value
    }

    fun consumeText() {
        _text.value = null
    }

    fun consumeAttachment() {
        _attachment.value = null
    }
}

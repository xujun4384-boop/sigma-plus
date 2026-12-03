import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { hostInjectedKind, type ChatMessage } from '../src/index.ts'

/**
 * 用户消息里的 images 只带 ref（会话日志不存 base64）。
 * 这里只锁"不会因此把消息判成宿主注入 / 丢掉图片字段"这类低级问题；
 * 取字节与渲染路径由主进程 IPC + 浏览器侧实测覆盖。
 */

test('带图片的用户消息仍然是用户消息', () => {
  const message: ChatMessage = {
    role: 'user',
    content: '这张图里是什么',
    images: [{ mediaType: 'image/png', ref: 'abc123.png', name: 'screenshot.png' }],
  }
  assert.equal(hostInjectedKind(message), undefined)
})

test('带图片的注入消息仍然是注入', () => {
  const message: ChatMessage = {
    role: 'user',
    content: '[工具 read 返回的 1 张图片]',
    images: [{ mediaType: 'image/png', ref: 'def456.png' }],
    source: { kind: 'tool-images' },
  }
  assert.equal(hostInjectedKind(message), 'tool-images')
})

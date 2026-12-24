/**
 * BridgeClient —— networkbridge /ws/control 端点的确定性 WebSocket 客户端。
 *
 * 直连 ws://127.0.0.1:8765/ws/control，发送 { id, action, params }，
 * 接收 { id, success, data | error }。全程无 LLM、无 MCP stdio。
 */

const DEFAULT_HOST = process.env.NETWORK_BRIDGE_HOST || '127.0.0.1'
const DEFAULT_PORT = Number(process.env.NETWORK_BRIDGE_PORT || 8765)
const DEFAULT_CONTROL_PATH = '/ws/control'
const DEFAULT_TIMEOUT_MS = Number(process.env.CRAWLER_BRIDGE_TIMEOUT_MS || 60000)

export class BridgeClient {
  constructor({ host = DEFAULT_HOST, port = DEFAULT_PORT, path = DEFAULT_CONTROL_PATH, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    this.url = `ws://${host}:${port}${path}`
    this.timeoutMs = timeoutMs
    this.ws = null
    this.seq = 0
    this.pending = new Map()
    this.buffer = ''
  }

  /** 建立控制端点连接（Node >= 22 内置全局 WebSocket）。 */
  connect({ timeoutMs = 8000 } = {}) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return this
    return new Promise((resolve, reject) => {
      let settled = false
      const ws = new WebSocket(this.url)
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try { ws.close() } catch { /* 忽略 */ }
        reject(new Error(`连接控制端点超时: ${this.url}`))
      }, timeoutMs)
      ws.onopen = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.ws = ws
        ws.onmessage = (event) => this._onMessage(event)
        ws.onclose = () => this._onClose()
        ws.onerror = () => { /* 由 close 收尾 */ }
        resolve(this)
      }
      ws.onerror = (e) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(new Error(`连接控制端点失败: ${this.url} (${e.message || 'unknown'})`))
      }
    })
  }

  _onMessage(event) {
    let msg
    try {
      msg = JSON.parse(String(event.data))
    } catch {
      return
    }
    if (!msg || typeof msg.id !== 'string') return
    const entry = this.pending.get(msg.id)
    if (!entry) return
    this.pending.delete(msg.id)
    clearTimeout(entry.timer)
    entry.resolve(msg)
  }

  _onClose() {
    const err = new Error('控制端点连接已关闭')
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(err)
      this.pending.delete(id)
    }
    if (this.ws) this.ws = null
  }

  /** 发送一条动作命令，返回 { success, data | error }。 */
  send(action, params = {}, timeoutMs = this.timeoutMs) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('控制端点未连接，请先 connect()'))
    }
    const id = `crawler-${++this.seq}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        reject(new Error(`命令超时 (${timeoutMs}ms): ${action}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.ws.send(JSON.stringify({ id, action, params }))
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(new Error(`发送命令失败: ${action} (${error.message})`))
      }
    })
  }

  /** ping 控制端点，返回桥状态。 */
  async status({ timeoutMs = 5000 } = {}) {
    const reply = await this.send('ping', {}, timeoutMs)
    if (!reply.success) throw new Error(reply.error || 'ping 失败')
    return reply.data
  }

  close() {
    if (this.ws) {
      try { this.ws.close() } catch { /* 忽略 */ }
      this.ws = null
    }
  }
}

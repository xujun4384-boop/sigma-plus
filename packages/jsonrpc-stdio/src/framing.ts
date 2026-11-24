/**
 * stdio 帧解析器。
 *
 * 标准 MCP/Python 桥都使用"一行一条 JSON"，但市面仍有 LSP 风格的
 * Content-Length 帧。这里两种都接受，避免挑食。
 */
export class JsonRpcFramer {
  #buffer: Buffer = Buffer.alloc(0)
  #contentLength: number | null = null

  push(chunk: Buffer): string[] {
    this.#buffer = Buffer.concat([this.#buffer, chunk])
    const messages: string[] = []

    for (;;) {
      if (this.#contentLength !== null) {
        if (this.#buffer.length < this.#contentLength) break
        const body = this.#buffer.subarray(0, this.#contentLength).toString('utf8')
        this.#buffer = this.#buffer.subarray(this.#contentLength)
        this.#contentLength = null
        if (body.trim()) messages.push(body)
        continue
      }

      const newline = this.#buffer.indexOf(0x0a)
      if (newline < 0) break
      const line = this.#buffer.subarray(0, newline).toString('utf8').trim()
      this.#buffer = this.#buffer.subarray(newline + 1)
      if (!line) continue

      const header = /^Content-Length:\s*(\d+)$/iu.exec(line)
      if (header) {
        this.#contentLength = Number(header[1] ?? 0)
        continue
      }
      if (/^Content-Type:/iu.test(line)) continue
      messages.push(line)
    }

    return messages
  }
}

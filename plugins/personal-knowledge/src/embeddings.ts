import { readFile } from 'node:fs/promises'
import type { CredentialStore } from '@sigma-plus/core'
import { fingerprint } from './store.ts'

export interface EmbeddingConfig {
  baseUrl?: string
  model?: string
  credentialRef?: string
  batchSize?: number
  timeoutMs?: number
}

export interface EmbeddingBatch {
  vectors: number[][]
  dimension: number
  fingerprint: string
}

/**
 * OpenAI 兼容 embeddings 客户端；供应商与模型均来自插件配置。
 *
 * 注意：这里刻意不用构造函数参数属性（`constructor(private x)`）。
 * Electron 内置 Node 以 strip-only 方式加载 .ts，参数属性需要生成代码，会直接拒绝导入。
 */
export class EmbeddingClient {
  readonly #config: EmbeddingConfig
  readonly #credentials: CredentialStore

  constructor(config: EmbeddingConfig, credentials: CredentialStore) {
    this.#config = config
    this.#credentials = credentials
  }

  get configured(): boolean {
    return Boolean(this.#config.baseUrl?.trim() && this.#config.model?.trim())
  }

  describe(): { configured: boolean; baseUrl?: string; model?: string; credentialConfigured: boolean } {
    return {
      configured: this.configured,
      ...(this.#config.baseUrl ? { baseUrl: this.#config.baseUrl } : {}),
      ...(this.#config.model ? { model: this.#config.model } : {}),
      credentialConfigured: Boolean(this.#config.credentialRef && this.#credentials.get(this.#config.credentialRef)),
    }
  }

  async embed(texts: readonly string[], signal?: AbortSignal): Promise<EmbeddingBatch> {
    const baseUrl = this.#config.baseUrl?.trim().replace(/\/+$/u, '')
    const model = this.#config.model?.trim()
    if (!baseUrl || !model) throw new Error('尚未配置 Embedding 服务：请填写 baseUrl、model 和凭据引用')
    if (texts.length === 0) return { vectors: [], dimension: 0, fingerprint: fingerprint(baseUrl, model, 0) }
    const batchSize = Math.max(1, Math.min(128, Math.trunc(this.#config.batchSize ?? 16)))
    const vectors: number[][] = []
    let dimension = 0
    for (let offset = 0; offset < texts.length; offset += batchSize) {
      const values = texts.slice(offset, offset + batchSize)
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(new Error('Embedding 请求超时')), Math.max(1000, this.#config.timeoutMs ?? 60000))
      const abort = (): void => controller.abort(signal?.reason)
      signal?.addEventListener('abort', abort, { once: true })
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' }
        const key = this.#config.credentialRef ? this.#credentials.get(this.#config.credentialRef) : undefined
        if (key) headers.Authorization = `Bearer ${key}`
        const response = await fetch(`${baseUrl}/embeddings`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ model, input: values, encoding_format: 'float' }),
          signal: controller.signal,
        })
        const text = await response.text()
        if (!response.ok) throw new Error(`Embedding 服务返回 ${response.status}: ${text.slice(0, 500)}`)
        const payload = JSON.parse(text) as { data?: Array<{ index?: number; embedding?: unknown }> }
        if (!Array.isArray(payload.data) || payload.data.length !== values.length) {
          throw new Error('Embedding 返回条数与输入不一致')
        }
        const ordered = [...payload.data].sort((left, right) => (left.index ?? 0) - (right.index ?? 0))
        for (const item of ordered) {
          if (!Array.isArray(item.embedding) || item.embedding.some(value => typeof value !== 'number' || !Number.isFinite(value))) {
            throw new Error('Embedding 服务返回了无效向量')
          }
          if (dimension === 0) dimension = item.embedding.length
          if (dimension === 0 || item.embedding.length !== dimension) throw new Error('Embedding 向量维度不一致')
          vectors.push(normalize(item.embedding))
        }
      } catch (error) {
        if (signal?.aborted) throw new Error('知识库操作已取消', { cause: error })
        const detail = error instanceof Error ? error.message : String(error)
        throw new Error(`Embedding 请求失败: ${detail}`, { cause: error })
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
      }
    }
    return { vectors, dimension, fingerprint: fingerprint(baseUrl, model, dimension) }
  }
}

function normalize(vector: readonly number[]): number[] {
  const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))
  return length === 0 ? [...vector] : vector.map(value => value / length)
}

export async function sourceText(path: string): Promise<string> {
  return readFile(path, 'utf8')
}

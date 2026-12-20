import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  toDisposable,
  type Context,
  type Disposable,
  type EventBus,
  type JsonSchema,
  type KernelPaths,
  type PluginRpcRegistry,
} from '@sigma-plus/core'

/** 全局模型选择：普通会话、定时任务、远程端共用这一份。 */
export interface LlmSelection {
  provider: string
  model: string
  reasoning?: string
}

export interface LlmSelectionService {
  get(): LlmSelection | null
  set(selection: LlmSelection | null): Promise<LlmSelection | null>
  /** 每个模型上次选择的思考档位（provider/model → effort）。 */
  reasoningEfforts(): Record<string, string>
  setReasoningEffort(provider: string, model: string, effort: string): Promise<void>
  onChange(listener: (selection: LlmSelection | null) => void): Disposable
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {},
}

export const inject = ['rpc', 'paths', 'events']

const SELECTION_FILE = 'llm-selection.json'
const LEGACY_UI_STATE_FILE = 'ui-state.json'
const REASONING_KEY_SEPARATOR = '/'

interface StoredState {
  selection: LlmSelection | null
  reasoningByModel: Record<string, string>
}

function normalizeSelection(value: unknown): LlmSelection | null {
  if (value === null || typeof value !== 'object') return null
  const record = value as { provider?: unknown; model?: unknown; reasoning?: unknown }
  if (typeof record.provider !== 'string' || !record.provider.trim()) return null
  if (typeof record.model !== 'string' || !record.model.trim()) return null
  const reasoning = typeof record.reasoning === 'string' && record.reasoning !== ''
    ? record.reasoning
    : undefined
  return {
    provider: record.provider.trim(),
    model: record.model.trim(),
    ...(reasoning === undefined ? {} : { reasoning }),
  }
}

function normalizeReasoning(value: unknown): Record<string, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const result: Record<string, string> = {}
  for (const [key, effort] of Object.entries(value as Record<string, unknown>)) {
    if (typeof effort === 'string') result[key] = effort
  }
  return result
}

/** 解析一份状态文件；文件不存在或损坏时返回 undefined。 */
async function readStateFile(file: string): Promise<Partial<StoredState> | undefined> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    return {
      ...(Object.prototype.hasOwnProperty.call(parsed, 'selection')
        ? { selection: normalizeSelection(parsed.selection) }
        : {}),
      ...(Object.prototype.hasOwnProperty.call(parsed, 'reasoningByModel')
        ? { reasoningByModel: normalizeReasoning(parsed.reasoningByModel) }
        : {}),
    }
  } catch {
    return undefined
  }
}

class LlmSelectionStore {
  readonly #file: string
  #state: StoredState = { selection: null, reasoningByModel: {} }
  #queue: Promise<void> = Promise.resolve()

  constructor(homeDir: string) {
    this.#file = join(homeDir, SELECTION_FILE)
  }

  get state(): StoredState {
    return this.#state
  }

  async load(): Promise<void> {
    const own = await readStateFile(this.#file)
    if (own !== undefined) {
      this.#state = {
        selection: own.selection ?? null,
        reasoningByModel: own.reasoningByModel ?? {},
      }
      return
    }
    // 首次升级：沿用旧版 ui-state.json 里已经选好的模型与思考档位记忆。
    const legacy = await readLegacyUiState(dirname(this.#file))
    this.#state = {
      selection: legacy.selection,
      reasoningByModel: legacy.reasoningByModel,
    }
    if (legacy.selection !== null || Object.keys(legacy.reasoningByModel).length > 0) {
      await this.save()
    }
  }

  update(transform: (state: StoredState) => StoredState): Promise<void> {
    this.#queue = this.#queue.catch(() => undefined).then(async () => {
      this.#state = transform(this.#state)
      await this.save()
    })
    return this.#queue
  }

  async save(): Promise<void> {
    const payload = `${JSON.stringify({
      version: 1,
      selection: this.#state.selection,
      reasoningByModel: this.#state.reasoningByModel,
    }, null, 2)}\n`
    await mkdir(dirname(this.#file), { recursive: true })
    const temp = `${this.#file}.tmp`
    await writeFile(temp, payload, 'utf8')
    await rename(temp, this.#file)
  }
}

/** 旧版 ui-state.json 的字段名是 llmSelection，单独读取一次做迁移。 */
async function readLegacyUiState(homeDir: string): Promise<StoredState> {
  try {
    const text = await readFile(join(homeDir, LEGACY_UI_STATE_FILE), 'utf8')
    const parsed = JSON.parse(text) as { llmSelection?: unknown; reasoningByModel?: unknown }
    return {
      selection: normalizeSelection(parsed.llmSelection),
      reasoningByModel: normalizeReasoning(parsed.reasoningByModel),
    }
  } catch {
    return { selection: null, reasoningByModel: {} }
  }
}

export async function apply(ctx: Context): Promise<void> {
  const paths = ctx.require<KernelPaths>('paths')
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  const events = ctx.require<EventBus>('events')

  const store = new LlmSelectionStore(paths.homeDir)
  await store.load()

  const listeners = new Set<(selection: LlmSelection | null) => void>()
  const notify = (selection: LlmSelection | null): void => {
    for (const listener of [...listeners]) {
      try {
        listener(selection)
      } catch (error) {
        ctx.logger.warn('全局模型选择订阅者执行失败', error)
      }
    }
    events.emit('llm-selection/changed', selection)
  }

  const service: LlmSelectionService = {
    get: () => store.state.selection,
    async set(input) {
      const next = input === null ? null : normalizeSelection(input)
      if (input !== null && next === null) {
        throw new Error('模型选择缺少 provider 或 model')
      }
      const rawReasoning = input !== null && typeof input === 'object' && 'reasoning' in input
        ? (input as { reasoning?: unknown }).reasoning
        : undefined
      await store.update((state) => {
        const reasoningByModel = { ...state.reasoningByModel }
        if (next && typeof rawReasoning === 'string') {
          reasoningByModel[`${next.provider}${REASONING_KEY_SEPARATOR}${next.model}`] = rawReasoning
        }
        return { selection: next, reasoningByModel }
      })
      notify(next)
      return next
    },
    reasoningEfforts: () => ({ ...store.state.reasoningByModel }),
    async setReasoningEffort(provider, model, effort) {
      if (!provider || !model) throw new Error('缺少 provider 或 model')
      const key = `${provider}${REASONING_KEY_SEPARATOR}${model}`
      await store.update((state) => ({
        selection: state.selection,
        reasoningByModel: { ...state.reasoningByModel, [key]: effort },
      }))
      const current = store.state.selection
      if (current && current.provider === provider && current.model === model) {
        const next: LlmSelection = {
          provider: current.provider,
          model: current.model,
          ...(effort === '' ? {} : { reasoning: effort }),
        }
        await store.update((state) => ({ ...state, selection: next }))
        notify(next)
      }
    },
    onChange(listener) {
      listeners.add(listener)
      return toDisposable(() => {
        listeners.delete(listener)
      })
    },
  }
  ctx.provide('llm-selection', service)

  ctx.effect(() => rpc.register(ctx, 'get', {
    description: '读取全局模型选择',
    execute: () => service.get(),
  }))
  ctx.effect(() => rpc.register(ctx, 'set', {
    description: '写入全局模型选择',
    inputSchema: {
      type: 'object',
      additionalProperties: true,
      properties: {
        provider: { type: 'string' },
        model: { type: 'string' },
        reasoning: { type: 'string' },
      },
    },
    execute: (payload: unknown) => service.set(
      payload === null || payload === undefined ? null : payload as LlmSelection,
    ),
  }))
  ctx.effect(() => rpc.register(ctx, 'reasoning-efforts', {
    description: '读取每个模型的思考档位记忆',
    execute: () => service.reasoningEfforts(),
  }))
  ctx.effect(() => rpc.register(ctx, 'set-reasoning-effort', {
    description: '记住某个模型的思考档位',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        provider: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string' },
      },
    },
    execute: (payload: unknown) => {
      const data = (payload ?? {}) as { provider?: unknown; model?: unknown; effort?: unknown }
      return service.setReasoningEffort(
        typeof data.provider === 'string' ? data.provider : '',
        typeof data.model === 'string' ? data.model : '',
        typeof data.effort === 'string' ? data.effort : '',
      ).then(() => ({}))
    },
  }))
}

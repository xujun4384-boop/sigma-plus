import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

/** 上次在聊天里选的模型；重启后恢复。 */
export interface LlmSelectionState {
  provider: string
  model: string
  reasoning?: string
}

/** 外观模式：自动（按时间）/ 深色 / 浅色。 */
export type ThemeMode = 'auto' | 'dark' | 'light'

export interface UiState {
  disabled: string[]
  activeLayoutId: string | null
  /** 外观模式；默认自动，按时间在深色与浅色之间切换。 */
  theme: ThemeMode
  llmSelection: LlmSelectionState | null
  /** 每个模型上次选过的思考档位；key 为 `provider/model`，空串表示「默认」。 */
  reasoningByModel: Record<string, string>
  /** 打开的目标文件夹；null 表示还没选过，使用应用目录。 */
  workspacePath: string | null
  /** 每个工作目录额外附加的目录；key 是规范化后的工作目录。 */
  extrasByWorkspace: Record<string, string[]>
  /** 布局插件自己保存的状态（例如用户拖出来的栏位宽度），key 是布局 id。 */
  layoutState: Record<string, Record<string, LayoutValue>>
  /** 是否监听工作区文件变化：默认关闭，按需在设置里打开。 */
  watchWorkspace: boolean
  /** 上次打开的会话；重启或重开面板时回到这里，手机端不依赖它。 */
  lastSessionId: string | null
  /** 每个会话最后读到哪里（ISO 时间）；之后结束的回合计入未读。 */
  sessionReadAt: Record<string, string>
  /** 未读功能的起点：没有单独阅读记录的会话都以它为准，避免升级时把历史任务算成未读。 */
  unreadSince: string | null
}

/** 布局状态的取值只允许基元，避免存进无法序列化的结构。 */
export type LayoutValue = string | number | boolean

const MAX_LAYOUT_VALUE_LENGTH = 200

const DEFAULT_STATE: UiState = {
  disabled: [],
  activeLayoutId: null,
  theme: 'auto',
  llmSelection: null,
  reasoningByModel: {},
  workspacePath: null,
  extrasByWorkspace: {},
  layoutState: {},
  watchWorkspace: false,
  lastSessionId: null,
  sessionReadAt: {},
  unreadSince: null,
}

function workspaceKey(root: string): string {
  const resolved = resolve(root)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** UI 插件启停、活动布局与模型选择的持久化状态。 */
export class UiStateStore {
  readonly #file: string
  #state: UiState = { ...DEFAULT_STATE, disabled: [] }

  constructor(file: string) {
    this.#file = file
  }

  async load(): Promise<UiState> {
    try {
      const text = await readFile(this.#file, 'utf8')
      const parsed = JSON.parse(text) as Partial<UiState>
      const selection = parsed.llmSelection
      this.#state = {
        disabled: Array.isArray(parsed.disabled)
          ? parsed.disabled.filter((id): id is string => typeof id === 'string')
          : [],
        activeLayoutId: typeof parsed.activeLayoutId === 'string' ? parsed.activeLayoutId : null,
        theme: sanitizeTheme(parsed.theme),
        workspacePath: typeof parsed.workspacePath === 'string' && parsed.workspacePath !== ''
          ? parsed.workspacePath
          : null,
        extrasByWorkspace: sanitizeExtras(parsed.extrasByWorkspace),
        reasoningByModel: sanitizeReasoning(parsed.reasoningByModel),
        layoutState: sanitizeLayoutState(parsed.layoutState),
        watchWorkspace: parsed.watchWorkspace === true,
        lastSessionId: typeof parsed.lastSessionId === 'string' && parsed.lastSessionId !== ''
          ? parsed.lastSessionId
          : null,
        sessionReadAt: sanitizeReadAt(parsed.sessionReadAt),
        unreadSince: typeof parsed.unreadSince === 'string' && parsed.unreadSince !== ''
          ? parsed.unreadSince
          : null,
        llmSelection: selection
          && typeof selection.provider === 'string'
          && typeof selection.model === 'string'
          ? {
            provider: selection.provider,
            model: selection.model,
            ...(typeof selection.reasoning === 'string' && selection.reasoning !== ''
              ? { reasoning: selection.reasoning }
              : {}),
          }
          : null,
      }
    } catch {
      this.#state = { ...DEFAULT_STATE, disabled: [] }
    }
    return this.get()
  }

  get(): UiState {
    return { ...this.#state, disabled: [...this.#state.disabled] }
  }

  isEnabled(id: string): boolean {
    return !this.#state.disabled.includes(id)
  }

  async setPluginEnabled(id: string, enabled: boolean): Promise<void> {
    const disabled = new Set(this.#state.disabled)
    if (enabled) disabled.delete(id)
    else disabled.add(id)
    this.#state.disabled = [...disabled]
    await this.#save()
  }

  async setActiveLayout(id: string | null): Promise<void> {
    this.#state.activeLayoutId = id
    await this.#save()
  }

  /** 外观模式；'auto' 表示按时间自动切换。 */
  async setTheme(theme: ThemeMode): Promise<void> {
    this.#state.theme = theme
    await this.#save()
  }

  async setLlmSelection(selection: LlmSelectionState | null): Promise<void> {
    this.#state.llmSelection = selection
    await this.#save()
  }

  /** 每个模型上次选择的思考档位（provider/model → effort）。 */
  reasoningEfforts(): Record<string, string> {
    return { ...this.#state.reasoningByModel }
  }

  /** 记住某个模型的思考档位；空串表示用户显式选了「默认」。 */
  async setReasoningEffort(provider: string, model: string, effort: string): Promise<void> {
    this.#state.reasoningByModel[`${provider}/${model}`] = effort
    await this.#save()
  }

  async setWorkspacePath(path: string | null): Promise<void> {
    this.#state.workspacePath = path
    await this.#save()
  }

  workspaceExtras(root: string): string[] {
    return [...(this.#state.extrasByWorkspace[workspaceKey(root)] ?? [])]
  }

  async setWorkspaceExtras(root: string, dirs: string[]): Promise<void> {
    const key = workspaceKey(root)
    if (dirs.length === 0) delete this.#state.extrasByWorkspace[key]
    else this.#state.extrasByWorkspace[key] = [...dirs]
    await this.#save()
  }

  /** 布局插件自己保存的界面状态；没有保存过时返回空对象。 */
  layoutState(layoutId: string): Record<string, LayoutValue> {
    return { ...(this.#state.layoutState[layoutId] ?? {}) }
  }

  async setLayoutState(layoutId: string, state: Record<string, LayoutValue>): Promise<void> {
    this.#state.layoutState[layoutId] = { ...state }
    await this.#save()
  }

  /** 开关工作区文件监听；默认关闭，避免大项目构建产物拖慢主进程。 */
  async setWatchWorkspace(enabled: boolean): Promise<void> {
    this.#state.watchWorkspace = enabled
    await this.#save()
  }

  /** 上次打开的会话 id；null 表示新会话或还没打开过。 */
  lastSessionId(): string | null {
    return this.#state.lastSessionId
  }

  async setLastSessionId(id: string | null): Promise<void> {
    this.#state.lastSessionId = id
    await this.#save()
  }

  /** 某个会话最后读到哪里；没有记录表示这次升级之前就存在，按已读处理。 */
  sessionReadAt(id: string): string | undefined {
    return this.#state.sessionReadAt[id]
  }

  /**
   * 标记某个会话已读到 at（默认现在）。
   * 同一轮会从两条事件路径各来一次：传入事件时间时，重复调用自然被跳过。
   */
  async markSessionRead(id: string, at = new Date().toISOString()): Promise<void> {
    const last = this.#state.sessionReadAt[id]
    if (last && last >= at) return
    this.#state.sessionReadAt[id] = at
    await this.#save()
  }

  /** 首次见到的历史会话用「未读起点」兜底：此刻之后完成的回合计入未读。 */
  async ensureUnreadSince(): Promise<string> {
    if (this.#state.unreadSince) return this.#state.unreadSince
    const now = new Date().toISOString()
    this.#state.unreadSince = now
    await this.#save()
    return now
  }

  async #save(): Promise<void> {
    await mkdir(dirname(this.#file), { recursive: true })
    await writeFile(this.#file, `${JSON.stringify(this.#state, null, 2)}\n`, 'utf8')
  }
}

/** 外观模式只认三个值，其余一律回落为自动。 */
function sanitizeTheme(value: unknown): ThemeMode {
  return value === 'dark' || value === 'light' ? value : 'auto'
}

/**
 * 思考档位记忆：只接受字符串键值。
 * 空串是有效值，表示用户显式选了「默认」，与「没记过」区分开。
 */
function sanitizeReasoning(value: unknown): Record<string, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const output: Record<string, string> = {}
  for (const [key, effort] of Object.entries(value as Record<string, unknown>)) {
    if (typeof effort !== 'string') continue
    if (key.length === 0 || key.length > MAX_LAYOUT_VALUE_LENGTH) continue
    output[key] = effort
  }
  return output
}

/** 阅读位置只认字符串；键是会话 id，值是可比较的 ISO 时间。 */
function sanitizeReadAt(value: unknown): Record<string, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const output: Record<string, string> = {}
  for (const [id, at] of Object.entries(value as Record<string, unknown>)) {
    if (typeof at !== 'string' || at.length === 0 || at.length > MAX_LAYOUT_VALUE_LENGTH) continue
    if (id.length === 0 || id.length > MAX_LAYOUT_VALUE_LENGTH) continue
    output[id] = at
  }
  return output
}

function sanitizeExtras(value: unknown): Record<string, string[]> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const output: Record<string, string[]> = {}
  for (const [key, dirs] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(dirs)) continue
    const list = dirs.filter((dir): dir is string => typeof dir === 'string' && dir !== '')
    if (list.length > 0) output[key] = list
  }
  return output
}

function sanitizeLayoutState(value: unknown): Record<string, Record<string, LayoutValue>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const output: Record<string, Record<string, LayoutValue>> = {}
  for (const [layoutId, raw] of Object.entries(value as Record<string, unknown>)) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
    const entry: Record<string, LayoutValue> = {}
    for (const [key, item] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof item === 'number') {
        if (Number.isFinite(item)) entry[key] = item
      } else if (typeof item === 'boolean') {
        entry[key] = item
      } else if (typeof item === 'string' && item.length <= MAX_LAYOUT_VALUE_LENGTH) {
        entry[key] = item
      }
    }
    if (Object.keys(entry).length > 0) output[layoutId] = entry
  }
  return output
}

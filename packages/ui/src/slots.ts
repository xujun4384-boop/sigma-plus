/**
 * UI 插槽契约。宿主只认"插槽名 + 贡献"，不认任何具体面板。
 * 这里刻意不依赖 React 或 Node：同一份逻辑既能在浏览器跑，也能被测试直接引用。
 */

export interface Disposable {
  dispose(): void
}

export type SlotKind = 'single' | 'list'

export interface UiSlotDeclaration {
  name: string
  description?: string
  /** single 只取第一个贡献；list 全部渲染。 */
  kind?: SlotKind
}

export interface UiPluginSummary {
  id: string
  name?: string
  kind?: string
}

export interface UiHostInfo {
  plugins: readonly UiPluginSummary[]
  slots: readonly string[]
}

export type UiCleanup = () => void

// ── 宿主桥（Electron preload 注入；纯 Web 预览时只有部分能力）──

export interface UiToolSummary {
  name: string
  description: string
}

export interface UiDirEntry {
  name: string
  path: string
  type: 'file' | 'directory'
}

export interface UiFileContent {
  path: string
  content: string
  extension: string
}

export interface UiAgentEvent {
  type: string
  data: unknown
  /** 事件落盘时间（ISO），实时消息用它显示与历史一致的时间。 */
  ts?: string
}

export interface UiAgentEventEnvelope {
  runId: string
  sessionId?: string
  event: UiAgentEvent
}

/** 流式增量：只用于实时展示，不落会话日志。 */
export interface UiAgentDelta {
  kind: 'text' | 'reasoning'
  text: string
}

export interface UiAgentDeltaEnvelope {
  runId: string
  sessionId?: string
  delta: UiAgentDelta
}

/** 工具内部子流程的实时通知：只给界面看，不落会话日志。 */
export interface UiAgentStreamEnvelope {
  runId: string
  type: string
  data: unknown
}

/** 命令审批请求：执行前需要用户确认时由宿主推送。 */
export interface UiApprovalRequest {
  id: string
  title: string
  detail?: string
  reason?: string
  /** 发起审批的会话；并行时界面据此标注来源。 */
  sessionId?: string
  /** 会话标题（首条用户消息的截断），由宿主补齐。 */
  sessionTitle?: string
}

export interface UiApprovalBridge {
  onRequest(listener: (request: UiApprovalRequest) => void): UiCleanup
  /** 请求已被处理（允许/拒绝/超时）时通知界面收起弹窗。 */
  onSettled?(listener: (payload: { id: string; answer: string }) => void): UiCleanup
  answer(id: string, allow: boolean): Promise<void>
}

// ── 询问用户（ask_user_question） ──

export interface UiQuestionOption {
  label: string
  description?: string
}

export interface UiQuestionItem {
  id: string
  question: string
  header?: string
  detail?: string
  options?: UiQuestionOption[]
  multiSelect?: boolean
  required?: boolean
  intent?: UiQuestionIntent
}

export type UiQuestionIntent =
  | { kind: 'plan-review'; approve: string }
  | { kind: 'approval'; approve: string; reject: string; always?: string }

export interface UiQuestionAnswerItem {
  id: string
  selected: string[]
  custom?: string
}

export interface UiQuestionRequest {
  id: string
  sessionId: string
  questions: UiQuestionItem[]
  createdAt: string
  /** 会话标题（首条用户消息的截断），由宿主补齐；并行时用于区分来源。 */
  sessionTitle?: string
  /** 工具调用 id：界面据此把问题挂回工具卡片。 */
  callId?: string
  /** 限时提问的截止时间；超时后问题仍可回答。 */
  expiresAt?: string
}

export interface UiQuestionResult {
  requestId: string
  outcome: 'answered' | 'cancelled'
  answers: UiQuestionAnswerItem[]
}

export interface UiQuestionBridge {
  /** 界面重连时补画尚未回答的请求。 */
  pending(): Promise<UiQuestionRequest[]>
  answer(
    requestId: string,
    reply: { answers: UiQuestionAnswerItem[] } | { cancelled: true },
  ): Promise<boolean>
  onRequest(listener: (request: UiQuestionRequest) => void): UiCleanup
  onSettled?(listener: (result: UiQuestionResult) => void): UiCleanup
}

/** 无边框窗口控制。浏览器预览时不存在。 */
export interface UiWindowControl {
  minimize(): Promise<void>
  toggleMaximize(): Promise<boolean>
  close(): Promise<void>
  isMaximized(): Promise<boolean>
  onMaximizeChange(listener: (maximized: boolean) => void): UiCleanup
  /** 把主窗口隐藏到系统托盘（不退出应用）；桌面宿主未提供时为空。 */
  hideToTray?(): Promise<void>
  /** 从系统托盘恢复主窗口。 */
  showFromTray?(): Promise<void>
}

/** 模型能力摘要：UI 用它做选择器与上下文提示。 */
export interface UiModelInfo {
  provider: string
  /** 厂商显示名；选择器按厂商分组/分步展示时用它，缺省退回 provider。 */
  providerName?: string
  id: string
  name?: string
  contextWindow?: number
  maxOutputTokens?: number
  /** 仅用于模型选择器展示的倍率；0 表示免费。 */
  displayMultiplier?: number
  reasoningEfforts?: readonly string[]
  defaultReasoning?: string
}

/** 随消息一起发送的图片（base64，不含 data: 前缀）。 */
export interface UiAgentImage {
  mediaType: string
  data: string
  name?: string
}

export interface UiAgentRunOptions {
  provider?: string
  model?: string
  reasoning?: string
  /** 续写已有会话；缺省新建。 */
  sessionId?: string
  /** 随本轮用户消息发送的图片（截图、图片附件）。 */
  images?: readonly UiAgentImage[]
}

/** 会话列表条目：只带列表需要的事实，不含消息正文。 */
export interface UiSessionSummary {
  id: string
  cwd?: string
  model?: string
  provider?: string
  /** 最后一条事件的时间（ISO）。 */
  updatedAt?: string
  /**
   * 对话轮数：一条用户输入算一轮，不含模型的过程旁白。
   * 可选：主进程产物比 UI 插件旧时拿不到这个字段，插件要自行兜底。
   */
  turnCount?: number
  /** 第一条用户消息的截断摘要，用作标题。 */
  title?: string
  /** 最新一轮的收尾状态：正常完成 / 中断 / 失败。 */
  status?: 'running' | 'completed' | 'interrupted' | 'failed'
  /** 未读回复数：上次看过之后该会话又完成了多少轮回答；0 表示没有未读。 */
  unreadCount?: number
}

export interface UiActiveRun {
  runId: string
  sessionId?: string
  origin?: 'desktop' | 'remote'
  startedAt?: string
  streamingText?: string
  streamingReasoning?: string
}

export interface UiSessionMessage {
  /** 对应消息事件的 ISO 时间；仅供界面展示，不属于模型消息。 */
  timestamp?: string
  role?: string
  content?: string | Array<{ type?: string; text?: string; id?: string; name?: string; arguments?: string }>
  isError?: boolean
  name?: string
  toolCallId?: string
  /** 工具结果的 details（宿主按 callId 回填，用于历史里显示文件改动统计）。 */
  data?: unknown
}

export interface UiSessionDetail {
  id: string
  cwd?: string
  isCurrentWorkspace?: boolean
  messages: UiSessionMessage[]
  /** 最后一轮以失败收尾时的错误信息：打开会话时补一行提示，避免只看到列表灰点。 */
  lastError?: { message: string; at?: string }
}

export type UiSessionSearchScope = 'workspace' | 'global'

export interface UiSessionSearchHit {
  id: string
  cwd: string
  title: string
  updatedAt?: string
  ordinal: number
  role: string
  messageIndex: number
  textBlockIndex: number
  snippet: string
}

export interface UiSessionSearchResult {
  results: UiSessionSearchHit[]
  total: number
  truncated: boolean
}

/** 预置的模型服务：由 provider 插件声明，设置里一键添加。 */
export interface UiLlmPreset {
  /** 写回哪个插件的配置。 */
  pluginId: string
  /** 协议标识（openai / anthropic），用于分组与展示。 */
  protocol: string
  id: string
  name: string
  description?: string
  /** 直接并入插件配置的服务端点对象（含模型清单）。 */
  route: Record<string, unknown>
}

/** 上次选择的模型：重启后由宿主恢复。 */
export interface UiLlmSelection {
  provider: string
  model: string
  reasoning?: string
}

/** 一个 MCP server 的运行状态快照。 */
export interface UiMcpServerStatus {
  id: string
  transport: string
  tools: string[]
  error?: string
}

/** MCP 目录条目：config 直接写进 mcp-client 的 servers 数组。 */
export interface UiMcpCatalogEntry {
  id: string
  name: string
  description?: string
  source: string
  config: Record<string, unknown>
}

export interface UiMcpState {
  servers: UiMcpServerStatus[]
  catalog: UiMcpCatalogEntry[]
  /** registry 仍在后台拉取，UI 可稍后自动刷新。 */
  pending?: boolean
}

/** 目标文件夹（工作区）：选择后所有文件操作与新建会话都以它为根。 */
export interface UiWorkspaceInfo {
  path: string
}

export interface UiWorkspaceBridge {
  get(): Promise<UiWorkspaceInfo>
  choose(): Promise<UiWorkspaceInfo | null>
  extras(): Promise<{ dirs: string[] }>
  addExtra(): Promise<{ dirs: string[] } | null>
  removeExtra(path: string): Promise<{ dirs: string[] }>
}

/** 工作区文件变化（增删改目录/文件）的批量通知。 */
export interface UiFsChange {
  paths: string[]
}

/** 终端会话：由内核 terminal 插件维护，界面只读展示。 */
export interface UiTerminalSession {
  id: string
  sessionId: string
  command: string
  cwd: string
  origin: 'agent' | 'user'
  status: 'running' | 'done' | 'failed'
  exitCode: number | null
  startedAt: number
  endedAt?: number
  truncated: boolean
  /** 等待窗口结束仍在运行：调用方已经交回控制权，它自己在后台跑。 */
  background: boolean
}

/** 终端会话状态变化（开始 / 转入后台 / 结束）。 */
export interface UiTerminalChange {
  session: UiTerminalSession
}

export interface UiHostBridge {
  listTools(): Promise<UiToolSummary[]>
  invokePlugin(pluginId: string, operation: string, payload?: unknown): Promise<unknown>
  invokeTool(name: string, args: Record<string, unknown>): Promise<unknown>
  /** 用系统浏览器打开 http/https 链接。 */
  openExternal?(url: string): Promise<void>
  listDir?(path: string): Promise<UiDirEntry[]>
  readFile?(path: string): Promise<UiFileContent>
  /** 读二进制文件为 base64（用于 DOCX / XLSX / 图片预览）。 */
  readFileAsBase64?(path: string): Promise<{ path: string; base64: string }>
  /**
   * 读会话里的媒体（图片等）：会话日志只存引用，回放时要按 ref 取回字节。
   * 取不到返回空，调用方自行降级。
   */
  readSessionMedia?(
    sessionId: string,
    ref: string,
  ): Promise<{ mediaType: string; base64: string } | undefined>
  /** 给 PDF / 视频 / 音频返回可直接加载的媒体 URL（本地 http + Range）。 */
  getFileUrl?(path: string): Promise<{ url: string }>
  /** 写文本文件（编辑器保存）。 */
  writeFile?(path: string, content: string): Promise<{ path: string }>
  /** 新建空文件；同名已存在时报错。路径可为工作区相对路径。 */
  createFile?(path: string): Promise<{ path: string }>
  /** 新建文件夹；同名已存在时报错。 */
  createFolder?(path: string): Promise<{ path: string }>
  /** 重命名（同目录内改名）。 */
  renameEntry?(path: string, name: string): Promise<{ path: string }>
  /** 删除文件或文件夹（递归）；根目录不可删除。 */
  deleteEntry?(path: string): Promise<{ path: string }>
  /** 复制到目标文件夹（同名冲突会报错）。 */
  copyEntry?(source: string, targetDir: string): Promise<{ path: string }>
  /** 移动到目标文件夹（跨盘自动回落为复制+删除）。 */
  moveEntry?(source: string, targetDir: string): Promise<{ path: string }>
  /** 在系统文件管理器中定位该文件。 */
  showItemInFolder?(path: string): Promise<void>
  /** 用系统默认程序打开文件（不是应用内预览）。 */
  openPath?(path: string): Promise<{ path: string }>
  /** 用系统文件选择器选一个或多个文件；取消返回空数组。 */
  selectFiles?(): Promise<string[]>
  /** 写入系统剪贴板（复制路径）。 */
  writeClipboard?(text: string): Promise<void>
  /** 系统拖入的 File → 磁盘绝对路径（Electron 的 webUtils）。 */
  getPathForFile?(file: File): string
  /** 各模型上次选择的思考档位（key 为 `provider/model`）。 */
  reasoningEfforts?(): Promise<Record<string, string>>
  /** 记住某个模型的思考档位；空串表示回到默认。 */
  setReasoningEffort?(provider: string, model: string, effort: string): Promise<void>
  /** PPTX → base64 图片数组（先 node-pptx-png-v2，失败回落 LibreOffice）。 */
  convertPptxToImages?(path: string): Promise<{ success: boolean; images?: string[]; error?: string }>
  listModels?(): Promise<UiModelInfo[]>
  listLlmPresets?(): Promise<UiLlmPreset[]>
  getLlmSelection?(): Promise<UiLlmSelection | null>
  setLlmSelection?(selection: UiLlmSelection | null): Promise<void>
  /** 任一端的模型选择变化（桌面 / 手机 / 平板共用全局选择）。 */
  onLlmSelectionChanged?(listener: (selection: UiLlmSelection | null) => void): UiCleanup
  /** 凭据是否已存在（托管存储 / 环境变量 / .env 任一处）。 */
  hasCredential?(ref: string): Promise<boolean>
  /** 读取 settingsSchema 声明的配置项当前值；仅非敏感配置可用，API Key 不开放。 */
  getCredential?(ref: string): Promise<string | undefined>
  /** 把 API Key 存进托管凭据仓库。 */
  setCredential?(ref: string, value: string): Promise<void>
  /** 从托管凭据仓库删除某个值；环境变量 / .env 中的值不受影响。 */
  deleteCredential?(ref: string): Promise<void>
  runAgent?(runId: string, prompt: string, options?: UiAgentRunOptions): Promise<unknown>
  cancelAgent?(runId: string): Promise<void>
  activeRuns?(): Promise<UiActiveRun[]>
  listSessions?(): Promise<UiSessionSummary[]>
  searchSessions?(query: string, scope: UiSessionSearchScope): Promise<UiSessionSearchResult>
  readSession?(id: string): Promise<UiSessionDetail>
  /** 删除会话日志（含媒体附件）。 */
  deleteSession?(id: string): Promise<void>
  /** 上次打开的会话 id：重启后据此回到原会话。 */
  getLastSessionId?(): Promise<string | null>
  /** 记住当前打开的会话；传 null 表示回到新会话。 */
  setLastSessionId?(id: string | null): Promise<void>
  onAgentState?(listener: (payload: { runId: string; sessionId?: string; active: boolean; phase?: string; origin?: 'desktop' | 'remote' }) => void): UiCleanup
  onAgentEvent?(listener: (payload: UiAgentEventEnvelope) => void): UiCleanup
  onAgentDelta?(listener: (payload: UiAgentDeltaEnvelope) => void): UiCleanup
  onAgentStream?(listener: (payload: UiAgentStreamEnvelope) => void): UiCleanup
  /** 目标文件夹读写。 */
  workspace?: UiWorkspaceBridge
  /** 目标文件夹变化（含手机端远程切换）：界面据此整体刷新。 */
  onWorkspaceChanged?(listener: (payload: { path?: string; extras?: string[] }) => void): UiCleanup
  /** 工作区文件变化：文件树据此实时刷新。 */
  onFsChange?(listener: (payload: UiFsChange) => void): UiCleanup
  /** 文件内容变化：预览据此自动重载。 */
  onFileChange?(listener: (payload: UiFsChange) => void): UiCleanup
  /** 内核重建（插件安装/卸载/启停）后触发：界面据此刷新插件相关视图。 */
  onKernelChange?(listener: () => void): UiCleanup
  /** 会话被宿主追加了新回合（如迟到回答）：界面据此重读该会话。 */
  onSessionUpdated?(listener: (payload: { id: string }) => void): UiCleanup
  /** 宿主请求打开某个会话（例如点击系统通知）：界面据此切换到对应对话。 */
  onOpenSession?(listener: (sessionId: string) => void): UiCleanup
  /** 终端会话状态变化：界面据此增量刷新运行中终端，不再轮询。 */
  onTerminalChanged?(listener: (payload: UiTerminalChange) => void): UiCleanup
  /** 命令审批：需要用户确认时推送。 */
  approvals?: UiApprovalBridge
  /** 工具向用户提问：界面渲染表单并回传答案。 */
  questions?: UiQuestionBridge
  windowControl?: UiWindowControl
}

// ── UI 插件管理 ──

export interface UiPluginInfo {
  id: string
  name?: string
  enabled: boolean
  locked: boolean
}

/** 供设置页生成表单的 JSON Schema 子集（与内核契约同形，但 UI 包不依赖内核）。 */
export interface UiJsonSchema {
  type?: string | string[]
  title?: string
  description?: string
  /** 表单渲染提示（不影响校验）：reasoning-efforts / reasoning-level / reasoning-params。 */
  format?: string
  /** 表单不展示该字段，但数据原样保留并参与校验。 */
  hidden?: boolean
  properties?: Record<string, UiJsonSchema>
  required?: string[]
  items?: UiJsonSchema
  enum?: readonly unknown[]
  default?: unknown
  additionalProperties?: boolean | UiJsonSchema
  minimum?: number
  maximum?: number
  minItems?: number
  maxItems?: number
  pattern?: string
}

/** 统一插件描述：UI 插件与内核插件共用一套设置页。 */
export interface UiPluginDescriptor {
  id: string
  name?: string
  version?: string
  kind?: string
  runtime?: string
  description?: string
  source: 'ui' | 'kernel'
  enabled: boolean
  locked: boolean
  status?: string
  /** 插件被隔离时的可读原因，供设置页排障。 */
  error?: string
  config?: Record<string, unknown>
  configSchema?: UiJsonSchema
  /** 内核插件声明的界面：由通用渲染插件画出来，不需要前端代码。 */
  ui?: UiPluginUiSpec
  /** 内核插件已注册的 RPC 操作。 */
  operations?: UiPluginOperationInfo[]
}

/** 声明式界面的视图类型（与内核清单协议同形）。 */
export type UiPluginView = 'list' | 'table' | 'keyvalue' | 'json' | 'log'

export interface UiPluginPanelSource {
  operation: string
  /** 参数值里的 `${sessionId}` 等占位符由通用渲染器替换。 */
  params?: Record<string, unknown>
  pollMs?: number
}

export interface UiPluginPanel {
  id: string
  title: string
  view?: UiPluginView
  source: UiPluginPanelSource
  fields?: string[]
  emptyText?: string
}

export interface UiPluginAction {
  label: string
  operation: string
  params?: Record<string, unknown>
  confirm?: boolean
}

export interface UiPluginUiSpec {
  slot?: string
  title?: string
  order?: number
  panels: UiPluginPanel[]
  actions?: UiPluginAction[]
}

export interface UiPluginOperationInfo {
  name: string
  description?: string
  permission: string
  inputSchema?: UiJsonSchema
}

export interface UiPluginChangeResult {
  restartRequired?: boolean
  /** 内核已就地重新加载，无需重启。 */
  reloaded?: boolean
  /** UI 插件保存后的有效配置（已补 schema 默认值）。 */
  config?: Record<string, unknown>
}

/** 设置页使用的插件管理 API：同时覆盖 UI 插件与内核插件。 */
export interface UiPluginAdmin {
  list(): Promise<UiPluginDescriptor[]>
  setEnabled(id: string, enabled: boolean): Promise<UiPluginChangeResult>
  setConfig(id: string, config: Record<string, unknown>): Promise<UiPluginChangeResult>
  onChange(listener: () => void): UiCleanup
}

/** 插件可以贡献自己的设置页，类似 dsh 的 settings section。 */
export interface UiSettingsPage {
  id: string
  title: string
  order?: number
  render(mount: HTMLElement, context: UiContext): void | UiCleanup
}

export interface UiSettingsPageEntry extends UiSettingsPage {
  pluginId: string
}

export interface UiLayoutInfo {
  id: string
  pluginId: string
}

/** 外观模式：auto 按时间自动切换。 */
export type UiThemeMode = 'auto' | 'dark' | 'light'

/** 宿主侧持久化接口，由 preload 注入；纯 Web 预览时不存在。 */
export interface UiManagerBridge {
  listPlugins(): Promise<UiPluginInfo[]>
  setPluginEnabled(id: string, enabled: boolean): Promise<void>
  setActiveLayout(id: string | null): Promise<void>
  /** 布局插件自己的界面状态（栏位宽度等）。 */
  getLayoutState?(id: string): Promise<Record<string, unknown>>
  setLayoutState?(id: string, state: Record<string, unknown>): Promise<void>
  /** 外观模式的持久化。 */
  getTheme?(): Promise<UiThemeMode>
  setTheme?(mode: UiThemeMode): Promise<void>
  /** 工作区文件监听开关的持久化。 */
  getWatchWorkspace?(): Promise<boolean>
  setWatchWorkspace?(enabled: boolean): Promise<void>
}

/** 插件拿到的管理器 API：启停插件、查看与切换布局。 */
export interface UiManagerApi {
  listPlugins(): Promise<UiPluginInfo[]>
  setPluginEnabled(id: string, enabled: boolean): Promise<void>
  listLayouts(): UiLayoutInfo[]
  getActiveLayoutId(): string | null
  setActiveLayout(id: string | null): Promise<void>
  /** 当前外观模式（自动 / 深色 / 浅色）。 */
  getThemeMode(): UiThemeMode
  /** 切换外观模式：立即生效并持久化。 */
  setThemeMode(mode: UiThemeMode): void
  /** 读取布局自己保存的状态；没有保存过时返回空对象。 */
  getLayoutState(id: string): Promise<Record<string, unknown>>
  /** 保存布局自己的状态（例如用户拖出来的栏位宽度）。 */
  setLayoutState(id: string, state: Record<string, unknown>): Promise<void>
  /** 是否监听工作区文件变化（默认关闭）。 */
  getWatchWorkspace(): Promise<boolean>
  /** 开关工作区文件监听：打开后文件树与预览会跟随磁盘变化。 */
  setWatchWorkspace(enabled: boolean): Promise<void>
  onChange(listener: () => void): UiCleanup
}

// ── 插件间事件总线 ──

export interface UiEventBus {
  on<T = unknown>(type: string, handler: (payload: T) => void): UiCleanup
  emit<T = unknown>(type: string, payload: T): void
}

// ── 上下文 ──

export interface UiContext {
  readonly host: UiHostInfo
  readonly theme: 'light' | 'dark'
  readonly bridge?: UiHostBridge
  readonly events: UiEventBus
  readonly ui: UiManagerApi
  readonly plugins: UiPluginAdmin
  readonly settingsPages: readonly UiSettingsPageEntry[]
  /** 某个插槽当前是否有贡献；布局据此决定要不要为它留出空间。 */
  hasContributions(slot: string): boolean
  /** 读取某个 UI 插件的有效配置；插件应传入自己清单里的 id。 */
  getPluginConfig(id: string): Readonly<Record<string, unknown>>
  setTheme(theme: 'light' | 'dark'): void
  /** 注入一段插件自有的样式，返回值撤销时移除。 */
  addStyle(css: string): UiCleanup
  log(message: string): void
}

/** 布局贡献：负责往宿主根节点里搭出插槽容器。 */
export interface UiLayout {
  id: string
  order?: number
  render(host: HTMLElement, context: UiContext): void | UiCleanup
}

export interface UiLayoutEntry extends UiLayout {
  pluginId: string
}

export interface UiContribution {
  id: string
  slot: string
  order?: number
  title?: string
  /**
   * panel 渲染成标准卡片；none 直接注入容器，适合按钮等界面元素；
   * overlay 渲染到浮层根节点，能跨栏位自由拖动，适合吉祥物这类全局浮层。
   */
  chrome?: 'panel' | 'none' | 'overlay'
  render(mount: HTMLElement, context: UiContext): void | UiCleanup
}

export interface UiPluginDefinition {
  id: string
  name?: string
  slots?: UiSlotDeclaration[]
  layouts?: UiLayout[]
  contributions?: UiContribution[]
  settingsPages?: UiSettingsPage[]
}

interface StoredContribution extends UiContribution {
  sequence: number
}

interface StoredLayout extends UiLayoutEntry {
  sequence: number
}

interface StoredSettingsPage extends UiSettingsPageEntry {
  sequence: number
}

function toDisposable(fn: () => void): Disposable {
  let disposed = false
  return {
    dispose() {
      if (disposed) return
      disposed = true
      fn()
    },
  }
}

/**
 * 插槽 / 布局注册表。
 * 面板可以先于布局注册：未声明的插槽会自动按 list 声明，等布局出现再渲染。
 */
export class SlotRegistry {
  readonly #slots = new Map<string, UiSlotDeclaration>()
  readonly #contributions = new Map<string, StoredContribution>()
  readonly #layouts = new Map<string, StoredLayout>()
  readonly #settingsPages = new Map<string, StoredSettingsPage>()
  readonly #listeners = new Set<() => void>()
  #sequence = 0

  declare(slot: UiSlotDeclaration): Disposable {
    if (!slot.name) throw new Error('插槽必须有 name')
    const existing = this.#slots.get(slot.name)
    this.#slots.set(slot.name, {
      kind: 'list',
      ...existing,
      ...slot,
      ...(slot.kind ? { kind: slot.kind } : {}),
    })
    this.#notify()
    return toDisposable(() => {
      const hasContribution = [...this.#contributions.values()].some((item) => item.slot === slot.name)
      if (!hasContribution) this.#slots.delete(slot.name)
    })
  }

  register(contribution: UiContribution): Disposable {
    if (!contribution.id) throw new Error('UI 贡献必须有 id')
    if (this.#contributions.has(contribution.id)) {
      throw new Error(`UI 贡献 id 重复: ${contribution.id}`)
    }
    if (!this.#slots.has(contribution.slot)) {
      this.#slots.set(contribution.slot, { name: contribution.slot, kind: 'list' })
    }
    this.#sequence += 1
    this.#contributions.set(contribution.id, { ...contribution, sequence: this.#sequence })
    this.#notify()
    return toDisposable(() => {
      if (this.#contributions.delete(contribution.id)) this.#notify()
    })
  }

  registerLayout(layout: UiLayout, pluginId = ''): Disposable {
    if (!layout.id) throw new Error('布局贡献必须有 id')
    if (this.#layouts.has(layout.id)) {
      throw new Error(`布局贡献 id 重复: ${layout.id}`)
    }
    this.#sequence += 1
    this.#layouts.set(layout.id, { ...layout, pluginId, sequence: this.#sequence })
    this.#notify()
    return toDisposable(() => {
      if (this.#layouts.delete(layout.id)) this.#notify()
    })
  }

  layouts(): UiLayoutEntry[] {
    return [...this.#layouts.values()]
      .sort((left, right) => (left.order ?? 0) - (right.order ?? 0) || left.sequence - right.sequence)
      .map(({ sequence: _sequence, ...layout }) => layout)
  }

  registerSettingsPage(page: UiSettingsPage, pluginId = ''): Disposable {
    if (!page.id) throw new Error('设置页必须有 id')
    if (this.#settingsPages.has(page.id)) {
      throw new Error(`设置页 id 重复: ${page.id}`)
    }
    this.#sequence += 1
    this.#settingsPages.set(page.id, { ...page, pluginId, sequence: this.#sequence })
    this.#notify()
    return toDisposable(() => {
      if (this.#settingsPages.delete(page.id)) this.#notify()
    })
  }

  settingsPages(): UiSettingsPageEntry[] {
    return [...this.#settingsPages.values()]
      .sort((left, right) => (left.order ?? 0) - (right.order ?? 0) || left.sequence - right.sequence)
      .map(({ sequence: _sequence, ...page }) => page)
  }

  /** 注册整个插件；任一贡献失败会回滚本次已注册的部分。 */
  registerPlugin(plugin: UiPluginDefinition): Disposable {
    if (!plugin.id) throw new Error('UI 插件必须有 id')
    const disposables: Disposable[] = []
    try {
      for (const slot of plugin.slots ?? []) {
        disposables.push(this.declare(slot))
      }
      for (const layout of plugin.layouts ?? []) {
        disposables.push(this.registerLayout(layout, plugin.id))
      }
      for (const contribution of plugin.contributions ?? []) {
        disposables.push(this.register(contribution))
      }
      for (const page of plugin.settingsPages ?? []) {
        disposables.push(this.registerSettingsPage(page, plugin.id))
      }
    } catch (error) {
      for (const disposable of disposables.reverse()) disposable.dispose()
      throw error
    }
    return toDisposable(() => {
      for (const disposable of disposables.reverse()) disposable.dispose()
    })
  }

  /** 所有浮层贡献：渲染器把它们放进浮层根节点，跨栏位自由摆放。 */
  overlays(): UiContribution[] {
    return [...this.#contributions.values()]
      .filter((item) => item.chrome === 'overlay')
      .sort((left, right) => (left.order ?? 0) - (right.order ?? 0) || left.sequence - right.sequence)
      .map(({ sequence: _sequence, ...contribution }) => contribution)
  }

  contributions(slot: string): UiContribution[] {
    const declaration = this.#slots.get(slot)
    const list = [...this.#contributions.values()]
      .filter((item) => item.slot === slot)
      .sort((left, right) => (left.order ?? 0) - (right.order ?? 0) || left.sequence - right.sequence)
      .map(({ sequence: _sequence, ...contribution }) => contribution)

    if (declaration?.kind === 'single') return list.slice(0, 1)
    return list
  }

  slots(): UiSlotDeclaration[] {
    return [...this.#slots.values()]
  }

  subscribe(listener: () => void): Disposable {
    this.#listeners.add(listener)
    return toDisposable(() => this.#listeners.delete(listener))
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener()
      } catch {
        // 单个渲染订阅失败不应阻塞其它订阅。
      }
    }
  }
}

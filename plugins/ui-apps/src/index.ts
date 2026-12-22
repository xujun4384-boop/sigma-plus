import DOMPurify from 'dompurify'
import { Marked } from 'marked'
import type { UiContext, UiModelInfo, UiPluginDefinition } from '@sigma-plus/ui'

const PLUGIN = 'app-runtime'
const POLL_MS = 2000
const CHAT_POLL_MS = 350
const ACTIVE_APP_KEY = 'sigma.ui-apps.active-app'
/** 面板里的“新 App 占位符”id；只在 UI 内存中存在，不对应磁盘上的 App。 */
const DRAFT_APP_ID = '__draft__'

function readRememberedApp(): string | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    const value = window.localStorage.getItem(ACTIVE_APP_KEY)
    return value && value.trim() !== '' ? value : undefined
  } catch {
    return undefined
  }
}

function rememberApp(id: string | undefined): void {
  if (typeof window === 'undefined') return
  try {
    if (id) window.localStorage.setItem(ACTIVE_APP_KEY, id)
    else window.localStorage.removeItem(ACTIVE_APP_KEY)
  } catch {
    // 存储不可用时忽略，不影响本轮选择。
  }
}

/** 应用面板当前选中的 App；CLI Manager 模式入口据此打开 App 专属会话。 */
let activeAppId: string | undefined = readRememberedApp()
/** 主聊天当前模式与打开的会话；CLI Manager 模式下让 builder 会话跟着 App 选择走。 */
let activeChatMode: 'agent' | 'creator' | 'cli-manager' = 'agent'
let activeChatSessionId: string | null = null

/** 从 builder-<appId> 会话 id 里取出 App id；builder-main 返回空。 */
function builderAppId(sessionId: string | null): string {
  if (!sessionId || !sessionId.startsWith('builder-')) return ''
  const appId = sessionId.slice('builder-'.length)
  return appId === 'main' ? '' : appId
}

/** 面板里的新 App 占位符；有自己的 builder 会话，创建后沿用作该 App 的 CLI Manager 会话。 */
interface DraftState {
  id: string
  name: string
  sessionId?: string
}

let activeDraft: DraftState | null = null

function newDraftState(): DraftState {
  return {
    id: `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: '新 App（建设中）',
  }
}

async function openDraftSession(context: UiContext, draft: DraftState): Promise<string | undefined> {
  try {
    const result = await rpc<{ sessionId?: unknown }>(context, 'builder_open', { draftId: draft.id })
    const sessionId = result?.sessionId
    if (typeof sessionId !== 'string' || sessionId === '') throw new Error('没有拿到草稿会话 id')
    draft.sessionId = sessionId
    activeChatSessionId = sessionId
    activeChatMode = 'cli-manager'
    context.events.emit('session/open', { id: sessionId })
    context.events.emit('apps/draft-changed', {})
    return sessionId
  } catch (error) {
    context.log(`草稿会话打开失败: ${descriptionOf(error)}`)
    return undefined
  }
}

async function openAppBuilder(context: UiContext, appId: string): Promise<string | undefined> {
  try {
    const result = await rpc<{ sessionId?: unknown }>(context, 'builder_open', { appId })
    const sessionId = result?.sessionId
    if (typeof sessionId !== 'string' || sessionId === '') throw new Error('没有拿到会话 id')
    activeChatSessionId = sessionId
    activeAppId = appId
    rememberApp(appId)
    context.events.emit('session/open', { id: sessionId })
    return sessionId
  } catch (error) {
    context.log(`CLI Manager 打开失败: ${descriptionOf(error)}`)
    return undefined
  }
}

type AppStatus = 'stopped' | 'starting' | 'running' | 'failed' | 'invalid'
type Tab = 'chat' | 'status' | 'events' | 'logs' | 'commands'

interface AppReport {
  ts: string
  ok: boolean
  text: string
  error?: string
}

interface AppSummary {
  id: string
  name: string
  version: string
  description?: string
  autostart: boolean
  status: AppStatus
  pid?: number
  port?: number
  startedAt?: number
  lastError?: string
  sessionId: string
  uiUrl?: string
  pendingEvents: number
  pendingMessages: number
  /** 该 App 的 CLI Manager 会话；从草稿创建时沿用草稿会话。 */
  builderSessionId?: string
  operatorRunning: boolean
  operatorUpdatedAt?: string
  lastReport?: AppReport
}

interface AppEvent {
  ts: string
  type: string
  payload: unknown
}

interface JsonSchema {
  type?: string
  title?: string
  description?: string
  properties?: Record<string, JsonSchema>
  required?: string[]
  enum?: readonly unknown[]
  default?: unknown
  minimum?: number
  maximum?: number
  const?: unknown
}

interface AppCommandSpec {
  description?: string
  inputSchema?: JsonSchema
  requiresConfirmation?: boolean
}

interface AppManifest {
  commands?: Record<string, AppCommandSpec>
  session?: { systemFile?: string; provider?: string; model?: string; reasoning?: string }
}

interface AppDetail extends AppSummary {
  manifest: AppManifest
  events: AppEvent[]
  logs: string[]
  reports: AppReport[]
  state?: unknown
}

interface ContentBlock {
  type?: string
  text?: string
  id?: string
  name?: string
  arguments?: string
}

interface OperatorMessage {
  role?: string
  content?: string | ContentBlock[]
  isError?: boolean
  source?: { kind?: string }
  toolCallId?: string
  data?: unknown
}

interface OperatorChunk {
  seq: number
  ts: string
  kind: string
  runId: string
  text?: string
  channel?: 'text' | 'reasoning'
  phase?: 'start' | 'result'
  name?: string
  callId?: string
  ok?: boolean
  content?: string
  arguments?: unknown
  trigger?: 'message' | 'event'
  label?: string
  eventType?: string
  message?: string
  stopReason?: string
  error?: string
  confirmationId?: string
  command?: string
  detail?: string
  allowed?: boolean
  reason?: string
}

interface PendingConfirmationView {
  confirmationId: string
  runId: string
  command: string
  detail?: string
  arguments?: unknown
}

interface OperatorOpen {
  appId: string
  sessionId: string
  cwd: string
  seq: number
  running: boolean
  queued: number
  messages: OperatorMessage[]
  confirmations?: PendingConfirmationView[]
}

interface OperatorPoll {
  seq: number
  chunks: OperatorChunk[]
  running: boolean
  queued: number
  sessionId: string
}

interface ChatHandle {
  destroy(): void
}

const marked = new Marked({ gfm: true, breaks: true })

const STYLE = `
.op { display: flex; height: 100%; min-height: 0; font-size: 12px; color: var(--text); }
.op-side {
  flex: none; width: 216px; min-height: 0; display: flex; flex-direction: column;
  border-right: 1px solid var(--border); background: var(--surface-muted);
}
.op-side-head { display: flex; align-items: center; gap: 6px; padding: 10px 10px 8px; flex: none; }
.op-side-title { flex: 1; min-width: 0; font-weight: 600; font-size: 12px; }
.op-icon {
  border: 1px solid var(--border); border-radius: 6px; background: var(--bg); color: var(--text-muted);
  font: inherit; font-size: 11px; padding: 2px 7px; cursor: pointer; white-space: nowrap;
}
.op-icon:hover:not(:disabled) { color: var(--brand-text); border-color: var(--brand); }
.op-icon:disabled { opacity: .5; cursor: default; }
.op-list { flex: 1; min-height: 0; overflow: auto; padding: 0 6px 8px; display: flex; flex-direction: column; gap: 2px; }
.op-item {
  display: flex; align-items: center; gap: 6px; min-width: 0; padding: 6px 7px;
  border: 1px solid transparent; border-radius: 7px; background: none; color: var(--text);
  font: inherit; text-align: left; cursor: pointer;
}
.op-item:hover { background: var(--bg); }
.op-item[data-active="true"] { background: var(--bg); border-color: var(--brand); }
.op-item-draft { border-style: dashed; border-color: var(--border); }
.op-item-draft[data-active="true"] { border-style: solid; border-color: var(--brand); }
.op-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--text-muted); }
.op-dot[data-status="running"] { background: var(--brand); }
.op-dot[data-status="failed"] { background: #e8463a; }
.op-dot[data-status="starting"] { background: #efaa17; }
.op-item-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.op-badge {
  flex: none; padding: 0 6px; border-radius: 999px; font-size: 10px; line-height: 16px;
  background: var(--surface-muted); color: var(--text-muted);
}
.op-badge[data-kind="unread"] { background: var(--brand); color: #fff; }
.op-badge[data-kind="running"] { background: var(--brand-soft); color: var(--brand-text); }
.op-side-foot { flex: none; padding: 8px; border-top: 1px solid var(--border); }
.op-side-status { margin: 0 0 6px; color: var(--text-muted); font-size: 11px; line-height: 1.4; overflow-wrap: anywhere; }
.op-side-foot .op-icon { width: 100%; padding: 4px 8px; }
.op-main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
.op-head { flex: none; padding: 10px 12px 8px; border-bottom: 1px solid var(--border); }
.op-head-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.op-app-name { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.op-status {
  flex: none; padding: 0 7px; border-radius: 999px; font-size: 10px; line-height: 17px;
  background: var(--surface-muted); color: var(--text-muted);
}
.op-status[data-status="running"] { background: var(--brand-soft); color: var(--brand-text); }
.op-status[data-status="failed"] { background: rgba(232,70,58,.12); color: #c43a2f; }
.op-status[data-status="starting"] { background: rgba(239,170,23,.14); color: #9a6b04; }
.op-spacer { flex: 1; min-width: 6px; }
.op-meta { margin-top: 4px; color: var(--text-muted); font-size: 11px; overflow-wrap: anywhere; }
.op-toggle { display: inline-flex; align-items: center; gap: 5px; margin-top: 6px; color: var(--text-muted); font-size: 11px; }
.op-toggle input { margin: 0; }
.op-tabs { flex: none; display: flex; gap: 2px; padding: 6px 8px 0; border-bottom: 1px solid var(--border); overflow-x: auto; }
.op-tab {
  border: none; border-bottom: 2px solid transparent; background: none; color: var(--text-muted);
  font: inherit; font-size: 12px; padding: 5px 9px 6px; cursor: pointer; white-space: nowrap;
}
.op-tab:hover { color: var(--text); }
.op-tab[data-active="true"] { color: var(--text); border-bottom-color: var(--brand); }
.op-tab .op-tab-count {
  margin-left: 4px; padding: 0 5px; border-radius: 999px; font-size: 10px;
  background: var(--surface-muted); color: var(--text-muted);
}
.op-panel { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.op-scroll { flex: 1; min-height: 0; overflow: auto; padding: 12px; }
.op-empty { color: var(--text-muted); padding: 20px 8px; line-height: 1.7; }
.op-pre {
  margin: 0; padding: 9px 11px; border: 1px solid var(--border); border-radius: 8px;
  background: var(--bg); color: var(--text); white-space: pre-wrap; word-break: break-word;
  font-size: 11px; line-height: 1.55; overflow: auto; max-height: 320px;
}
.op-section-title { margin: 14px 0 6px; font-size: 11px; color: var(--text-muted); font-weight: 600; letter-spacing: .02em; }
.op-section-title:first-child { margin-top: 0; }
.op-kv { display: grid; grid-template-columns: 92px minmax(0, 1fr); gap: 3px 8px; font-size: 11px; }
.op-kv dt { color: var(--text-muted); }
.op-kv dd { margin: 0; overflow-wrap: anywhere; }
.op-event { border: 1px solid var(--border); border-radius: 8px; background: var(--bg); margin-bottom: 6px; }
.op-event > summary { display: flex; align-items: center; gap: 6px; padding: 6px 9px; cursor: pointer; }
.op-event-time { flex: none; color: var(--text-muted); font-size: 10px; font-variant-numeric: tabular-nums; }
.op-event-type { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; }
.op-event pre { margin: 0; padding: 8px 10px; border-top: 1px solid var(--border); font-size: 11px; white-space: pre-wrap; word-break: break-word; max-height: 200px; overflow: auto; }
.op-cmd { border: 1px solid var(--border); border-radius: 8px; background: var(--bg); padding: 9px 10px; margin-bottom: 8px; }
.op-cmd-head { display: flex; align-items: baseline; gap: 6px; }
.op-cmd-name { font-weight: 600; font-size: 12px; }
.op-cmd-flag { flex: none; padding: 0 6px; border-radius: 999px; font-size: 10px; line-height: 16px; background: rgba(239,170,23,.16); color: #9a6b04; }
.op-cmd-desc { color: var(--text-muted); font-size: 11px; flex: 1; min-width: 0; overflow-wrap: anywhere; }
.op-field { display: grid; grid-template-columns: minmax(120px, 180px) minmax(0, 1fr); gap: 4px 8px; align-items: center; margin-top: 6px; }
.op-field-label { font-size: 11px; color: var(--text-muted); overflow-wrap: anywhere; }
.op-field-label b { color: #c43a2f; font-weight: 600; }
.op-field-input, .op-field select {
  width: 100%; box-sizing: border-box; border: 1px solid var(--border); border-radius: 6px;
  background: var(--surface); color: var(--text); font: inherit; font-size: 11px; padding: 4px 6px;
}
.op-field textarea { min-height: 54px; resize: vertical; font-family: ui-monospace, monospace; }
.op-field-check { display: flex; align-items: center; gap: 6px; color: var(--text); font-size: 11px; }
.op-field-check input { margin: 0; }
.op-cmd-foot { display: flex; align-items: center; gap: 6px; margin-top: 8px; }
.op-cmd-result { margin: 8px 0 0; }
.op-cmd-error { color: #c43a2f; }
.op-chat { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.op-log { flex: 1; min-height: 0; overflow-x: hidden; overflow-y: auto; overflow-anchor: none; padding: 16px 18px 8px; }
.op-col { max-width: 780px; margin: 0 auto; display: flex; flex-direction: column; }
.op-msg { display: flex; margin: 0 0 12px; }
.op-msg[data-role="user"] { justify-content: flex-end; }
.op-bubble {
  max-width: min(680px, 90%); padding: 8px 11px; border: 1px solid var(--border); border-radius: 10px;
  background: var(--surface); font-size: 12px; line-height: 1.6; word-break: break-word;
}
.op-msg[data-role="user"] .op-bubble { background: var(--brand-soft); border-color: transparent; }
.op-msg[data-role="error"] .op-bubble { border-color: rgba(232,70,58,.4); background: rgba(232,70,58,.08); color: #b0362d; }
.op-md { font-size: 12px; line-height: 1.65; word-break: break-word; }
.op-md > :first-child { margin-top: 0; }
.op-md > :last-child { margin-bottom: 0; }
.op-md p { margin: 0 0 8px; }
.op-md ul, .op-md ol { margin: 0 0 8px; padding-left: 20px; }
.op-md li { margin: 2px 0; }
.op-md h1, .op-md h2, .op-md h3, .op-md h4 { margin: 12px 0 6px; font-size: 13px; }
.op-md code { padding: 1px 4px; border-radius: 4px; background: var(--surface-muted); font-family: ui-monospace, monospace; font-size: 11px; }
.op-md pre { margin: 0 0 8px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 7px; background: var(--bg); overflow: auto; }
.op-md pre code { padding: 0; background: none; }
.op-md blockquote { margin: 0 0 8px; padding-left: 9px; border-left: 2px solid var(--border); color: var(--text-muted); }
.op-md table { border-collapse: collapse; margin: 0 0 8px; font-size: 11px; display: block; overflow: auto; }
.op-md th, .op-md td { border: 1px solid var(--border); padding: 4px 7px; text-align: left; }
.op-md a { color: var(--brand-text); }
.op-stream-text { white-space: pre-wrap; }
.op-cursor {
  display: inline-block; width: 6px; height: 13px; margin-left: 2px; vertical-align: -1px;
  background: var(--brand); animation: op-blink 1s steps(2, start) infinite;
}
@keyframes op-blink { to { visibility: hidden; } }
.op-divider { display: flex; align-items: center; gap: 8px; margin: 2px 0 12px; color: var(--text-muted); font-size: 10px; }
.op-divider::before, .op-divider::after { content: ''; flex: 1; height: 1px; background: var(--border); }
.op-think { margin: 0 0 10px; border: 1px dashed var(--border); border-radius: 8px; background: var(--bg); }
.op-think > summary { padding: 5px 9px; cursor: pointer; color: var(--text-muted); font-size: 11px; }
.op-think-body { padding: 0 10px 8px; color: var(--text-muted); font-size: 11px; line-height: 1.6; white-space: pre-wrap; }
.op-tool { margin: 0 0 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); }
.op-tool > summary { display: flex; align-items: center; gap: 6px; padding: 5px 9px; cursor: pointer; font-size: 11px; }
.op-tool-name { font-weight: 600; }
.op-tool-state { color: var(--text-muted); font-size: 10px; }
.op-tool-state[data-ok="false"] { color: #c43a2f; }
.op-tool pre { margin: 0; padding: 7px 9px; border-top: 1px solid var(--border); font-size: 10px; white-space: pre-wrap; word-break: break-word; max-height: 220px; overflow: auto; }
.op-confirm {
  margin: 0 0 10px; padding: 9px 10px; border: 1px solid #efaa17; border-radius: 9px;
  background: rgba(239,170,23,.08);
}
.op-confirm[data-settled="true"] { border-color: var(--border); background: var(--surface-muted); }
.op-confirm-title { font-size: 12px; font-weight: 600; }
.op-confirm-detail { margin-top: 3px; color: var(--text-muted); font-size: 11px; line-height: 1.5; }
.op-confirm-args {
  margin: 6px 0 0; padding: 6px 8px; border-radius: 6px; background: var(--bg);
  font-size: 10px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; max-height: 140px; overflow: auto;
}
.op-confirm-actions { display: flex; align-items: center; gap: 6px; margin-top: 8px; }
.op-confirm-actions .op-send { padding: 3px 10px; }
.op-confirm-actions .op-stop { padding: 3px 10px; }
.op-confirm-result { color: var(--text-muted); font-size: 11px; }
.op-composer { flex: none; padding: 8px 12px 10px; border-top: 1px solid var(--border); background: var(--bg); }
/* 提问表单的挂载点：由 ui-ask-user 渲染，空时完全不占位。 */
.op-ask { flex: none; padding: 0 12px; }
.op-ask:empty { display: none; }
.op-model-row { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
.op-model-row[hidden] { display: none; }
.op-model-label { color: var(--text-muted); font-size: 11px; white-space: nowrap; }
.op-model-select {
  max-width: 280px; border: 1px solid var(--border); border-radius: 6px;
  background: var(--surface); color: var(--text); font: inherit; font-size: 11px; padding: 3px 6px;
}
.op-model-select:disabled { opacity: .6; }
.op-reasoning-select { max-width: 140px; }
.op-input {
  width: 100%; box-sizing: border-box; min-height: 38px; max-height: 160px; resize: none;
  border: 1px solid var(--border); border-radius: 9px; background: var(--surface); color: var(--text);
  font: inherit; font-size: 12px; line-height: 1.5; padding: 8px 10px;
}
.op-input:focus { outline: none; border-color: var(--brand); }
.op-bar { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
.op-hint { flex: 1; min-width: 0; color: var(--text-muted); font-size: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.op-send, .op-stop {
  border: 1px solid var(--border); border-radius: 7px; background: var(--surface); color: var(--text);
  font: inherit; font-size: 11px; padding: 4px 12px; cursor: pointer; white-space: nowrap;
}
.op-send { background: var(--brand); border-color: var(--brand); color: #fff; }
.op-send:hover:not(:disabled) { filter: brightness(1.05); }
.op-stop:hover { color: #c43a2f; border-color: #c43a2f; }
.op-send:disabled, .op-stop:disabled { opacity: .5; cursor: default; }
.op-jump {
  position: absolute; right: 22px; bottom: 74px; z-index: 2;
  border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text-muted);
  font: inherit; font-size: 11px; padding: 3px 10px; cursor: pointer; box-shadow: 0 2px 8px rgba(0,0,0,.08);
}
.op-chat { position: relative; }
.op-chat-status { color: var(--text-muted); font-size: 10px; white-space: nowrap; }
@media (max-width: 760px) {
  .op { flex-direction: column; }
  .op-side { width: auto; max-height: 148px; border-right: none; border-bottom: 1px solid var(--border); }
  .op-list { flex-direction: row; flex-wrap: wrap; }
}
`

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  return node
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOf(content: string | ContentBlock[] | undefined): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
}

function blocksOf(content: string | ContentBlock[] | undefined): ContentBlock[] {
  return Array.isArray(content) ? content : []
}

/** 宿主注入的上下文（预算提醒、摘要等）不属于对话正文。 */
function isHostMessage(message: OperatorMessage): boolean {
  return message.source?.kind !== undefined
}

function renderMarkdown(container: HTMLElement, source: string): void {
  let html: string
  try {
    html = marked.parse(source) as string
  } catch {
    container.textContent = source
    return
  }
  container.innerHTML = DOMPurify.sanitize(html, { FORBID_ATTR: ['style'] })
}

function clipJson(value: unknown, limit: number): string {
  let text: string
  try {
    text = JSON.stringify(value, null, 2)
  } catch {
    text = String(value)
  }
  if (text === undefined) return String(value)
  return text.length > limit ? `${text.slice(0, limit)}\n…` : text
}

function timeText(ts?: string): string {
  if (!ts) return ''
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return ts
  return date.toLocaleTimeString('zh-CN', { hour12: false })
}

function descriptionOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function rpc<T>(context: UiContext, operation: string, payload?: unknown): Promise<T> {
  const bridge = context.bridge
  if (!bridge) throw new Error('当前环境没有宿主桥')
  return await bridge.invokePlugin(PLUGIN, operation, payload) as T
}

// ── 对话区 ─────────────────────────────────────────────────────────────

function createChatPanel(
  context: UiContext,
  appId: string,
  onStatus: (text: string) => void,
  host: HTMLElement,
): ChatHandle {
  const root = el('div', 'op-chat')
  const log = el('div', 'op-log')
  const column = el('div', 'op-col')
  log.append(column)
  const jump = el('button', 'op-jump')
  jump.type = 'button'
  jump.textContent = '回到底部'
  jump.hidden = true
  const form = el('form', 'op-composer')
  const input = el('textarea', 'op-input')
  input.rows = 1
  input.placeholder = '和 App Operator 对话…需求、参数、下一步都可以直接说'
  const bar = el('div', 'op-bar')
  const hint = el('span', 'op-hint')
  hint.textContent = 'Enter 发送 · Shift+Enter 换行'
  const chatStatus = el('span', 'op-chat-status')
  const stopButton = el('button', 'op-stop')
  stopButton.type = 'button'
  stopButton.textContent = '停止'
  stopButton.hidden = true
  const sendButton = el('button', 'op-send')
  sendButton.type = 'submit'
  sendButton.textContent = '发送'
  bar.append(hint, chatStatus, stopButton, sendButton)
  form.append(input, bar)
  const askHost = el('div', 'op-ask')
  root.append(log, jump, askHost, form)
  host.append(root)

  let disposed = false
  let after = 0
  let timer: number | undefined
  let sending = false
  let running = false
  const runs = new Map<string, LiveRun>()
  const toolCards = new Map<string, HTMLElement>()
  const confirmCards = new Map<string, HTMLElement>()
  const settledConfirmations = new Set<string>()

  interface LiveRun {
    bubble?: HTMLElement
    textEl?: HTMLElement
    cursor?: HTMLElement
    thinking?: HTMLElement
    thinkingBody?: HTMLElement
    raw: string
    errorShown?: boolean
  }

  const runState = (runId: string): LiveRun => {
    let state = runs.get(runId)
    if (!state) {
      state = { raw: '' }
      runs.set(runId, state)
    }
    return state
  }

  const nearBottom = (): boolean => log.scrollHeight - log.scrollTop - log.clientHeight < 90
  const scrollToBottom = (): void => {
    log.scrollTop = log.scrollHeight
    jump.hidden = true
  }

  const appendNode = (node: HTMLElement, stick: boolean): void => {
    column.append(node)
    if (stick) scrollToBottom()
    else jump.hidden = false
  }

  const appendUser = (text: string, stick = true): HTMLElement => {
    const row = el('div', 'op-msg')
    row.dataset.role = 'user'
    const bubble = el('div', 'op-bubble')
    const body = el('div', 'op-md')
    body.textContent = text
    bubble.append(body)
    row.append(bubble)
    appendNode(row, stick)
    return row
  }

  const appendAssistantShell = (): { row: HTMLElement; textEl: HTMLElement; cursor: HTMLElement } => {
    const row = el('div', 'op-msg')
    row.dataset.role = 'assistant'
    const bubble = el('div', 'op-bubble')
    const textEl = el('div', 'op-md op-stream-text')
    const cursor = el('span', 'op-cursor')
    bubble.append(textEl, cursor)
    row.append(bubble)
    return { row, textEl, cursor }
  }

  const appendAssistantMarkdown = (text: string, stick = true): HTMLElement => {
    const row = el('div', 'op-msg')
    row.dataset.role = 'assistant'
    const bubble = el('div', 'op-bubble')
    const body = el('div', 'op-md')
    renderMarkdown(body, text)
    bubble.append(body)
    row.append(bubble)
    appendNode(row, stick)
    return row
  }

  const appendError = (text: string, stick = true): HTMLElement => {
    const row = el('div', 'op-msg')
    row.dataset.role = 'error'
    const bubble = el('div', 'op-bubble')
    bubble.textContent = text
    row.append(bubble)
    appendNode(row, stick)
    return row
  }

  const appendDivider = (label: string, stick: boolean): void => {
    const divider = el('div', 'op-divider')
    divider.textContent = label
    appendNode(divider, stick)
  }

  const markConfirm = (card: HTMLElement, text: string): void => {
    card.dataset.settled = 'true'
    const actions = card.querySelector<HTMLElement>('.op-confirm-actions')
    if (!actions) return
    for (const button of actions.querySelectorAll<HTMLButtonElement>('button')) button.disabled = true
    let result = actions.querySelector<HTMLElement>('.op-confirm-result')
    if (!result) {
      result = el('span', 'op-confirm-result')
      actions.append(result)
    }
    result.textContent = text
  }

  const settleConfirm = async (confirmationId: string, allow: boolean): Promise<void> => {
    if (!confirmationId || settledConfirmations.has(confirmationId)) return
    settledConfirmations.add(confirmationId)
    const card = confirmCards.get(confirmationId)
    if (card) {
      const actions = card.querySelector<HTMLElement>('.op-confirm-actions')
      for (const button of actions?.querySelectorAll<HTMLButtonElement>('button') ?? []) {
        button.disabled = true
      }
      let result = actions?.querySelector<HTMLElement>('.op-confirm-result')
      if (actions && !result) {
        result = el('span', 'op-confirm-result')
        actions.append(result)
      }
      if (result) result.textContent = allow ? '已允许，等待执行…' : '已取消'
    }
    try {
      const response = await rpc<{ ok?: boolean; error?: string }>(context, 'operator_confirm', {
        appId,
        confirmationId,
        allow,
      })
      if (response?.ok === false) throw new Error(response.error ?? '确认已过期')
      if (card) markConfirm(card, allow ? '已允许' : '已取消')
    } catch (error) {
      if (card) markConfirm(card, descriptionOf(error))
    }
  }

  const appendConfirm = (chunk: OperatorChunk, stick: boolean): void => {
    const card = el('div', 'op-confirm')
    const title = el('div', 'op-confirm-title')
    title.textContent = `需要确认 · ${chunk.command ?? '命令'}`
    card.append(title)
    if (chunk.detail) {
      const detail = el('div', 'op-confirm-detail')
      detail.textContent = chunk.detail
      card.append(detail)
    }
    const args = el('pre', 'op-confirm-args')
    args.textContent = clipJson(chunk.arguments ?? {}, 1600)
    card.append(args)
    const actions = el('div', 'op-confirm-actions')
    const allowButton = el('button', 'op-send')
    allowButton.type = 'button'
    allowButton.textContent = '允许执行'
    allowButton.addEventListener('click', () => void settleConfirm(chunk.confirmationId ?? '', true))
    const denyButton = el('button', 'op-stop')
    denyButton.type = 'button'
    denyButton.textContent = '取消'
    denyButton.addEventListener('click', () => void settleConfirm(chunk.confirmationId ?? '', false))
    actions.append(allowButton, denyButton)
    card.append(actions)
    appendNode(card, stick)
    if (chunk.confirmationId) confirmCards.set(chunk.confirmationId, card)
  }

  const readRoute = async (): Promise<
    { provider: string; model: string; reasoning?: string } | undefined
  > => {
    try {
      const selection = await context.bridge?.getLlmSelection?.()
      if (!selection) return undefined
      return {
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoning ? { reasoning: selection.reasoning } : {}),
      }
    } catch {
      return undefined
    }
  }

  const ensureThinking = (state: LiveRun, stick: boolean): { container: HTMLElement; body: HTMLElement } => {
    if (state.thinking?.isConnected && state.thinkingBody) {
      return { container: state.thinking, body: state.thinkingBody }
    }
    const details = el('details', 'op-think')
    const summary = el('summary', '')
    summary.textContent = '思考过程'
    const body = el('div', 'op-think-body')
    details.append(summary, body)
    if (state.bubble?.parentElement) state.bubble.parentElement.insertBefore(details, state.bubble)
    else appendNode(details, stick)
    details.open = false
    state.thinking = details
    state.thinkingBody = body
    return { container: details, body }
  }

  const createToolCard = (name: string, args: unknown, stick: boolean): HTMLElement => {
    const details = el('details', 'op-tool')
    const summary = el('summary', '')
    const label = el('span', 'op-tool-name')
    label.textContent = name
    const state = el('span', 'op-tool-state')
    state.textContent = '运行中'
    summary.append(label, state)
    const body = el('pre', '')
    body.textContent = clipJson(args ?? {}, 2000)
    details.append(summary, body)
    appendNode(details, stick)
    return details
  }

  const updateToolCard = (card: HTMLElement, ok: boolean, content: string): void => {
    const state = card.querySelector<HTMLElement>('.op-tool-state')
    if (state) {
      state.textContent = ok ? '完成' : '失败'
      state.dataset.ok = String(ok)
    }
    const body = card.querySelector<HTMLElement>('pre')
    if (body && content) {
      body.textContent = `${body.textContent ?? ''}\n\n→ ${content.length > 2000 ? `${content.slice(0, 2000)}…` : content}`
    }
  }

  const finalizeBubble = (state: LiveRun): void => {
    if (!state.bubble) return
    if (state.raw && state.textEl) {
      state.textEl.classList.remove('op-stream-text')
      renderMarkdown(state.textEl, state.raw)
    }
    state.cursor?.remove()
    state.bubble = undefined
    state.textEl = undefined
    state.cursor = undefined
    state.raw = ''
  }

  const finishRun = (runId: string, chunk: OperatorChunk, stick: boolean): void => {
    const state = runs.get(runId)
    if (!state) {
      if (chunk.text) appendAssistantMarkdown(chunk.text, stick)
      if (chunk.error) appendError(chunk.error, stick)
      return
    }
    const hadText = state.raw !== ''
    const hadBubble = state.bubble !== undefined
    finalizeBubble(state)
    if ((!hadBubble || !hadText) && chunk.text) appendAssistantMarkdown(chunk.text, stick)
    if (chunk.error && !state.errorShown) {
      state.errorShown = true
      appendError(chunk.error, stick)
    }
  }

  const applyChunk = (chunk: OperatorChunk, stick: boolean): void => {
    switch (chunk.kind) {
      case 'user':
        appendUser(chunk.text ?? '', stick)
        return
      case 'run-start':
        if (chunk.trigger === 'event') {
          appendDivider(`App 事件 · ${chunk.label ?? chunk.eventType ?? 'event'}`, stick)
        }
        return
      case 'delta': {
        const state = runState(chunk.runId)
        if (chunk.channel === 'reasoning') {
          const think = ensureThinking(state, stick)
          think.body.textContent = `${think.body.textContent ?? ''}${chunk.text ?? ''}`
          if (stick) scrollToBottom()
          return
        }
        if (!state.bubble) {
          const shell = appendAssistantShell()
          appendNode(shell.row, stick)
          state.bubble = shell.row
          state.textEl = shell.textEl
          state.cursor = shell.cursor
        }
        state.raw += chunk.text ?? ''
        if (state.textEl) state.textEl.textContent = state.raw
        if (stick) scrollToBottom()
        return
      }
      case 'tool': {
        const state = runState(chunk.runId)
        // 工具调用前后通常是两段独立发言：收尾当前气泡，后续文本另起一条。
        finalizeBubble(state)
        state.thinking = undefined
        state.thinkingBody = undefined
        const name = chunk.name ?? 'tool'
        if (chunk.phase === 'start') {
          const card = createToolCard(name, chunk.arguments, stick)
          if (chunk.callId) toolCards.set(chunk.callId, card)
        } else {
          const card = chunk.callId ? toolCards.get(chunk.callId) : undefined
          if (card) updateToolCard(card, chunk.ok === true, chunk.content ?? '')
          else createToolCard(name, chunk.content ?? '', stick)
        }
        return
      }
      case 'confirm':
        if (chunk.confirmationId && settledConfirmations.has(chunk.confirmationId)) return
        appendConfirm(chunk, stick)
        return
      case 'confirm-settled': {
        if (!chunk.confirmationId) return
        const card = confirmCards.get(chunk.confirmationId)
        if (!card) return
        settledConfirmations.add(chunk.confirmationId)
        markConfirm(card, chunk.allowed ? '已允许' : chunk.reason ?? '已取消')
        return
      }
      case 'error': {
        const state = runState(chunk.runId)
        state.errorShown = true
        appendError(chunk.message ?? '运行失败', stick)
        return
      }
      case 'run-end':
        finishRun(chunk.runId, chunk, stick)
        return
      default:
        return
    }
  }

  const setRunning = (value: boolean, queued: number): void => {
    running = value
    stopButton.hidden = !value
    chatStatus.textContent = value ? '正在生成…' : queued > 0 ? `${queued} 条排队中` : ''
  }

  const visibleNow = (): boolean => !document.hidden && root.isConnected && root.offsetParent !== null

  const schedule = (delay: number): void => {
    if (disposed) return
    timer = window.setTimeout(() => void tick(), delay)
  }

  const tick = async (): Promise<void> => {
    timer = undefined
    if (disposed) return
    if (!visibleNow()) {
      schedule(POLL_MS)
      return
    }
    try {
      const result = await rpc<OperatorPoll>(context, 'operator_poll', { appId, after })
      if (disposed) return
      const stick = nearBottom()
      after = result.seq
      for (const chunk of result.chunks) applyChunk(chunk, stick)
      setRunning(result.running, result.queued)
      schedule(CHAT_POLL_MS)
    } catch {
      schedule(POLL_MS)
    }
  }

  const autoResize = (): void => {
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight, 160)}px`
  }

  const sendMessage = async (): Promise<void> => {
    const text = input.value.trim()
    if (!text || sending) return
    sending = true
    sendButton.disabled = true
    try {
      const route = await readRoute()
      const result = await rpc<{ ok: boolean; seq: number; queued: number }>(context, 'operator_send', {
        appId,
        message: text,
        ...(route ? { route } : {}),
      })
      const stick = nearBottom()
      appendUser(text, stick)
      after = Math.max(after, result.seq)
      input.value = ''
      autoResize()
      input.focus()
      setRunning(running, result.queued)
      onStatus('')
    } catch (error) {
      onStatus(`发送失败：${descriptionOf(error)}`)
    } finally {
      sending = false
      sendButton.disabled = false
    }
  }

  // 回放历史：与主聊天一致，工具调用与结果按 callId 拼回卡片。
  const renderHistory = (messages: OperatorMessage[], stick: boolean): void => {
    for (const message of messages) {
      if (message.role === 'system' || isHostMessage(message)) continue
      if (message.role === 'user') {
        const text = textOf(message.content)
        if (text.trim()) appendUser(text, false)
        continue
      }
      if (message.role === 'assistant') {
        for (const block of blocksOf(message.content)) {
          if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
            appendAssistantMarkdown(block.text, false)
          } else if (block.type === 'toolCall') {
            const card = createToolCard(block.name ?? 'tool', block.arguments ?? {}, false)
            if (block.id) toolCards.set(block.id, card)
          }
        }
        continue
      }
      if (message.role === 'tool' && message.toolCallId) {
        const card = toolCards.get(message.toolCallId)
        if (card) updateToolCard(card, message.isError !== true, textOf(message.content))
      }
    }
    if (stick) scrollToBottom()
  }

  const bootstrap = async (): Promise<void> => {
    const loading = el('div', 'op-empty')
    loading.textContent = '正在打开 App Operator…'
    column.append(loading)
    try {
      const route = await readRoute()
      const open = await rpc<OperatorOpen>(context, 'operator_open', {
        appId,
        ...(route ? { route } : {}),
      })
      if (disposed) return
      loading.remove()
      after = open.seq
      const hasHistory = open.messages.some((message) => message.role === 'user')
      renderHistory(open.messages, true)
      for (const confirmation of open.confirmations ?? []) {
        appendConfirm({
          seq: 0,
          ts: '',
          kind: 'confirm',
          runId: confirmation.runId,
          confirmationId: confirmation.confirmationId,
          command: confirmation.command,
          ...(confirmation.detail ? { detail: confirmation.detail } : {}),
          arguments: confirmation.arguments,
        }, true)
      }
      if (!hasHistory) {
        const empty = el('div', 'op-empty')
        empty.textContent = '这个 App 还没有对话。直接说你想让它做什么，或者贴一段需求/参数，Operator 会调用 App 的命令去执行。'
        column.append(empty)
      }
      setRunning(open.running, open.queued)
      // 登记本面板为该 Operator 会话提问表单的内联挂载点：Operator 里的 ask_user_question
      // 由 ui-ask-user 渲染到这个位置，否则选项表单在 Operator 页没有落点。
      context.events.emit('question/host', { sessionId: open.sessionId, element: askHost })
      tuneComposer()
      void tick()
    } catch (error) {
      if (disposed) return
      loading.textContent = `App Operator 打开失败：${descriptionOf(error)}`
      schedule(POLL_MS)
    }
  }

  const tuneComposer = (): void => {
    input.focus()
    autoResize()
  }

  input.addEventListener('input', autoResize)
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey) return
    if (event.isComposing) return
    event.preventDefault()
    void sendMessage()
  })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void sendMessage()
  })
  stopButton.addEventListener('click', () => {
    void rpc(context, 'operator_cancel', { appId }).catch((error: unknown) => {
      onStatus(`取消失败：${descriptionOf(error)}`)
    })
  })
  jump.addEventListener('click', scrollToBottom)
  log.addEventListener('scroll', () => {
    jump.hidden = nearBottom()
  })

  void bootstrap()

  return {
    destroy() {
      disposed = true
      if (timer !== undefined) window.clearTimeout(timer)
      runs.clear()
      toolCards.clear()
      context.events.emit('question/host', null)
    },
  }
}

// ── 命令表单 ───────────────────────────────────────────────────────────

interface FieldReader {
  read(): { ok: true; value: unknown } | { ok: false; error: string }
}

function buildCommandForm(spec: AppCommandSpec): { root: HTMLElement; read: () => Record<string, unknown> } {
  const root = el('div', '')
  const readers: Array<{ key: string; required: boolean; reader: FieldReader }> = []
  const schema = spec.inputSchema
  const required = new Set(schema?.required ?? [])
  const properties = schema?.properties ?? {}

  for (const [key, prop] of Object.entries(properties)) {
    const isRequired = required.has(key)
    const label = el('label', 'op-field-label')
    label.textContent = prop.title ?? key
    if (isRequired) {
      const star = document.createElement('b')
      star.textContent = ' *'
      label.append(star)
    }
    if (prop.description) label.title = prop.description

    const field = el('div', 'op-field')
    let inputEl: HTMLElement
    let readField: () => { ok: true; value: unknown } | { ok: false; error: string }

    if (prop.enum && prop.enum.length > 0) {
      const select = el('select', 'op-field-input')
      const placeholder = document.createElement('option')
      placeholder.value = ''
      placeholder.textContent = isRequired ? '请选择…' : '（默认）'
      select.append(placeholder)
      for (const option of prop.enum) {
        const item = document.createElement('option')
        item.value = String(option)
        item.textContent = String(option)
        select.append(item)
      }
      if (prop.default !== undefined) select.value = String(prop.default)
      inputEl = select
      readField = () => {
        if (select.value === '') {
          return isRequired ? { ok: false, error: `缺少必填参数 ${key}` } : { ok: true, value: undefined }
        }
        return { ok: true, value: select.value }
      }
    } else if (prop.type === 'boolean') {
      const wrap = el('label', 'op-field-check')
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.checked = prop.const === true || prop.default === true
      if (prop.const !== undefined) checkbox.disabled = true
      const text = document.createElement('span')
      text.textContent = checkbox.checked ? '是' : '否'
      checkbox.addEventListener('change', () => {
        text.textContent = checkbox.checked ? '是' : '否'
      })
      wrap.append(checkbox, text)
      inputEl = wrap
      readField = () => ({ ok: true, value: checkbox.checked })
    } else if (prop.type === 'integer' || prop.type === 'number') {
      const number = el('input', 'op-field-input')
      number.type = 'number'
      number.step = prop.type === 'integer' ? '1' : 'any'
      if (typeof prop.minimum === 'number') number.min = String(prop.minimum)
      if (typeof prop.maximum === 'number') number.max = String(prop.maximum)
      if (prop.default !== undefined) number.value = String(prop.default)
      if (prop.const !== undefined) {
        number.value = String(prop.const)
        number.readOnly = true
      }
      inputEl = number
      readField = () => {
        const raw = number.value.trim()
        if (raw === '') {
          return isRequired ? { ok: false, error: `缺少必填参数 ${key}` } : { ok: true, value: undefined }
        }
        const value = Number(raw)
        if (!Number.isFinite(value)) return { ok: false, error: `参数 ${key} 必须是数字` }
        if (prop.type === 'integer' && !Number.isInteger(value)) {
          return { ok: false, error: `参数 ${key} 必须是整数` }
        }
        if (typeof prop.minimum === 'number' && value < prop.minimum) {
          return { ok: false, error: `参数 ${key} 不能小于 ${prop.minimum}` }
        }
        if (typeof prop.maximum === 'number' && value > prop.maximum) {
          return { ok: false, error: `参数 ${key} 不能大于 ${prop.maximum}` }
        }
        return { ok: true, value }
      }
    } else if (prop.type === 'object' || prop.type === 'array') {
      const area = el('textarea', 'op-field-input')
      area.placeholder = prop.type === 'array' ? '[]' : '{}'
      if (prop.default !== undefined) area.value = JSON.stringify(prop.default, null, 2)
      inputEl = area
      readField = () => {
        const raw = area.value.trim()
        if (raw === '') {
          return isRequired ? { ok: false, error: `缺少必填参数 ${key}` } : { ok: true, value: undefined }
        }
        try {
          return { ok: true, value: JSON.parse(raw) as unknown }
        } catch {
          return { ok: false, error: `参数 ${key} 不是合法 JSON` }
        }
      }
    } else {
      const text = el('input', 'op-field-input')
      text.type = 'text'
      if (prop.const !== undefined) {
        text.value = String(prop.const)
        text.readOnly = true
      } else if (prop.default !== undefined) {
        text.value = String(prop.default)
      }
      inputEl = text
      readField = () => {
        const value = text.value.trim()
        if (value === '') {
          return isRequired ? { ok: false, error: `缺少必填参数 ${key}` } : { ok: true, value: undefined }
        }
        return { ok: true, value }
      }
    }

    field.append(label, inputEl)
    root.append(field)
    readers.push({
      key,
      required: isRequired,
      reader: { read: readField },
    })
  }

  return {
    root,
    read: () => {
      const args: Record<string, unknown> = {}
      for (const item of readers) {
        const result = item.reader.read()
        if (!result.ok) throw new Error(result.error)
        if (result.value !== undefined) args[item.key] = result.value
      }
      return args
    },
  }
}

// ── 工作台 ─────────────────────────────────────────────────────────────

function renderAppsPanel(mount: HTMLElement, context: UiContext): () => void {
  const removeStyle = context.addStyle(STYLE)
  const root = el('div', 'op')

  const side = el('aside', 'op-side')
  const sideHead = el('div', 'op-side-head')
  const sideTitle = el('span', 'op-side-title')
  sideTitle.textContent = '应用'
  const refreshButton = el('button', 'op-icon')
  refreshButton.type = 'button'
  refreshButton.textContent = '刷新'
  sideHead.append(sideTitle, refreshButton)
  const list = el('div', 'op-list')
  const sideFoot = el('div', 'op-side-foot')
  const sideStatus = el('p', 'op-side-status')
  sideStatus.textContent = '正在读取…'
  const builderButton = el('button', 'op-icon')
  builderButton.type = 'button'
  builderButton.textContent = '新建 App'
  builderButton.title = '在 CLI Manager 里描述新 App；创建后自动替换占位符'
  sideFoot.append(sideStatus, builderButton)
  side.append(sideHead, list, sideFoot)

  const main = el('section', 'op-main')
  const head = el('header', 'op-head')
  const headRow = el('div', 'op-head-row')
  const appName = el('span', 'op-app-name')
  const statusPill = el('span', 'op-status')
  const spacer = el('span', 'op-spacer')
  const startButton = el('button', 'op-icon')
  startButton.type = 'button'
  startButton.textContent = '启动'
  const stopAppButton = el('button', 'op-icon')
  stopAppButton.type = 'button'
  stopAppButton.textContent = '停止'
  const reloadButton = el('button', 'op-icon')
  reloadButton.type = 'button'
  reloadButton.textContent = '重载'
  const appBuilderButton = el('button', 'op-icon')
  appBuilderButton.type = 'button'
  appBuilderButton.textContent = 'CLI Manager'
  appBuilderButton.title = '打开这个 App 的专属 CLI Manager 会话'
  headRow.append(appName, statusPill, spacer, startButton, stopAppButton, reloadButton, appBuilderButton)
  const meta = el('div', 'op-meta')
  const modelRow = el('div', 'op-model-row')
  modelRow.hidden = true
  const modelLabel = el('span', 'op-model-label')
  modelLabel.textContent = 'Operator 模型'
  const modelSelect = el('select', 'op-model-select')
  modelSelect.title = 'App Operator 使用的模型；可单独指定，也可跟随全局模型'
  const reasoningSelect = el('select', 'op-model-select op-reasoning-select')
  reasoningSelect.title = 'Operator 思考档位'
  modelRow.append(modelLabel, modelSelect, reasoningSelect)
  const toggle = el('label', 'op-toggle')
  const autostart = document.createElement('input')
  autostart.type = 'checkbox'
  const autostartText = el('span', '')
  autostartText.textContent = '随 Plus 启动'
  toggle.append(autostart, autostartText)
  head.append(headRow, meta, modelRow, toggle)

  const tabs = el('nav', 'op-tabs')
  const tabDefs: Array<{ id: Tab; label: string }> = [
    { id: 'chat', label: '对话' },
    { id: 'status', label: '状态' },
    { id: 'events', label: '事件' },
    { id: 'logs', label: '日志' },
    { id: 'commands', label: '命令' },
  ]
  const tabButtons = new Map<Tab, HTMLButtonElement>()
  for (const def of tabDefs) {
    const button = el('button', 'op-tab')
    button.type = 'button'
    button.dataset.tab = def.id
    button.textContent = def.label
    if (def.id === 'chat') {
      const badge = el('span', 'op-tab-count')
      badge.dataset.role = 'chat-count'
      badge.hidden = true
      button.append(badge)
    }
    button.addEventListener('click', () => {
      if (tab === def.id) return
      tab = def.id
      syncTabs()
      renderPanel()
    })
    tabButtons.set(def.id, button)
    tabs.append(button)
  }

  const panel = el('div', 'op-panel')
  main.append(head, tabs, panel)
  root.append(side, main)
  mount.append(root)

  let apps: AppSummary[] = []
  let selected: string | null = null
  let detail: AppDetail | null = null
  let tab: Tab = 'chat'
  let chat: ChatHandle | null = null
  let renderedApp: string | null = null
  let disposed = false
  let timer: number | undefined
  let revision = ''
  let commandsRevision = ''
  let fallbackModel = ''
  let models: UiModelInfo[] = []
  let modelsReady = false
  let modelsLoading = false
  let modelSaving = false
  let modelOptionKey = ''
  const modelByValue = new Map<string, UiModelInfo>()
  let bootstrapped = false
  const unread = new Map<string, number>()
  const seenReports = new Map<string, string>()
  let seeded = false

  const visible = (): boolean => !document.hidden && root.isConnected && root.offsetParent !== null

  const syncTabs = (): void => {
    for (const [id, button] of tabButtons) {
      button.dataset.active = String(id === tab)
    }
  }

  const keyOfModel = (provider: string, model: string): string => `${provider}\u0000${model}`

  const ensureModels = (): void => {
    if (modelsReady || modelsLoading) return
    const list = context.bridge?.listModels
    if (!list) {
      modelsReady = true
      return
    }
    modelsLoading = true
    void list().then((items) => {
      models = Array.isArray(items) ? items : []
    }).catch(() => {
      models = []
    }).finally(() => {
      modelsLoading = false
      modelsReady = true
      if (!disposed) syncHeader()
    })
  }

  const fillReasoningOptions = (efforts: readonly string[], value: string): void => {
    reasoningSelect.replaceChildren()
    const defaultOption = document.createElement('option')
    defaultOption.value = ''
    defaultOption.textContent = '默认思考档位'
    reasoningSelect.append(defaultOption)
    for (const effort of efforts) {
      const option = document.createElement('option')
      option.value = effort
      option.textContent = effort
      reasoningSelect.append(option)
    }
    if (value && !efforts.includes(value)) {
      const option = document.createElement('option')
      option.value = value
      option.textContent = `当前：${value}`
      reasoningSelect.append(option)
    }
    reasoningSelect.value = value
  }

  const syncModelControls = (current: AppDetail): void => {
    ensureModels()
    if (!modelsReady || models.length === 0) {
      modelRow.hidden = true
      return
    }
    const session = current.manifest?.session
    const currentProvider = typeof session?.provider === 'string' ? session.provider : ''
    const currentModel = typeof session?.model === 'string' ? session.model : ''
    const currentReasoning = typeof session?.reasoning === 'string' ? session.reasoning : ''
    const currentKey = currentProvider && currentModel ? keyOfModel(currentProvider, currentModel) : ''
    const signature = [
      current.id, currentProvider, currentModel, currentReasoning, fallbackModel, String(models.length),
    ].join('\u0001')
    if (signature !== modelOptionKey) {
      modelOptionKey = signature
      modelByValue.clear()
      modelSelect.replaceChildren()
      const follow = document.createElement('option')
      follow.value = ''
      follow.textContent = fallbackModel ? `跟随全局模型（${fallbackModel}）` : '跟随全局模型'
      modelSelect.append(follow)
      const groups = new Map<string, { label: string; items: UiModelInfo[] }>()
      for (const model of models) {
        const group = groups.get(model.provider) ?? { label: model.providerName ?? model.provider, items: [] }
        group.items.push(model)
        groups.set(model.provider, group)
      }
      // option 的值用序号，避免控制字符在 DOM 中被改写导致选回错模型。
      let index = 0
      let currentValue = ''
      for (const group of groups.values()) {
        const optgroup = document.createElement('optgroup')
        optgroup.label = group.label
        for (const model of group.items) {
          const value = `m${index++}`
          modelByValue.set(value, model)
          if (keyOfModel(model.provider, model.id) === currentKey) currentValue = value
          const option = document.createElement('option')
          option.value = value
          option.textContent = model.name && model.name !== model.id ? `${model.name}（${model.id}）` : model.id
          optgroup.append(option)
        }
        modelSelect.append(optgroup)
      }
      if (currentKey && !currentValue) {
        currentValue = 'cur'
        const optgroup = document.createElement('optgroup')
        optgroup.label = '当前配置（不在可用模型列表）'
        const option = document.createElement('option')
        option.value = 'cur'
        option.textContent = `${currentProvider}/${currentModel}${currentReasoning ? `（${currentReasoning}）` : ''}`
        optgroup.append(option)
        modelSelect.append(optgroup)
      }
      modelSelect.value = currentValue
      fillReasoningOptions(modelByValue.get(currentValue)?.reasoningEfforts ?? [], currentReasoning)
    }
    modelRow.hidden = false
    modelSelect.disabled = modelSaving
    reasoningSelect.disabled = modelSaving || modelSelect.value === ''
  }

  const syncHeader = (): void => {
    if (selected === DRAFT_APP_ID && activeDraft) {
      appName.textContent = activeDraft.name
      statusPill.textContent = '草稿'
      statusPill.dataset.status = 'starting'
      meta.textContent = '尚未创建 · 在 CLI Manager 里描述需求，创建后自动替换'
      toggle.hidden = true
      modelRow.hidden = true
      startButton.disabled = true
      stopAppButton.disabled = true
      reloadButton.disabled = true
      appBuilderButton.disabled = false
      return
    }
    const current = detail
    if (!current) {
      appName.textContent = '应用'
      statusPill.textContent = ''
      statusPill.dataset.status = ''
      meta.textContent = ''
      toggle.hidden = true
      modelRow.hidden = true
      startButton.disabled = true
      stopAppButton.disabled = true
      reloadButton.disabled = true
      appBuilderButton.disabled = true
      return
    }
    toggle.hidden = false
    appName.textContent = current.name
    statusPill.textContent = current.operatorRunning ? '生成中' : current.status
    statusPill.dataset.status = current.status
    const model = current.manifest?.session?.model ?? fallbackModel
    meta.textContent = [
      `${current.id} · v${current.version}`,
      model ? `模型 ${model}` : '',
      current.pid ? `pid ${current.pid}` : '',
      current.port ? `端口 ${current.port}` : '',
      current.pendingEvents + current.pendingMessages > 0
        ? `待处理 ${current.pendingEvents + current.pendingMessages}`
        : '',
      current.lastError ? `错误：${current.lastError}` : '',
    ].filter(Boolean).join(' · ')
    autostart.checked = current.autostart === true
    startButton.disabled = current.status === 'running' || current.status === 'starting'
    stopAppButton.disabled = current.status !== 'running' && current.status !== 'starting'
    reloadButton.disabled = false
    appBuilderButton.disabled = false
    syncModelControls(current)
  }

  const renderList = (): void => {
    list.replaceChildren()
    if (activeDraft) {
      // 新项目先占位：App 还没落盘，但用户已经可以在面板上看到并点开。
      const item = el('button', 'op-item op-item-draft')
      item.type = 'button'
      item.dataset.active = String(selected === DRAFT_APP_ID)
      item.title = '在 CLI Manager 里描述这个 App；创建完成后会自动替换'
      const dot = el('span', 'op-dot')
      dot.dataset.status = 'starting'
      const name = el('span', 'op-item-name')
      name.textContent = activeDraft.name
      const badge = el('span', 'op-badge')
      badge.textContent = '草稿'
      item.append(dot, name, badge)
      item.addEventListener('click', () => chooseDraft())
      list.append(item)
    }
    if (apps.length === 0) {
      if (!activeDraft) {
        const empty = el('div', 'op-empty')
        empty.textContent = '还没有 App。点下方「新建 App」，在 CLI Manager 里描述需求。'
        list.append(empty)
      }
      return
    }
    for (const app of apps) {
      const item = el('button', 'op-item')
      item.type = 'button'
      item.dataset.active = String(app.id === selected)
      item.title = app.description ?? app.id
      const dot = el('span', 'op-dot')
      dot.dataset.status = app.status
      const name = el('span', 'op-item-name')
      name.textContent = app.name
      item.append(dot, name)
      const pending = unread.get(app.id) ?? 0
      if (pending > 0) {
        const badge = el('span', 'op-badge')
        badge.dataset.kind = 'unread'
        badge.textContent = String(pending)
        item.append(badge)
      } else if (app.operatorRunning) {
        const badge = el('span', 'op-badge')
        badge.dataset.kind = 'running'
        badge.textContent = '生成中'
        item.append(badge)
      } else if (app.pendingEvents + app.pendingMessages > 0) {
        const badge = el('span', 'op-badge')
        badge.textContent = String(app.pendingEvents + app.pendingMessages)
        item.append(badge)
      }
      item.addEventListener('click', () => {
        // CLI Manager 模式下，主聊天的 builder 会话跟着 App 选择走；
        // 普通聊天模式不打扰当前会话。
        const builderSession = app.builderSessionId ?? `builder-${app.id}`
        chooseApp(
          app.id,
          activeChatMode === 'cli-manager' && activeChatSessionId !== builderSession,
        )
      })
      list.append(item)
    }
  }

  const destroyChat = (): void => {
    chat?.destroy()
    chat = null
  }

  const renderPanel = (): void => {
    destroyChat()
    panel.replaceChildren()
    renderedApp = detail?.id ?? null
    if (selected === DRAFT_APP_ID && activeDraft) {
      renderDraftPanel(panel)
      return
    }
    if (!detail) {
      const empty = el('div', 'op-empty')
      empty.textContent = apps.length === 0 ? '还没有 App。' : '选择一个 App 查看详情'
      panel.append(empty)
      return
    }
    if (tab === 'chat') {
      chat = createChatPanel(context, detail.id, (text) => {
        sideStatus.textContent = text
      }, panel)
      return
    }
    if (tab === 'status') {
      renderStatus(panel, detail)
      return
    }
    if (tab === 'events') {
      renderEvents(panel, detail)
      return
    }
    if (tab === 'logs') {
      renderLogs(panel, detail)
      return
    }
    renderCommands(panel, detail, context)
  }

  const chooseApp = (id: string, followChat = false): void => {
    if (selected !== id) {
      selected = id
      activeAppId = id
      rememberApp(id)
      detail = null
      unread.delete(id)
      revision = ''
      commandsRevision = ''
      void refreshFallbackModel()
      renderList()
      syncHeader()
      renderPanel()
      void refreshAll(true)
    }
    if (followChat) void openBuilder(id)
  }

  const invoke = async (operation: string): Promise<void> => {
    if (!detail) return
    try {
      await rpc(context, operation, { appId: detail.id })
      await refreshAll(true)
    } catch (error) {
      sideStatus.textContent = `操作失败：${descriptionOf(error)}`
    }
  }

  const openBuilder = async (appId: string): Promise<void> => {
    const sessionId = await openAppBuilder(context, appId)
    sideStatus.textContent = sessionId ? '已打开该 App 的 CLI Manager' : 'CLI Manager 打开失败'
  }

  /** 选中“新 App 占位符”，并把主聊天切到它自己的草稿会话。 */
  const chooseDraft = (): void => {
    if (!activeDraft) return
    selected = DRAFT_APP_ID
    activeAppId = undefined
    detail = null
    revision = ''
    commandsRevision = ''
    renderList()
    syncHeader()
    renderPanel()
    if (!activeDraft.sessionId) {
      void openDraftSession(context, activeDraft).then(() => {
        if (disposed) return
        renderList()
        syncHeader()
        renderPanel()
      })
      return
    }
    if (activeChatMode === 'cli-manager' && activeChatSessionId !== activeDraft.sessionId) {
      context.events.emit('session/open', { id: activeDraft.sessionId })
    }
  }

  /** 点「新建 App」：先把占位符放进列表，再打开它自己的草稿会话。 */
  const startDraft = (): void => {
    if (!activeDraft) activeDraft = newDraftState()
    selected = DRAFT_APP_ID
    activeAppId = undefined
    detail = null
    revision = ''
    commandsRevision = ''
    renderList()
    syncHeader()
    renderPanel()
    if (activeDraft.sessionId) {
      if (activeChatSessionId !== activeDraft.sessionId) {
        context.events.emit('session/open', { id: activeDraft.sessionId })
      }
      return
    }
    void openDraftSession(context, activeDraft).then(() => {
      if (disposed) return
      renderList()
      syncHeader()
      renderPanel()
    })
  }

  const cancelDraft = (): void => {
    activeDraft = null
    context.events.emit('apps/draft-changed', {})
    selected = apps[0]?.id ?? null
    activeAppId = selected ?? undefined
    rememberApp(activeAppId)
    detail = null
    revision = ''
    commandsRevision = ''
    renderList()
    syncHeader()
    renderPanel()
    void refreshAll(true)
  }

  const openDraft = (): void => {
    if (!activeDraft) return
    if (activeDraft.sessionId) {
      context.events.emit('session/open', { id: activeDraft.sessionId })
      return
    }
    void openDraftSession(context, activeDraft).then(() => {
      if (disposed) return
      renderList()
      syncHeader()
      renderPanel()
    })
  }

  /** 占位符详情：还没有真实 App，只能去配置它的 CLI Manager 会话。 */
  const renderDraftPanel = (target: HTMLElement): void => {
    const scroll = el('div', 'op-scroll')
    const title = el('div', 'op-section-title')
    title.textContent = '新 App 尚未创建'
    const hint = el('div', 'op-empty')
    hint.textContent = '这个占位符有自己的 CLI Manager 会话；创建出 App 后会自动替换为真实 App，并继续沿用这段对话。'
    const actions = el('div', 'op-cmd-foot')
    const open = el('button', 'op-send')
    open.type = 'button'
    open.textContent = '打开 CLI Manager'
    open.addEventListener('click', openDraft)
    const cancel = el('button', 'op-stop')
    cancel.type = 'button'
    cancel.textContent = '取消占位'
    cancel.addEventListener('click', cancelDraft)
    actions.append(open, cancel)
    scroll.append(title, hint, actions)
    target.append(scroll)
  }

  // 主聊天切到某个 builder / 草稿会话时，应用面板同步选中对应项。
  const offOpened = context.events.on<{ id?: string }>('session/opened', (payload) => {
    const id = typeof payload?.id === 'string' ? payload.id : ''
    if (!id) return
    const mapped = apps.find((app) => app.builderSessionId === id || `builder-${app.id}` === id)
    if (mapped) {
      chooseApp(mapped.id, false)
      return
    }
    if (activeDraft?.sessionId === id) {
      selected = DRAFT_APP_ID
      activeAppId = undefined
      detail = null
      revision = ''
      commandsRevision = ''
      renderList()
      syncHeader()
      renderPanel()
    }
  })

  const offDraft = context.events.on('apps/draft-changed', () => {
    if (disposed) return
    renderList()
    syncHeader()
    renderPanel()
  })

  const refreshFallbackModel = async (): Promise<void> => {
    try {
      const selection = await context.bridge?.getLlmSelection?.()
      fallbackModel = selection?.model ?? ''
    } catch {
      fallbackModel = ''
    }
    if (!disposed) syncHeader()
  }

  const updateUnread = (): void => {
    if (!seeded) {
      for (const app of apps) seenReports.set(app.id, app.lastReport?.ts ?? '')
      seeded = true
      return
    }
    for (const app of apps) {
      const stamp = app.lastReport?.ts ?? ''
      const previous = seenReports.get(app.id) ?? ''
      if (stamp && stamp !== previous) {
        seenReports.set(app.id, stamp)
        if (app.id !== selected || document.hidden || root.offsetParent === null) {
          unread.set(app.id, (unread.get(app.id) ?? 0) + 1)
        }
      } else if (!stamp) {
        seenReports.set(app.id, '')
      }
    }
    if (selected) unread.delete(selected)
  }

  const refreshAll = async (force = false): Promise<void> => {
    if (disposed) return
    if (!force && !visible()) return
    if (!bootstrapped) {
      bootstrapped = true
      // 面板可能晚于主聊天恢复：主动读一次最后会话，决定默认选中哪个 App / 草稿。
      try {
        const last = await context.bridge?.getLastSessionId?.()
        if (typeof last === 'string' && last !== '') {
          activeChatSessionId = last
          if (last.startsWith('builder-')) activeChatMode = 'cli-manager'
          if (last.startsWith('builder-draft-')) {
            activeDraft = {
              id: last.slice('builder-draft-'.length),
              name: '新 App（建设中）',
              sessionId: last,
            }
          } else {
            const appId = builderAppId(last)
            if (appId) {
              activeAppId = appId
              rememberApp(appId)
            }
          }
        }
      } catch {
        // 读不到就按记忆/第一个 App 兜底。
      }
    }
    try {
      const result = await rpc<AppSummary[]>(context, 'list')
      apps = Array.isArray(result) ? result : []
    } catch (error) {
      apps = []
      sideStatus.textContent = `读取失败：${descriptionOf(error)}`
    }
    if (disposed) return
    updateUnread()
    if (activeDraft) {
      // 草稿会话创建出 App 后，AppSummary.builderSessionId 会指向这段会话。
      const promoted = activeDraft.sessionId
        ? apps.find((app) => app.builderSessionId === activeDraft?.sessionId)
        : undefined
      if (promoted) {
        activeDraft = null
        context.events.emit('apps/draft-changed', {})
        if (selected === DRAFT_APP_ID) {
          selected = promoted.id
          activeAppId = promoted.id
          rememberApp(promoted.id)
          detail = null
          revision = ''
          commandsRevision = ''
        }
      }
    }
    if (activeDraft && (selected === null || selected === DRAFT_APP_ID)) {
      // 保持草稿选中，不要被真实 App 列表回退到别的 App。
      selected = DRAFT_APP_ID
    } else if (selected === null || !apps.some((app) => app.id === selected)) {
      const fromSession = activeChatSessionId
      const fromApp = fromSession
        ? apps.find((app) => app.builderSessionId === fromSession || `builder-${app.id}` === fromSession)?.id
        : undefined
      const preferred = fromApp
        ?? (activeAppId && apps.some((app) => app.id === activeAppId) ? activeAppId : '')
      selected = preferred || apps[0]?.id || null
      activeAppId = selected ?? undefined
      rememberApp(activeAppId)
      detail = null
      revision = ''
      commandsRevision = ''
    }
    sideStatus.textContent = activeDraft
      ? `${apps.length} 个 App · 1 个草稿`
      : apps.length === 0 ? '还没有 App' : `${apps.length} 个 App`
    renderList()

    if (selected === null || (activeDraft && selected === DRAFT_APP_ID)) {
      detail = null
      syncHeader()
      renderPanel()
      return
    }

    try {
      const result = await rpc<AppDetail>(context, 'get', { appId: selected })
      detail = isRecord(result) ? result : null
    } catch {
      detail = null
    }
    if (disposed) return
    syncHeader()
    const nextRevision = detail
      ? JSON.stringify({
          status: detail.status,
          pid: detail.pid,
          port: detail.port,
          lastError: detail.lastError,
          pendingEvents: detail.pendingEvents,
          pendingMessages: detail.pendingMessages,
          operatorRunning: detail.operatorRunning,
          lastReport: detail.lastReport,
          autostart: detail.autostart,
          events: detail.events,
          logs: detail.logs,
          state: detail.state,
        })
      : ''
    if (tab === 'chat') {
      // 对话区自己轮询，不跟着列表刷新重建，避免输入框失焦。
      if (renderedApp !== (detail?.id ?? null)) renderPanel()
      return
    }
    if (tab === 'commands') {
      const manifestRevision = detail ? JSON.stringify(detail.manifest?.commands ?? {}) : ''
      const key = `${selected}:${manifestRevision}:${detail?.status}`
      if (key === commandsRevision) return
      commandsRevision = key
      renderPanel()
      return
    }
    if (nextRevision === revision) return
    revision = nextRevision
    renderPanel()
  }

  refreshButton.addEventListener('click', () => void refreshAll(true))
  builderButton.addEventListener('click', startDraft)
  appBuilderButton.addEventListener('click', () => {
    if (selected === DRAFT_APP_ID) {
      openDraft()
      return
    }
    if (detail) void openBuilder(detail.id)
  })
  startButton.addEventListener('click', () => void invoke('start'))
  stopAppButton.addEventListener('click', () => void invoke('stop'))
  reloadButton.addEventListener('click', () => void invoke('reload'))
  autostart.addEventListener('change', () => {
    if (!detail) return
    void rpc(context, 'set_autostart', { appId: detail.id, autostart: autostart.checked })
      .then(() => refreshAll(true))
      .catch((error: unknown) => {
        sideStatus.textContent = `设置失败：${descriptionOf(error)}`
      })
  })
  const saveOperatorModel = (provider: string, model: string, reasoning: string): void => {
    if (!detail || modelSaving) return
    const appId = detail.id
    modelSaving = true
    modelSelect.disabled = true
    reasoningSelect.disabled = true
    void rpc(context, 'set_operator_model', { appId, provider, model, reasoning })
      .then(() => {
        sideStatus.textContent = provider && model ? 'Operator 模型已更新' : 'Operator 已改为跟随全局模型'
        return refreshAll(true)
      })
      .catch((error: unknown) => {
        sideStatus.textContent = `保存失败：${descriptionOf(error)}`
      })
      .finally(() => {
        modelSaving = false
        if (disposed) return
        modelOptionKey = ''
        syncHeader()
      })
  }
  modelSelect.addEventListener('change', () => {
    if (!detail) return
    const value = modelSelect.value
    if (value === '') {
      fillReasoningOptions([], '')
      saveOperatorModel('', '', '')
      return
    }
    const picked = modelByValue.get(value)
    if (!picked) return
    const efforts = picked.reasoningEfforts ?? []
    const previous = reasoningSelect.value
    const reasoning = previous && efforts.includes(previous)
      ? previous
      : picked.defaultReasoning && efforts.includes(picked.defaultReasoning)
        ? picked.defaultReasoning
        : ''
    fillReasoningOptions(efforts, reasoning)
    reasoningSelect.disabled = modelSaving
    saveOperatorModel(picked.provider, picked.id, reasoning)
  })
  reasoningSelect.addEventListener('change', () => {
    if (!detail) return
    const picked = modelByValue.get(modelSelect.value)
    if (!picked) return
    saveOperatorModel(picked.provider, picked.id, reasoningSelect.value)
  })

  syncTabs()
  syncHeader()
  renderPanel()
  void refreshFallbackModel()
  void refreshAll(true)
  timer = window.setInterval(() => {
    if (!disposed) void refreshAll()
  }, POLL_MS)

  return () => {
    disposed = true
    if (timer !== undefined) window.clearInterval(timer)
    offOpened()
    offDraft()
    destroyChat()
    removeStyle()
    mount.replaceChildren()
  }
}

function renderStatus(panel: HTMLElement, detail: AppDetail): void {
  const scroll = el('div', 'op-scroll')
  const facts = el('dl', 'op-kv')
  const rows: Array<[string, string]> = [
    ['状态', detail.status],
    ['进程', detail.pid ? String(detail.pid) : '—'],
    ['端口', detail.port ? String(detail.port) : '—'],
    ['启动时间', detail.startedAt ? new Date(detail.startedAt).toLocaleString('zh-CN') : '—'],
    ['待处理', `事件 ${detail.pendingEvents} · 消息 ${detail.pendingMessages}`],
    ['会话', detail.sessionId],
    ['随 Plus 启动', detail.autostart ? '是' : '否'],
  ]
  if (detail.lastError) rows.push(['最近错误', detail.lastError])
  for (const [key, value] of rows) {
    const dt = document.createElement('dt')
    dt.textContent = key
    const dd = document.createElement('dd')
    dd.textContent = value
    facts.append(dt, dd)
  }
  scroll.append(facts)

  const stateTitle = el('div', 'op-section-title')
  stateTitle.textContent = '状态快照'
  const state = el('pre', 'op-pre')
  state.textContent = detail.state === undefined ? '（暂无状态快照）' : clipJson(detail.state, 8000)
  scroll.append(stateTitle, state)

  const reportTitle = el('div', 'op-section-title')
  reportTitle.textContent = '最近报告'
  const report = el('pre', 'op-pre')
  const latest = detail.lastReport
  report.textContent = latest ? latest.text || latest.error || '（没有文本输出）' : '（还没有报告）'
  scroll.append(reportTitle, report)

  panel.append(scroll)
}

function renderEvents(panel: HTMLElement, detail: AppDetail): void {
  const scroll = el('div', 'op-scroll')
  const events = Array.isArray(detail.events) ? [...detail.events].reverse() : []
  if (events.length === 0) {
    const empty = el('div', 'op-empty')
    empty.textContent = '还没有事件。App 唤醒时会记录在这里。'
    scroll.append(empty)
    panel.append(scroll)
    return
  }
  for (const event of events) {
    const item = el('details', 'op-event')
    const summary = document.createElement('summary')
    const time = el('span', 'op-event-time')
    time.textContent = timeText(event.ts)
    const type = el('span', 'op-event-type')
    type.textContent = event.type
    summary.append(time, type)
    const body = el('pre', '')
    body.textContent = clipJson(event.payload, 4000)
    item.append(summary, body)
    scroll.append(item)
  }
  panel.append(scroll)
}

function renderLogs(panel: HTMLElement, detail: AppDetail): void {
  const scroll = el('div', 'op-scroll')
  const pre = el('pre', 'op-pre')
  const lines = Array.isArray(detail.logs) ? detail.logs : []
  if (lines.length === 0) {
    pre.textContent = '（暂无日志）'
  } else {
    pre.textContent = lines.map((line) => {
      try {
        const record = JSON.parse(line) as { ts?: unknown; level?: unknown; message?: unknown }
        const stamp = typeof record.ts === 'string' ? timeText(record.ts) : ''
        const level = typeof record.level === 'string' ? record.level : 'log'
        const message = typeof record.message === 'string' ? record.message : line
        return `${stamp} [${level}] ${message}`
      } catch {
        return line
      }
    }).join('\n')
  }
  pre.style.maxHeight = 'none'
  scroll.append(pre)
  panel.append(scroll)
  requestAnimationFrame(() => {
    scroll.scrollTop = scroll.scrollHeight
  })
}

function renderCommands(panel: HTMLElement, detail: AppDetail, context: UiContext): void {
  const scroll = el('div', 'op-scroll')
  const commands = Object.entries(detail.manifest?.commands ?? {})
  if (commands.length === 0) {
    const empty = el('div', 'op-empty')
    empty.textContent = '这个 App 还没有声明命令。让 CLI Manager 在 app.json 的 commands 里补上。'
    scroll.append(empty)
    panel.append(scroll)
    return
  }
  if (detail.status !== 'running') {
    const hint = el('div', 'op-empty')
    hint.textContent = 'App 当前未运行，命令需要先启动进程。'
    scroll.append(hint)
  }
  for (const [name, spec] of commands) {
    const card = el('div', 'op-cmd')
    const head = el('div', 'op-cmd-head')
    const title = el('span', 'op-cmd-name')
    title.textContent = name
    const desc = el('span', 'op-cmd-desc')
    desc.textContent = spec.description ?? ''
    head.append(title)
    if (spec.requiresConfirmation === true) {
      const flag = el('span', 'op-cmd-flag')
      flag.textContent = '需确认'
      head.append(flag)
    }
    head.append(desc)
    card.append(head)

    const form = buildCommandForm(spec)
    card.append(form.root)

    const foot = el('div', 'op-cmd-foot')
    const run = el('button', 'op-send')
    run.type = 'button'
    run.textContent = '执行'
    const result = el('pre', 'op-pre op-cmd-result')
    result.hidden = true
    foot.append(run)
    card.append(foot, result)

    run.addEventListener('click', () => {
      let args: Record<string, unknown>
      try {
        args = form.read()
      } catch (error) {
        result.hidden = false
        result.classList.add('op-cmd-error')
        result.textContent = descriptionOf(error)
        return
      }
      run.disabled = true
      result.hidden = false
      result.classList.remove('op-cmd-error')
      result.textContent = '执行中…'
      if (spec.requiresConfirmation === true) {
        const confirmed = window.confirm(
          `命令 ${name} 会真实执行${spec.description ? `：${spec.description}` : ''}。确认继续？`,
        )
        if (!confirmed) {
          run.disabled = false
          result.hidden = true
          return
        }
      }
      void rpc(context, 'command', { appId: detail.id, command: name, args })
        .then((output) => {
          const data = isRecord(output) ? output : { data: output }
          if (data.ok === false) {
            result.classList.add('op-cmd-error')
            result.textContent = typeof data.error === 'string' ? data.error : '命令执行失败'
            return
          }
          result.textContent = clipJson(data.data ?? data, 6000)
        })
        .catch((error: unknown) => {
          result.classList.add('op-cmd-error')
          result.textContent = descriptionOf(error)
        })
        .finally(() => {
          run.disabled = false
        })
    })
    scroll.append(card)
  }
  panel.append(scroll)
}

const plugin: UiPluginDefinition = {
  id: 'ui-apps',
  name: '应用',
  contributions: [{
    id: 'apps.chrome',
    slot: 'topbar.right',
    order: 40,
    chrome: 'none',
    render(_mount, context) {
      // 跟踪主聊天的模式与会话，供列表点击时决定是否切换 builder 会话。
      const offMode = context.events.on<{ mode?: string }>('chat/mode', (payload) => {
        const mode = payload?.mode
        if (mode === 'agent' || mode === 'creator' || mode === 'cli-manager') {
          activeChatMode = mode
        }
      })
      const offOpened = context.events.on<{ id?: string }>('session/opened', (payload) => {
        activeChatSessionId = typeof payload?.id === 'string' ? payload.id : null
        if (!activeChatSessionId) return
        if (activeChatSessionId.startsWith('builder-draft-')) {
          if (!activeDraft || activeDraft.sessionId !== activeChatSessionId) {
            activeDraft = {
              id: activeChatSessionId.slice('builder-draft-'.length),
              name: '新 App（建设中）',
              sessionId: activeChatSessionId,
            }
            context.events.emit('apps/draft-changed', {})
          }
          return
        }
        const appId = builderAppId(activeChatSessionId)
        if (appId) {
          activeAppId = appId
          rememberApp(appId)
          activeDraft = null
        }
      })
      // 启动时先记住最后打开的会话：即使 chat/mode 事件早于本插件加载，
      // 也能知道主聊天是不是停在某个 builder / 草稿会话里。
      void context.bridge?.getLastSessionId?.().then((last) => {
        if (typeof last !== 'string' || last === '') return
        activeChatSessionId = last
        if (last.startsWith('builder-')) activeChatMode = 'cli-manager'
        if (last.startsWith('builder-draft-')) {
          activeDraft = {
            id: last.slice('builder-draft-'.length),
            name: '新 App（建设中）',
            sessionId: last,
          }
          return
        }
        const appId = builderAppId(last)
        if (appId) {
          activeAppId = appId
          rememberApp(appId)
        }
      }).catch(() => undefined)
      // 只有点 CLI Manager 时才创建预览区的“应用”标签，启动时不挂任何入口。
      const offBuilder = context.events.on('builder/open', () => {
        context.events.emit('preview/view', {
          id: 'apps',
          title: '应用',
          render: (container: HTMLElement) => renderAppsPanel(container, context),
        })
        // 1) 已经在某个 builder / 草稿会话里：继续用它。
        if (
          activeChatSessionId?.startsWith('builder-')
          && activeChatSessionId !== 'builder-main'
        ) {
          context.events.emit('session/open', { id: activeChatSessionId })
          return
        }
        // 2) 有草稿：打开草稿自己的会话。
        if (activeDraft) {
          if (activeDraft.sessionId) {
            context.events.emit('session/open', { id: activeDraft.sessionId })
          } else {
            void openDraftSession(context, activeDraft)
          }
          return
        }
        // 3) 有选中的 App：打开它的专属 builder 会话。
        if (activeAppId) {
          void openAppBuilder(context, activeAppId)
          return
        }
        // 4) 都没有：为 CLI Manager 创建一个新草稿占位。
        activeDraft = newDraftState()
        context.events.emit('apps/draft-changed', {})
        void openDraftSession(context, activeDraft)
      })

      return () => {
        offBuilder()
        offMode()
        offOpened()
      }
    },
  }],
}

export default plugin

import type { UiPluginDefinition, UiSessionMessage } from '@sigma-plus/ui'

/**
 * 子代理的可视化：在聊天区的工具行内部渲染嵌套的任务过程。
 *
 * 与 ui-chat 的契约：
 * - `chat/tool/row`：工具行创建时给出内部扩展容器；
 * - `chat/tool/result`：工具结果，data 里带 subagentBatch 时用于历史回放；
 * - `chat/agent/stream`：工具内部子流程的实时事件（subagent/*）。
 */

const STYLE = `
.sa-chrome { display: none; }
.sa-batch {
  margin-left: calc(22px * var(--sa-depth, 1));
  padding-left: 8px;
  border-left: 1px solid var(--border);
}
.sa-batch-details > summary { list-style: none; }
.sa-batch-details > summary::-webkit-details-marker { display: none; }
.sa-head {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 3px 2px;
  cursor: pointer;
  color: var(--text-muted);
  font-size: 12px;
  user-select: none;
}
.sa-head:hover { color: var(--text); }
.sa-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  color: var(--brand);
}
.sa-title { flex: none; color: var(--text); font-weight: 500; }
.sa-meta { flex: none; font-variant-numeric: tabular-nums; }
.sa-chevron { flex: none; transition: transform .15s ease; }
.sa-batch-details[open] .sa-chevron { transform: rotate(90deg); }
.sa-body { display: flex; flex-direction: column; gap: 6px; padding: 2px 0 4px; }
.sa-task {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface-muted) 35%, transparent);
  overflow: hidden;
}
.sa-task-head {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 9px;
  font-size: 12px;
  color: var(--text);
}
.sa-task-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-muted);
}
.sa-task.is-running .sa-task-dot {
  background: var(--brand);
  animation: sa-pulse 1s ease-in-out infinite;
}
.sa-task.is-done .sa-task-dot { background: #3fb950; }
.sa-task.is-error .sa-task-dot { background: #e8463a; }
@keyframes sa-pulse { 0%, 100% { opacity: .35 } 50% { opacity: 1 } }
.sa-task-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-task-state { flex: none; color: var(--text-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.sa-task-steps {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 0 9px 7px 20px;
}
.sa-task-steps:empty { display: none; }
.sa-pre {
  margin: 0;
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text-muted);
}
.sa-text { color: var(--text); }
.sa-reasoning > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-muted);
  cursor: pointer;
  list-style: none;
  user-select: none;
}
.sa-reasoning > summary::-webkit-details-marker { display: none; }
.sa-reasoning > summary:hover { color: var(--text); }
.sa-reasoning-body { padding: 2px 0 2px 12px; border-left: 1px solid var(--border); }
.sa-tool > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-muted);
  cursor: pointer;
  list-style: none;
  user-select: none;
  overflow: hidden;
}
.sa-tool > summary::-webkit-details-marker { display: none; }
.sa-tool > summary:hover { color: var(--text); }
.sa-tool.is-error > summary { color: #e8463a; }
.sa-tool-name { flex: none; color: var(--text); }
.sa-tool-preview {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: .8;
}
.sa-tool-state { flex: none; font-size: 11px; }
.sa-tool-body { padding: 4px 0 4px 12px; border-left: 1px solid var(--border); }
.sa-tool-section + .sa-tool-section { margin-top: 4px; }
.sa-tool-section-label { font-size: 11px; color: var(--text-muted); margin-bottom: 2px; }
.sa-notice { font-size: 12px; color: #e8463a; }
`

interface ToolRowPayload {
  callId?: string
  name?: string
  container?: HTMLElement
  details?: HTMLDetailsElement
}

interface ToolResultPayload {
  callId?: string
  name?: string
  data?: unknown
  isError?: boolean
}

interface StreamEnvelope {
  runId?: string
  type?: string
  data?: unknown
}

interface BatchTaskRef {
  index?: number
  label?: string
}

interface BatchStartData {
  callId?: string
  depth?: number
  mode?: string
  tasks?: BatchTaskRef[]
}

interface TaskStartData {
  callId?: string
  index?: number
  label?: string
  sessionId?: string
  depth?: number
}

interface TaskEventData {
  callId?: string
  index?: number
  sessionId?: string
  event?: { type?: string; data?: unknown }
}

interface TaskDeltaData {
  callId?: string
  index?: number
  sessionId?: string
  delta?: { kind?: string; text?: string }
}

interface TaskEndData {
  callId?: string
  index?: number
  sessionId?: string
  ok?: boolean
  stopReason?: string
  error?: string
}

interface BatchEndData {
  callId?: string
  ok?: boolean
}

interface ToolRowView {
  container: HTMLElement
  details?: HTMLDetailsElement
  name: string
}

interface ToolView {
  details: HTMLDetailsElement
  title: HTMLElement
  preview: HTMLElement
  state: HTMLElement
  body: HTMLElement
  settled: boolean
}

interface TaskView {
  index: number
  label: string
  sessionId: string
  root: HTMLElement
  state: HTMLElement
  steps: HTMLElement
  tools: Map<string, ToolView>
  streamText?: HTMLElement
  streamRaw: string
  reasoning?: { details: HTMLDetailsElement; body: HTMLElement; preview: HTMLElement }
  reasoningRaw: string
  turns: number
  startedAt: number
}

interface BatchView {
  callId: string
  root: HTMLElement
  taskList: HTMLElement
  meta: HTMLElement
  depth: number
  tasks: Map<number, TaskView>
  total: number
  settled: number
  live: boolean
}

const SWAP_ICON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
  + ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M7 7h11l-3-3M17 17H6l3 3"/></svg>'
const CHEVRON = '<svg width="9" height="9" viewBox="0 0 10 10" fill="none" aria-hidden="true">'
  + '<path d="M3 2L7 5L3 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"'
  + ' stroke-linejoin="round"/></svg>'

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  return node
}

function compact(text: string, max = 90): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function parseArguments(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

const plugin: UiPluginDefinition = {
  id: 'ui-subagent',
  name: '子代理',
  contributions: [{
    // 没有独立面板：挂一个不可见的顶栏贡献，只负责订阅事件与注入样式。
    id: 'subagent.chrome',
    slot: 'topbar',
    order: 210,
    chrome: 'none',
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      mount.classList.add('sa-chrome')
      mount.replaceChildren()

      const rows = new Map<string, ToolRowView>()
      const batches = new Map<string, BatchView>()

      const ensureOpen = (row: ToolRowView | undefined): void => {
        if (!row) return
        row.container.hidden = false
        if (row.details) row.details.open = true
      }

      const createBatch = (callId: string, depth: number): BatchView | undefined => {
        const row = rows.get(callId)
        if (!row) return undefined
        const existing = batches.get(callId)
        if (existing) return existing

        const root = el('div', 'sa-batch')
        root.style.setProperty('--sa-depth', String(Math.max(1, depth)))
        const details = document.createElement('details')
        details.className = 'sa-batch-details'
        details.open = true
        const summary = document.createElement('summary')
        summary.className = 'sa-head'
        const icon = el('span', 'sa-icon')
        icon.innerHTML = SWAP_ICON
        const title = el('span', 'sa-title')
        title.textContent = '子代理'
        const meta = el('span', 'sa-meta')
        meta.textContent = '运行中'
        const chevron = el('span', 'sa-chevron')
        chevron.innerHTML = CHEVRON
        summary.append(icon, title, meta, chevron)
        const body = el('div', 'sa-body')
        details.append(summary, body)
        root.append(details)
        row.container.replaceChildren(root)
        ensureOpen(row)

        const view: BatchView = {
          callId,
          root,
          taskList: body,
          meta,
          depth,
          tasks: new Map(),
          total: 0,
          settled: 0,
          live: false,
        }
        batches.set(callId, view)
        return view
      }

      const updateMeta = (view: BatchView): void => {
        if (view.total === 0) return
        view.meta.textContent = view.settled >= view.total
          ? `${view.total} 个任务 · 已完成`
          : `${view.settled}/${view.total} 完成`
      }

      const createTask = (view: BatchView, index: number, label: string, sessionId: string): TaskView => {
        const existing = view.tasks.get(index)
        if (existing) {
          if (!existing.sessionId && sessionId) existing.sessionId = sessionId
          return existing
        }
        const root = el('div', 'sa-task is-running')
        const head = el('div', 'sa-task-head')
        const dot = el('span', 'sa-task-dot')
        const labelEl = el('span', 'sa-task-label')
        labelEl.textContent = label
        const state = el('span', 'sa-task-state')
        state.textContent = '运行中'
        head.append(dot, labelEl, state)
        const steps = el('div', 'sa-task-steps')
        root.append(head, steps)
        view.taskList.append(root)
        const task: TaskView = {
          index,
          label,
          sessionId,
          root,
          state,
          steps,
          tools: new Map(),
          streamRaw: '',
          reasoningRaw: '',
          turns: 0,
          startedAt: Date.now(),
        }
        view.tasks.set(index, task)
        if (view.total > 0) updateMeta(view)
        return task
      }

      const settleTask = (task: TaskView, ok: boolean, label?: string): void => {
        task.root.classList.remove('is-running')
        task.root.classList.add(ok ? 'is-done' : 'is-error')
        const seconds = Math.max(0, Math.round((Date.now() - task.startedAt) / 1000))
        const turns = task.turns > 0 ? `${task.turns} 轮 · ` : ''
        task.state.textContent = `${label ?? (ok ? '完成' : '失败')}${seconds > 0 ? ` · ${seconds}s` : ''}`
        task.state.title = `${turns}${label ?? (ok ? '完成' : '失败')}`
        for (const tool of task.tools.values()) {
          if (tool.settled) continue
          tool.settled = true
          tool.state.textContent = ok ? '完成' : '未返回'
        }
      }

      const appendReasoning = (task: TaskView, text: string): void => {
        if (!task.reasoning) {
          const details = document.createElement('details')
          details.className = 'sa-reasoning'
          const summary = document.createElement('summary')
          summary.textContent = '思考'
          const preview = el('span', 'sa-tool-preview')
          summary.append(preview)
          const body = el('div', 'sa-reasoning-body')
          const pre = el('div', 'sa-pre')
          body.append(pre)
          details.append(summary, body)
          task.steps.append(details)
          task.reasoning = { details, body: pre, preview }
        }
        task.reasoningRaw = text
        task.reasoning.body.textContent = text
        task.reasoning.preview.textContent = compact(text, 60)
      }

      const ensureStreamText = (task: TaskView): HTMLElement => {
        if (!task.streamText) {
          const pre = el('div', 'sa-pre sa-text')
          task.steps.append(pre)
          task.streamText = pre
        }
        return task.streamText
      }

      const appendText = (task: TaskView, text: string): void => {
        const target = ensureStreamText(task)
        target.textContent = text
        task.streamRaw = text
      }

      const createTool = (task: TaskView, callId: string, name: string, rawArguments: string | undefined): ToolView => {
        const details = document.createElement('details')
        details.className = 'sa-tool'
        const summary = document.createElement('summary')
        const nameEl = el('span', 'sa-tool-name')
        nameEl.textContent = name || '工具'
        const args = parseArguments(rawArguments)
        const hint = typeof args.file_path === 'string'
          ? args.file_path.split(/[\\/]/u).filter(Boolean).pop() ?? args.file_path
          : typeof args.command === 'string'
            ? compact(args.command, 70)
            : ''
        const preview = el('span', 'sa-tool-preview')
        preview.textContent = hint
        const state = el('span', 'sa-tool-state')
        state.textContent = '…'
        summary.append(nameEl, preview, state)
        const body = el('div', 'sa-tool-body')
        if (rawArguments) {
          const section = el('div', 'sa-tool-section')
          const label = el('div', 'sa-tool-section-label')
          label.textContent = '参数'
          const pre = el('pre', 'sa-pre')
          pre.textContent = rawArguments
          section.append(label, pre)
          body.append(section)
        }
        details.append(summary, body)
        task.steps.append(details)
        const view: ToolView = { details, title: nameEl, preview, state, body, settled: false }
        task.tools.set(callId, view)
        return view
      }

      const settleTool = (task: TaskView, callId: string | undefined, content: string, isError: boolean): void => {
        if (!callId) return
        let tool = task.tools.get(callId)
        if (!tool) {
          tool = createTool(task, callId, '工具', undefined)
        }
        tool.settled = true
        tool.state.textContent = isError ? '失败' : '完成'
        tool.details.classList.toggle('is-error', isError)
        const section = el('div', 'sa-tool-section')
        const label = el('div', 'sa-tool-section-label')
        label.textContent = '结果'
        const pre = el('pre', 'sa-pre')
        pre.textContent = content || '（无输出）'
        section.append(label, pre)
        tool.body.append(section)
      }

      const blockText = (content: unknown): string => {
        if (typeof content === 'string') return content
        if (!Array.isArray(content)) return ''
        return content
          .map((block) => {
            if (typeof block !== 'object' || block === null) return ''
            const item = block as { type?: unknown; text?: unknown }
            return item.type === 'text' && typeof item.text === 'string' ? item.text : ''
          })
          .filter(Boolean)
          .join('\n')
      }

      const applyChildMessage = (task: TaskView, message: UiSessionMessage): void => {
        if (message.role === 'assistant') {
          if (typeof message.content === 'string') {
            if (message.content.trim()) appendText(task, message.content)
            return
          }
          const blocks = Array.isArray(message.content) ? message.content : []
          for (let index = 0; index < blocks.length; index += 1) {
            const block = blocks[index]
            if (!block) continue
            if (block.type === 'reasoning' && typeof block.text === 'string' && block.text) {
              appendReasoning(task, block.text)
              continue
            }
            if (block.type === 'text' && typeof block.text === 'string' && block.text) {
              appendText(task, block.text)
              continue
            }
            if (block.type === 'toolCall') {
              createTool(task, block.id ?? '', block.name ?? '工具', block.arguments)
              // 工具调用之后的文字是旁白，先清掉流式占位，避免被下一段覆盖。
              task.streamText = undefined
              task.streamRaw = ''
            }
          }
          return
        }
        if (message.role === 'tool') {
          settleTool(
            task,
            message.toolCallId,
            typeof message.content === 'string' ? message.content : blockText(message.content),
            message.isError === true,
          )
        }
      }

      const handleReplay = async (callId: string, data: unknown): Promise<void> => {
        const batch = (data as { subagentBatch?: unknown } | undefined)?.subagentBatch
        if (!Array.isArray(batch) || batch.length === 0) return
        const existing = batches.get(callId)
        if (existing?.live) return
        const view = existing ?? createBatch(callId, 1)
        if (!view) return
        view.live = false
        view.total = Math.max(view.total, batch.length)
        const reads: Array<Promise<void>> = []
        batch.forEach((item, position) => {
          if (typeof item !== 'object' || item === null) return
          const entry = item as { index?: unknown; label?: unknown; sessionId?: unknown; ok?: unknown; stopReason?: unknown }
          const index = typeof entry.index === 'number' ? entry.index : position
          const label = typeof entry.label === 'string' ? entry.label : `任务 ${index + 1}`
          const sessionId = typeof entry.sessionId === 'string' ? entry.sessionId : ''
          const task = createTask(view, index, label, sessionId)
          const ok = entry.ok !== false
          settleTask(task, ok, ok ? '已完成' : `失败${typeof entry.stopReason === 'string' ? `（${entry.stopReason}）` : ''}`)
          if (!sessionId || !context.bridge?.readSession) return
          reads.push(
            context.bridge.readSession(sessionId).then((detail) => {
              for (const message of detail.messages ?? []) applyChildMessage(task, message)
            }).catch(() => {
              // 子会话读不到时保留状态，不打断聊天区渲染。
            }),
          )
        })
        view.settled = view.total
        updateMeta(view)
        await Promise.all(reads)
      }

      const offRow = context.events.on<ToolRowPayload>('chat/tool/row', (payload) => {
        if (!payload?.callId || !payload.container) return
        rows.set(payload.callId, {
          container: payload.container,
          ...(payload.details ? { details: payload.details } : {}),
          name: payload.name ?? '',
        })
      })

      const offResult = context.events.on<ToolResultPayload>('chat/tool/result', (payload) => {
        if (!payload?.callId) return
        void handleReplay(payload.callId, payload.data)
      })

      const offStream = context.events.on<StreamEnvelope>('chat/agent/stream', (payload) => {
        const type = payload?.type ?? ''
        const data = payload?.data as Record<string, unknown> | undefined
        if (!type.startsWith('subagent/') || !data) return
        const callId = typeof data.callId === 'string' ? data.callId : ''
        if (!callId) return

        if (type === 'subagent/batch-start') {
          const start = data as BatchStartData
          const view = createBatch(callId, typeof start.depth === 'number' ? start.depth : 1)
          if (!view) return
          view.live = true
          view.total = start.tasks?.length ?? 0
          let index = 0
          for (const task of start.tasks ?? []) {
            createTask(view, typeof task.index === 'number' ? task.index : index, task.label ?? `任务 ${index + 1}`, '')
            index += 1
          }
          updateMeta(view)
          return
        }

        if (type === 'subagent/start') {
          const start = data as TaskStartData
          const view = batches.get(callId)
          if (!view) return
          const index = typeof start.index === 'number' ? start.index : 0
          const task = createTask(view, index, start.label ?? `任务 ${index + 1}`, start.sessionId ?? '')
          if (start.sessionId) task.sessionId = start.sessionId
          return
        }

        if (type === 'subagent/event') {
          const eventPayload = data as TaskEventData
          const view = batches.get(callId)
          if (!view) return
          const index = typeof eventPayload.index === 'number' ? eventPayload.index : 0
          const task = view.tasks.get(index)
          if (!task) return
          const event = eventPayload.event
          if (!event) return
          if (event.type === 'turn/start') {
            task.turns += 1
            return
          }
          if (event.type === 'message') {
            const message = (event.data as { message?: UiSessionMessage } | undefined)?.message
            if (message) applyChildMessage(task, message)
            return
          }
          if (event.type === 'error') {
            const notice = el('div', 'sa-notice')
            notice.textContent = (event.data as { message?: string } | undefined)?.message ?? '子任务出错'
            task.steps.append(notice)
          }
          return
        }

        if (type === 'subagent/delta') {
          const deltaPayload = data as TaskDeltaData
          const view = batches.get(callId)
          if (!view) return
          const index = typeof deltaPayload.index === 'number' ? deltaPayload.index : 0
          const task = view.tasks.get(index)
          if (!task) return
          const text = deltaPayload.delta?.text ?? ''
          if (!text) return
          if (deltaPayload.delta?.kind === 'reasoning') {
            appendReasoning(task, `${task.reasoningRaw}${text}`)
            return
          }
          appendText(task, `${task.streamRaw}${text}`)
          return
        }

        if (type === 'subagent/end') {
          const end = data as TaskEndData
          const view = batches.get(callId)
          if (!view) return
          const index = typeof end.index === 'number' ? end.index : 0
          const task = view.tasks.get(index)
          if (!task) return
          const ok = end.ok !== false
          settleTask(task, ok, ok
            ? '已完成'
            : (end.stopReason === 'aborted' ? '已取消' : '失败'))
          view.settled += 1
          updateMeta(view)
          return
        }

        if (type === 'subagent/batch-end') {
          const end = data as BatchEndData
          const view = batches.get(callId)
          if (!view) return
          view.settled = view.total
          view.meta.textContent = end.ok === false
            ? `${view.total} 个任务 · 有失败`
            : `${view.total} 个任务 · 已完成`
        }
      })

      return () => {
        offRow()
        offResult()
        offStream()
        removeStyle()
        rows.clear()
        batches.clear()
        mount.classList.remove('sa-chrome')
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin

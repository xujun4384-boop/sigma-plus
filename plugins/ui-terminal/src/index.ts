import type { UiPluginDefinition } from '@sigma-plus/ui'

const PLUGIN = 'terminal'
const POLL_MS = 1000

interface TerminalSession {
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
}

interface Snapshot {
  session: TerminalSession
  output: string
}

const STYLE = `
.term { display: flex; flex-direction: column; flex: 1; min-height: 0; gap: 8px; font-size: 12px; }
.term-list { display: flex; flex-direction: column; gap: 2px; max-height: 132px; overflow-y: auto; flex: none; }
.term-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.term-item:hover { background: var(--surface-muted); color: var(--text); }
.term-item[data-active="true"] { background: var(--surface-muted); color: var(--text); }
.term-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--text-muted); }
.term-dot[data-status="running"] { background: var(--brand); }
.term-dot[data-status="done"] { background: #4caf50; }
.term-dot[data-status="failed"] { background: #e8463a; }
.term-origin {
  flex: none;
  padding: 0 4px;
  border-radius: 4px;
  border: 1px solid var(--border);
  font-size: 10px;
  line-height: 14px;
}
.term-cmd { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.term-output {
  flex: 1;
  min-height: 0;
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--surface-muted);
  color: var(--text);
  font: 12px/1.55 ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', Menlo, monospace;
  white-space: pre-wrap;
  word-break: break-word;
  overflow: auto;
}
.term-meta { flex: none; color: var(--text-muted); font-size: 11px; display: flex; gap: 8px; align-items: center; }
.term-meta[data-error="true"] { color: #e8463a; }
.term-form { flex: none; display: flex; gap: 6px; align-items: center; }
.term-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text);
  font: 12px ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', Menlo, monospace;
}
.term-btn {
  flex: none;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.term-btn:hover:not(:disabled) { border-color: var(--brand); color: var(--brand-text); }
.term-btn:disabled { opacity: .5; cursor: default; }
`

const plugin: UiPluginDefinition = {
  id: 'ui-terminal',
  name: '终端',
  contributions: [{
    id: 'terminal.panel',
    slot: 'files',
    order: 50,
    title: '终端',
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      const bridge = context.bridge

      const root = document.createElement('div')
      root.className = 'term'
      const listBox = document.createElement('div')
      listBox.className = 'term-list'
      const output = document.createElement('pre')
      output.className = 'term-output'
      output.textContent = '还没有执行过命令。'
      const meta = document.createElement('div')
      meta.className = 'term-meta'
      const form = document.createElement('form')
      form.className = 'term-form'
      const input = document.createElement('input')
      input.className = 'term-input'
      input.placeholder = '输入命令，Enter 执行'
      input.spellcheck = false
      const runButton = document.createElement('button')
      runButton.type = 'submit'
      runButton.className = 'term-btn'
      runButton.textContent = '执行'
      const killButton = document.createElement('button')
      killButton.type = 'button'
      killButton.className = 'term-btn'
      killButton.textContent = '停止'
      const clearButton = document.createElement('button')
      clearButton.type = 'button'
      clearButton.className = 'term-btn'
      clearButton.textContent = '清空'
      form.append(input, runButton, killButton, clearButton)
      root.append(listBox, output, meta, form)
      mount.append(root)

      let sessions: TerminalSession[] = []
      let selected: string | null = null
      let timer: ReturnType<typeof setInterval> | undefined
      let disposed = false
      let workspace: string | undefined

      const selectedSession = (): TerminalSession | undefined => (
        sessions.find((session) => session.id === selected)
      )

      const terminalSessionId = (session: TerminalSession): string => session.sessionId

      const renderList = (): void => {
        listBox.replaceChildren()
        if (sessions.length === 0) {
          const empty = document.createElement('div')
          empty.className = 'term-meta'
          empty.textContent = '暂无会话'
          listBox.append(empty)
          return
        }
        for (const session of sessions) {
          const item = document.createElement('button')
          item.type = 'button'
          item.className = 'term-item'
          item.dataset.active = String(session.id === selected)
          const dot = document.createElement('span')
          dot.className = 'term-dot'
          dot.dataset.status = session.status
          const origin = document.createElement('span')
          origin.className = 'term-origin'
          origin.textContent = session.origin === 'agent' ? '模型' : '我'
          const cmd = document.createElement('span')
          cmd.className = 'term-cmd'
          cmd.textContent = session.command
          cmd.title = `${session.command}\n${session.cwd}`
          item.append(dot, origin, cmd)
          item.addEventListener('click', () => {
            selected = session.id
            void refresh()
          })
          listBox.append(item)
        }
      }

      const lastPainted = { output: '' }
      const renderMeta = (snapshot: Snapshot | undefined): void => {
        meta.replaceChildren()
        meta.dataset.error = 'false'
        if (!snapshot) {
          meta.textContent = sessions.length === 0 ? '还没有执行过命令。' : '选择一个会话查看输出'
          killButton.disabled = true
          return
        }
        const { session, output: text } = snapshot
        const status = session.status === 'running'
          ? '运行中…'
          : session.status === 'failed'
            ? `已结束（退出码 ${session.exitCode ?? '无'}）`
            : `完成（退出码 ${session.exitCode ?? 0}）`
        meta.append(document.createTextNode(`${status} · ${session.cwd}`))
        if (session.truncated) {
          const tag = document.createElement('span')
          tag.textContent = '输出已截断'
          meta.append(tag)
        }
        if (session.status === 'failed') meta.dataset.error = 'true'
        killButton.disabled = session.status !== 'running'
        const body = text.trim() === '' ? '（没有输出）' : text
        // 输出没变就不要重写 DOM：轮询写 textContent 会不断触发布局
        if (body !== lastPainted.output) {
          const pinned = output.scrollHeight - output.scrollTop - output.clientHeight < 40
          output.textContent = body
          lastPainted.output = body
          if (pinned) output.scrollTop = output.scrollHeight
        }
      }

      /** 面板不可见（切到别的 tab、窗口最小化）时不轮询。 */
      const visible = (): boolean => (
        !document.hidden && root.isConnected && root.offsetParent !== null
      )

      let listSignature = ''
      /** 已结束的会话内容不会再变，记下最后一次拉取的快照键即可跳过重复请求。 */
      let snapshotKey = ''

      const refresh = async (force = false): Promise<void> => {
        if (disposed || !bridge) return
        if (!force && !visible()) return
        try {
          sessions = await bridge.invokePlugin(PLUGIN, 'list') as TerminalSession[]
        } catch {
          sessions = []
        }
        if (disposed) return
        if (selected === null || !sessions.some((session) => session.id === selected)) {
          selected = sessions.at(-1)?.id ?? null
        }
        const signature = sessions.map((item) => `${item.id}:${item.status}:${item.exitCode ?? ''}`).join('|')
        if (force || signature !== listSignature) {
          listSignature = signature
          renderList()
        }
        if (selected === null) {
          renderMeta(undefined)
          return
        }
        const current = selectedSession()
        const key = `${selected}:${current?.status ?? ''}:${current?.exitCode ?? ''}`
        // 已结束的会话不再重复拉取整段输出（可能几十万字符）
        if (!force && current?.status !== 'running' && key === snapshotKey) return
        try {
          const snapshot = await bridge.invokePlugin(PLUGIN, 'snapshot', { id: selected }) as Snapshot | null
          if (disposed) return
          snapshotKey = key
          renderMeta(snapshot ?? undefined)
        } catch (error) {
          meta.textContent = `读取失败: ${error instanceof Error ? error.message : String(error)}`
          meta.dataset.error = 'true'
        }
      }

      const invoke = async (operation: string, payload: Record<string, unknown> = {}): Promise<void> => {
        if (!bridge) return
        try {
          const result = await bridge.invokePlugin(PLUGIN, operation, payload) as { content?: string } | null
          if (result && typeof result.content === 'string' && result.content.trim() !== '') {
            output.textContent = result.content
          }
        } catch (error) {
          output.textContent = `执行失败: ${error instanceof Error ? error.message : String(error)}`
          meta.dataset.error = 'true'
        }
        await refresh(true)
      }

      form.addEventListener('submit', (event) => {
        event.preventDefault()
        const command = input.value.trim()
        if (!command || !bridge) return
        input.value = ''
        void invoke('run', {
          command,
          ...(workspace === undefined ? {} : { cwd: workspace }),
        })
      })

      killButton.addEventListener('click', () => {
        const session = selectedSession()
        if (!session) return
        void invoke('kill', { id: session.id, sessionId: terminalSessionId(session) })
      })

      clearButton.addEventListener('click', () => {
        selected = null
        void invoke('clear')
      })

      renderList()
      renderMeta(undefined)
      void (async () => {
        try {
          const info = await bridge?.workspace?.get()
          workspace = info?.path
        } catch {
          workspace = undefined
        }
      })()
      void refresh()
      timer = setInterval(() => {
        if (!disposed) void refresh()
      }, POLL_MS)

      return () => {
        disposed = true
        if (timer !== undefined) clearInterval(timer)
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin

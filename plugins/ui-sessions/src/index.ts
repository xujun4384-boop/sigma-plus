import type {
  UiPluginDefinition,
  UiSessionSearchHit,
  UiSessionSearchScope,
  UiSessionSummary,
} from '@sigma-plus/ui'

const STYLE = `
.sessions { display: flex; flex-direction: column; gap: 6px; min-height: 0; }
.sessions-head { display: flex; align-items: center; gap: 8px; }
.sessions-refresh {
  margin-left: auto;
  background: none;
  border: 1px solid var(--border);
  border-radius: 6px;
  color: var(--text-muted);
  font: inherit;
  font-size: 12px;
  padding: 1px 8px;
  cursor: pointer;
}
.sessions-refresh:hover { color: var(--brand-text); border-color: var(--brand); }
.sessions-status { margin: 0; font-size: 12px; color: var(--text-muted); }
.sessions-list { display: flex; flex-direction: column; gap: 2px; overflow: auto; min-height: 0; }
.sessions-row { display: flex; align-items: center; gap: 4px; }
.sessions-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 auto;
  min-width: 0;
  text-align: left;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: none;
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
.sessions-item:hover { background: var(--surface-muted); }
.sessions-item[data-active="true"] { border-color: var(--brand); }
.sessions-title-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
/* 已完成的会话绿勾；中断或失败用灰色等待图标。 */
.sessions-state { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; }
.sessions-state[data-state="completed"] { color: #3fb950; }
.sessions-state[data-state="running"] { color: var(--brand); }
.sessions-state[data-state="running"] svg { animation: sessions-spin 1.2s linear infinite; }
@keyframes sessions-spin { to { transform: rotate(360deg); } }
.sessions-delete {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  opacity: 0;
  transition: opacity 120ms ease, color 120ms ease;
}
.sessions-row:hover .sessions-delete,
.sessions-delete:focus-visible { opacity: 1; }
.sessions-delete:hover { color: #e8463a; background: var(--surface-muted); }
.sessions-title {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sessions-meta { font-size: 12px; color: var(--text-muted); }
.sessions-search { display: flex; flex-direction: column; gap: 6px; margin: 6px 0; }
.sessions-search-input {
  width: 100%; min-width: 0; box-sizing: border-box; padding: 6px 8px;
  border: 1px solid var(--border); border-radius: 6px; outline: none;
  background: var(--surface-muted); color: var(--text); font: inherit; font-size: 12px;
}
.sessions-search-input:focus { border-color: var(--brand); }
.sessions-scopes { display: flex; gap: 2px; }
.sessions-scope {
  padding: 2px 8px; border: 0; border-radius: 4px; background: transparent;
  color: var(--text-muted); font: inherit; font-size: 12px; cursor: pointer;
}
.sessions-scope[data-active="true"] { background: var(--brand-soft); color: var(--brand-text); }
.sessions-hit-path, .sessions-hit-snippet { font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; }
.sessions-hit-path { color: var(--brand-text); }
.sessions-hit-snippet { color: var(--text-muted); }
`

const CHECK_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
  + ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.8 2.8L16.5 9"/></svg>'
const WAIT_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
  + ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 1.8"/></svg>'
const TRASH_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
  + ' stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7"/></svg>'

function formatTime(iso: string | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString()
}

/** 会话历史：点一条就通知聊天面板打开它，与文件树并列放在左栏。 */
const plugin: UiPluginDefinition = {
  id: 'ui-sessions',
  name: '会话历史',
  contributions: [{
    id: 'sessions.list',
    slot: 'files',
    title: '会话',
    order: 40,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)

      const root = document.createElement('div')
      root.className = 'sessions'
      const head = document.createElement('div')
      head.className = 'sessions-head'
      const status = document.createElement('p')
      status.className = 'sessions-status'
      const refresh = document.createElement('button')
      refresh.type = 'button'
      refresh.className = 'sessions-refresh'
      refresh.textContent = '刷新'
      head.append(status, refresh)

      const list = document.createElement('div')
      list.className = 'sessions-list'
      const search = document.createElement('div')
      search.className = 'sessions-search'
      const input = document.createElement('input')
      input.className = 'sessions-search-input'
      input.type = 'search'
      input.placeholder = '搜索对话正文'
      input.setAttribute('aria-label', '搜索对话正文')
      const scopes = document.createElement('div')
      scopes.className = 'sessions-scopes'
      let scope: UiSessionSearchScope = 'workspace'
      let searchRevision = 0
      let searchTimer: ReturnType<typeof setTimeout> | undefined
      for (const [value, label] of [['workspace', '当前工作区'], ['global', '全局']] as const) {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'sessions-scope'
        button.textContent = label
        button.dataset.scope = value
        button.dataset.active = String(value === scope)
        button.addEventListener('click', () => {
          if (scope === value) return
          scope = value
          for (const item of scopes.querySelectorAll<HTMLElement>('.sessions-scope')) {
            item.dataset.active = String(item.dataset.scope === scope)
          }
          void load()
        })
        scopes.append(button)
      }
      search.append(input, scopes)
      root.append(head, search, list)
      mount.append(root)

      const bridge = context.bridge
      let disposed = false
      let current: string | null = null

      const highlight = (items: HTMLElement[]): void => {
        for (const item of items) {
          const target = item.querySelector<HTMLElement>('.sessions-item') ?? item
          if (target.dataset.sessionId === current) target.dataset.active = 'true'
          else delete target.dataset.active
        }
      }

      const render = (sessions: UiSessionSummary[]): void => {
        list.replaceChildren()
        if (sessions.length === 0) {
          status.textContent = '当前文件夹还没有会话'
          return
        }
        status.textContent = `当前文件夹 ${sessions.length} 个会话`

        const rows = sessions.map((session) => {
          const row = document.createElement('div')
          row.className = 'sessions-row'

          const button = document.createElement('button')
          button.type = 'button'
          button.className = 'sessions-item'
          button.dataset.sessionId = session.id

          const state = document.createElement('span')
          state.className = 'sessions-state'
          const stateKind = session.status === 'running'
            ? 'running'
            : session.status === 'completed' ? 'completed' : 'interrupted'
          state.dataset.state = stateKind
          state.innerHTML = stateKind === 'running'
            ? '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2a6 6 0 1 1-5.2 3" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>'
            : stateKind === 'completed' ? CHECK_ICON : WAIT_ICON
          state.title = stateKind === 'running' ? '正在运行' : stateKind === 'completed' ? '最近一轮已完成' : '最近一轮中断或失败'

          const title = document.createElement('span')
          title.className = 'sessions-title'
          title.textContent = session.title || session.id.slice(0, 8)

          const titleRow = document.createElement('span')
          titleRow.className = 'sessions-title-row'
          titleRow.append(state, title)

          const meta = document.createElement('span')
          meta.className = 'sessions-meta'
          // 轮数缺失（主进程产物比 UI 插件旧）时宁可不显示，也不要露出 undefined。
          const turns = session.turnCount
          meta.textContent = [
            formatTime(session.updatedAt),
            typeof turns === 'number' && turns > 0 ? `${turns} 轮` : '',
          ]
            .filter(Boolean)
            .join(' · ')

          button.append(titleRow, meta)
          button.addEventListener('click', () => {
            current = session.id
            highlight(rows)
            context.events.emit('session/open', { id: session.id })
          })

          const remove = document.createElement('button')
          remove.type = 'button'
          remove.className = 'sessions-delete'
          remove.title = '删除会话'
          remove.innerHTML = TRASH_ICON
          remove.addEventListener('click', (event) => {
            event.stopPropagation()
            void removeSession(session)
          })

          row.append(button, remove)
          return row
        })

        list.append(...rows)
        highlight(rows)
      }

      const renderSearchHits = (hits: UiSessionSearchHit[]): void => {
        const rows = hits.map((hit) => {
          const row = document.createElement('div')
          row.className = 'sessions-row'
          const button = document.createElement('button')
          button.type = 'button'
          button.className = 'sessions-item sessions-search-hit'
          button.dataset.sessionId = hit.id
          const title = document.createElement('span')
          title.className = 'sessions-title'
          title.textContent = hit.title || hit.id.slice(0, 8)
          button.append(title)
          if (scope === 'global') {
            const path = document.createElement('span')
            path.className = 'sessions-hit-path'
            path.textContent = hit.cwd
            path.title = hit.cwd
            button.append(path)
          }
          const meta = document.createElement('span')
          meta.className = 'sessions-meta'
          meta.textContent = `第 ${hit.ordinal} 条对话 · ${hit.role === 'user' ? '用户' : 'AI'}`
          const snippet = document.createElement('span')
          snippet.className = 'sessions-hit-snippet'
          snippet.textContent = hit.snippet
          button.append(meta, snippet)
          button.addEventListener('click', () => {
            current = hit.id
            highlight(rows)
            context.events.emit('session/open', {
              id: hit.id,
              messageIndex: hit.messageIndex,
              textBlockIndex: hit.textBlockIndex,
            })
          })
          row.append(button)
          return row
        })
        list.append(...rows)
        highlight(rows)
      }

      const searchSessions = async (query: string): Promise<void> => {
        const revision = ++searchRevision
        if (!bridge?.searchSessions) {
          status.textContent = '当前宿主不支持会话搜索'
          return
        }
        status.textContent = scope === 'global' ? '正在全局搜索…' : '正在搜索当前工作区…'
        try {
          const result = await bridge.searchSessions(query, scope)
          if (disposed || revision !== searchRevision) return
          list.replaceChildren()
          renderSearchHits(result.results)
          status.textContent = result.total === 0
            ? '没有找到相关对话'
            : `共 ${result.total} 条结果${result.truncated ? `，显示前 ${result.results.length} 条` : ''}`
        } catch (error) {
          if (disposed || revision !== searchRevision) return
          status.textContent = `搜索失败: ${error instanceof Error ? error.message : String(error)}`
        }
      }

      const load = async (): Promise<void> => {
        const query = input.value.trim()
        if (query) {
          await searchSessions(query)
          return
        }
        searchRevision += 1
        if (!bridge?.listSessions) {
          status.textContent = '浏览器预览模式：未连接内核'
          return
        }
        status.textContent = '读取中…'
        try {
          const sessions = await bridge.listSessions()
          if (disposed) return
          render(sessions)
        } catch (error) {
          if (disposed) return
          status.textContent = `读取失败: ${error instanceof Error ? error.message : String(error)}`
        }
      }

      const removeSession = async (session: UiSessionSummary): Promise<void> => {
        if (!bridge?.deleteSession) {
          status.textContent = '当前宿主不支持删除会话'
          return
        }
        const label = session.title || session.id.slice(0, 8)
        if (!window.confirm(`删除会话「${label}」？删除后无法恢复。`)) return
        try {
          await bridge.deleteSession(session.id)
          if (current === session.id) current = null
          context.events.emit('session/removed', { id: session.id })
          await load()
        } catch (error) {
          status.textContent = `删除失败: ${error instanceof Error ? error.message : String(error)}`
        }
      }

      // 聊天面板每轮结束 / 打开会话都会回报一次：列表据此高亮并刷新状态图标。
      const offOpened = context.events.on('session/opened', (payload) => {
        const id = (payload as { id?: string } | undefined)?.id
        current = typeof id === 'string' ? id : null
        highlight([...list.children] as HTMLElement[])
        void load()
      })

      // 会话属于工作目录：切换文件夹后列表整体重读。
      const offWorkspace = context.events.on('workspace/changed', () => {
        current = null
        void load()
      })

      // 运行状态由服务端统一推送：手机发起、桌面发起、取消和完成都同步刷新。
      const offState = bridge?.onAgentState?.(() => void load())

      input.addEventListener('input', () => {
        if (searchTimer !== undefined) clearTimeout(searchTimer)
        if (!input.value.trim()) {
          void load()
          return
        }
        searchTimer = setTimeout(() => {
          searchTimer = undefined
          void load()
        }, 250)
      })
      refresh.addEventListener('click', () => {
        void load()
      })
      void load()

      return () => {
        disposed = true
        searchRevision += 1
        if (searchTimer !== undefined) clearTimeout(searchTimer)
        offOpened()
        offState?.()
        offWorkspace()
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin

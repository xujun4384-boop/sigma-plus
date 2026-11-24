import type { UiPluginDefinition } from '@sigma-plus/ui'

const PLUGIN = 'tool-todo'
const POLL_MS = 800

type TodoStatus = 'pending' | 'in_progress' | 'completed'

interface Todo {
  content: string
  status: TodoStatus
}

interface TodoSnapshot {
  todos: Todo[]
  counts: { pending: number; inProgress: number; completed: number }
}

const STYLE = `
.todo { display: flex; flex-direction: column; flex: 1; min-height: 0; gap: 8px; font-size: 12px; }
.todo-head { display: flex; align-items: center; gap: 8px; color: var(--text-muted); }
.todo-progress { flex: 1; height: 4px; border-radius: 2px; background: var(--surface-muted); overflow: hidden; }
.todo-progress > span { display: block; height: 100%; background: var(--brand); transition: width .2s ease; }
.todo-list { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
.todo-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  width: 100%;
}
.todo-item:hover { background: var(--surface-muted); }
.todo-mark {
  flex: none;
  width: 14px;
  height: 14px;
  margin-top: 2px;
  border-radius: 50%;
  border: 1.5px solid var(--border);
  display: grid;
  place-items: center;
  color: transparent;
  font-size: 9px;
  line-height: 1;
}
.todo-item[data-status="in_progress"] .todo-mark { border-color: var(--brand); }
.todo-item[data-status="in_progress"] .todo-mark::after {
  content: '';
  width: 6px; height: 6px; border-radius: 50%; background: var(--brand);
}
.todo-item[data-status="completed"] .todo-mark { border-color: #4caf50; background: #4caf50; color: #fff; }
.todo-text { flex: 1; min-width: 0; word-break: break-word; }
.todo-item[data-status="completed"] .todo-text { color: var(--text-muted); text-decoration: line-through; }
.todo-hint { color: var(--text-muted); font-size: 12px; padding: 4px 0; }
`

const CYCLE: Record<TodoStatus, TodoStatus> = {
  pending: 'in_progress',
  in_progress: 'completed',
  completed: 'pending',
}

const LABEL: Record<TodoStatus, string> = {
  pending: '待办',
  in_progress: '进行中',
  completed: '已完成',
}

const plugin: UiPluginDefinition = {
  id: 'ui-todo',
  name: '任务清单',
  contributions: [{
    id: 'todo.panel',
    slot: 'files',
    order: 55,
    title: '任务',
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      const bridge = context.bridge

      const root = document.createElement('div')
      root.className = 'todo'
      const head = document.createElement('div')
      head.className = 'todo-head'
      const summary = document.createElement('span')
      const bar = document.createElement('div')
      bar.className = 'todo-progress'
      const fill = document.createElement('span')
      bar.append(fill)
      head.append(summary, bar)
      const list = document.createElement('div')
      list.className = 'todo-list'
      const hint = document.createElement('div')
      hint.className = 'todo-hint'
      root.append(head, list)
      mount.append(root)

      let sessionId: string | null = null
      let snapshot: TodoSnapshot | null = null
      let disposed = false
      let timer: ReturnType<typeof setInterval> | undefined

      const render = (): void => {
        list.replaceChildren()
        head.hidden = true
        hint.remove()
        if (sessionId === null) {
          hint.textContent = '还没有会话；开始对话后这里会显示任务清单'
          root.append(hint)
          return
        }
        if (!snapshot || snapshot.todos.length === 0) {
          hint.textContent = '当前会话没有任务清单'
          root.append(hint)
          return
        }
        const total = snapshot.todos.length
        const done = snapshot.counts.completed
        head.hidden = false
        summary.textContent = `${done}/${total} 完成`
        fill.style.width = `${total === 0 ? 0 : Math.round((done / total) * 100)}%`

        for (const todo of snapshot.todos) {
          const item = document.createElement('button')
          item.type = 'button'
          item.className = 'todo-item'
          item.dataset.status = todo.status
          item.title = `点击切换：${LABEL[CYCLE[todo.status]]}`
          const mark = document.createElement('span')
          mark.className = 'todo-mark'
          mark.textContent = todo.status === 'completed' ? '✓' : ''
          const text = document.createElement('span')
          text.className = 'todo-text'
          text.textContent = todo.content
          item.append(mark, text)
          item.addEventListener('click', () => {
            if (!bridge || sessionId === null) return
            void bridge.invokePlugin(PLUGIN, 'setStatus', {
              sessionId,
              content: todo.content,
              status: CYCLE[todo.status],
            }).then(() => refresh()).catch((error: unknown) => {
              hint.textContent = `更新失败: ${error instanceof Error ? error.message : String(error)}`
              root.append(hint)
            })
          })
          list.append(item)
        }
      }

      const refresh = async (): Promise<void> => {
        if (disposed || !bridge || sessionId === null) return
        try {
          snapshot = await bridge.invokePlugin(PLUGIN, 'snapshot', { sessionId }) as TodoSnapshot
        } catch {
          snapshot = null
        }
        if (!disposed) render()
      }

      const useSession = (id: string | null): void => {
        sessionId = id
        snapshot = null
        void refresh()
      }

      const offOpened = context.events.on('session/opened', (payload) => {
        const id = (payload as { id?: unknown } | undefined)?.id
        if (typeof id === 'string') useSession(id)
      })
      const offOpen = context.events.on('session/open', (payload) => {
        const id = (payload as { id?: unknown } | undefined)?.id
        if (typeof id === 'string') useSession(id)
      })
      // 切换工作区会开始新会话，旧清单不再对应当前上下文。
      const offWorkspace = context.events.on('workspace/changed', () => {
        useSession(null)
      })

      render()
      timer = setInterval(() => {
        if (!disposed) void refresh()
      }, POLL_MS)

      return () => {
        disposed = true
        if (timer !== undefined) clearInterval(timer)
        offOpened()
        offOpen()
        offWorkspace()
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin

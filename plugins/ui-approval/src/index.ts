import { trackActiveSession, type UiApprovalRequest, type UiPluginDefinition } from '@sigma-plus/ui'

const STYLE = `
.approval-overlay {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.45);
  -webkit-app-region: no-drag;
}
.approval-card {
  width: 520px;
  max-width: calc(100vw - 48px);
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 18px 20px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: var(--surface);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.35);
  color: var(--text);
  font-size: 13px;
  line-height: 20px;
}
.approval-title { margin: 0; font-size: 15px; font-weight: 600; }
.approval-session { margin: 0; color: var(--brand-text); font-size: 12px; }
.approval-reason { margin: 0; color: var(--text-muted); }
.approval-detail {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--surface-muted);
  font: 12px/1.6 ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', Menlo, monospace;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 220px;
  overflow: auto;
}
.approval-actions { display: flex; justify-content: flex-end; gap: 8px; }
.approval-btn {
  height: 30px;
  padding: 0 14px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface-muted);
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
.approval-btn[data-primary="true"] { border-color: var(--brand); color: var(--brand-text); }
.approval-btn:hover { filter: brightness(1.06); }
`

/** 模块级 DOM：插件重渲染不该把正在等待审批的弹窗关掉。 */
let overlay: HTMLElement | null = null
let styleHandle: (() => void) | null = null

function close(): void {
  for (const node of [...document.querySelectorAll('.approval-overlay')]) node.remove()
  overlay = null
  styleHandle?.()
  styleHandle = null
}

function show(request: UiApprovalRequest, addStyle: (css: string) => () => void, answer: (allow: boolean) => void): void {
  close()
  styleHandle = addStyle(STYLE)

  const root = document.createElement('div')
  root.className = 'approval-overlay'
  root.dataset.approvalId = request.id
  const card = document.createElement('div')
  card.className = 'approval-card'

  const title = document.createElement('h2')
  title.className = 'approval-title'
  title.textContent = request.title || '需要你的批准'
  card.append(title)

  // 并行运行时同时可能有多个会话等待确认：标明来源，避免点错。
  const who = request.sessionTitle || request.sessionId
  if (who) {
    const session = document.createElement('p')
    session.className = 'approval-session'
    session.textContent = `会话：${request.sessionTitle ?? who.slice(0, 8)}`
    card.append(session)
  }

  if (request.reason) {
    const reason = document.createElement('p')
    reason.className = 'approval-reason'
    reason.textContent = request.reason
    card.append(reason)
  }
  if (request.detail) {
    const detail = document.createElement('pre')
    detail.className = 'approval-detail'
    detail.textContent = request.detail
    card.append(detail)
  }

  const actions = document.createElement('div')
  actions.className = 'approval-actions'
  const reject = document.createElement('button')
  reject.type = 'button'
  reject.className = 'approval-btn'
  reject.dataset.action = 'approval-reject'
  reject.textContent = '拒绝'
  const allow = document.createElement('button')
  allow.type = 'button'
  allow.className = 'approval-btn'
  allow.dataset.action = 'approval-allow'
  allow.dataset.primary = 'true'
  allow.textContent = '允许一次'
  actions.append(reject, allow)
  card.append(actions)
  root.append(card)
  document.body.append(root)

  reject.addEventListener('click', () => answer(false))
  allow.addEventListener('click', () => answer(true))
}

const plugin: UiPluginDefinition = {
  id: 'ui-approval',
  name: '命令审批',
  contributions: [{
    id: 'approval.host',
    slot: 'topbar',
    order: 200,
    chrome: 'none',
    render(_mount, context) {
      const bridge = context.bridge?.approvals
      if (!bridge) return () => close()

      // 并行运行可能同时有多条审批：排队逐个确认，后到的不顶掉前一条。
      // 每条审批只在其所属会话打开时显示；切走时挂回队列，切回来继续等待确认。
      const queue: UiApprovalRequest[] = []
      let current: UiApprovalRequest | null = null
      const session = trackActiveSession(context)
      const matches = (request: UiApprovalRequest): boolean => session.matches(request.sessionId)

      const next = (): void => {
        if (current !== null) return
        const index = queue.findIndex(matches)
        if (index < 0) return
        const [request] = queue.splice(index, 1)
        if (!request) return
        current = request
        show(request, context.addStyle, (allow) => {
          if (current?.id === request.id) current = null
          close()
          next()
          void bridge.answer(request.id, allow).catch(() => undefined)
        })
      }

      const settled = (id: string): void => {
        if (current?.id === id) {
          current = null
          close()
          next()
          return
        }
        // 已经处理过的请求：把它从队列里剔除；不影响当前卡片。
        const index = queue.findIndex((item) => item.id === id)
        if (index >= 0) queue.splice(index, 1)
      }

      const onSessionChange = (): void => {
        if (current !== null && !matches(current)) {
          const suspended = current
          current = null
          close()
          if (!queue.some((item) => item.id === suspended.id)) queue.unshift(suspended)
        }
        next()
      }

      const offSession = session.onChange(onSessionChange)
      const offRequest = bridge.onRequest((request) => {
        if (current?.id === request.id || queue.some((item) => item.id === request.id)) return
        queue.push(request)
        next()
      })
      const offSettled = bridge.onSettled?.((payload) => settled(payload.id))

      return () => {
        offRequest()
        offSettled?.()
        offSession()
        session.dispose()
        current = null
        queue.length = 0
        close()
      }
    },
  }],
}

export default plugin

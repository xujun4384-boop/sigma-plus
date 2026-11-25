import type { UiPluginDefinition, UiSessionSummary } from '@sigma-plus/ui'

const PLUGIN = 'schedule'
const POLL_MS = 3000

type Status = 'active' | 'paused' | 'ended'

interface TaskTiming {
  kind: 'at' | 'every' | 'daily' | 'weekly' | 'cron'
  at?: string
  everySeconds?: number
  time?: string
  weekdays?: number[]
  expression?: string
}

interface TaskTarget {
  kind: 'session' | 'new_once' | 'new'
  sessionId?: string
  cwd?: string
}

interface Task {
  id: string
  title: string
  prompt: string
  timing: TaskTiming
  target: TaskTarget
  status: Status
  nextRun: string | null
  updatedAt: string
  lastRun?: { at: string; ok: boolean; error?: string; sessionId?: string }
}

interface TaskPage {
  items: Task[]
  total: number
}

const STYLE = `
.schedule { display: flex; flex-direction: column; gap: 8px; min-height: 0; font-size: 12px; }
.schedule-head { display: flex; align-items: center; gap: 6px; }
.schedule-status { margin: 0; color: var(--text-muted); font-size: 12px; flex: 1; min-width: 0; }
.schedule-btn {
  border: 1px solid var(--border); border-radius: 6px; background: none; color: var(--text-muted);
  font: inherit; font-size: 12px; padding: 2px 8px; cursor: pointer; white-space: nowrap;
}
.schedule-btn:hover { color: var(--brand-text); border-color: var(--brand); }
.schedule-btn[data-primary="true"] { color: var(--brand-text); border-color: var(--brand); }
.schedule-btn[data-danger="true"]:hover { color: #e8463a; border-color: #e8463a; }
.schedule-list { display: flex; flex-direction: column; gap: 4px; overflow: auto; min-height: 0; }
.schedule-item {
  display: flex; flex-direction: column; gap: 4px; padding: 8px;
  border: 1px solid var(--border); border-radius: 6px; background: var(--surface);
}
.schedule-item[data-status="paused"], .schedule-item[data-status="ended"] { opacity: .68; }
.schedule-title-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.schedule-title { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.schedule-badge {
  flex: none; padding: 0 6px; border-radius: 999px; font-size: 11px; line-height: 17px;
  background: var(--surface-muted); color: var(--text-muted);
}
.schedule-badge[data-status="active"] { background: var(--brand-soft); color: var(--brand-text); }
.schedule-meta { color: var(--text-muted); font-size: 12px; overflow-wrap: anywhere; }
.schedule-actions { display: flex; gap: 4px; flex-wrap: wrap; }
.schedule-run-ok { color: var(--brand-text); }
.schedule-run-fail { color: #e8463a; }
.schedule-form { display: flex; flex-direction: column; gap: 6px; padding: 8px; border: 1px dashed var(--border); border-radius: 6px; }
.schedule-form label { display: flex; flex-direction: column; gap: 3px; color: var(--text-muted); font-size: 12px; }
.schedule-form input, .schedule-form select, .schedule-form textarea {
  width: 100%; box-sizing: border-box; padding: 5px 7px; border: 1px solid var(--border);
  border-radius: 6px; background: var(--surface-muted); color: var(--text); font: inherit; font-size: 12px;
}
.schedule-form textarea { min-height: 64px; resize: vertical; }
.schedule-days { display: flex; gap: 4px; flex-wrap: wrap; }
.schedule-day { display: inline-flex; align-items: center; gap: 3px; color: var(--text); }
.schedule-hint { color: var(--text-muted); font-size: 11px; }
.schedule-empty { color: var(--text-muted); padding: 6px 0; }
.schedule-form label.schedule-inline { flex-direction: row; align-items: center; gap: 6px; color: var(--text); }
/* 作者样式里的 display 会盖掉 UA 的 [hidden]，切规则时字段就收不起来 */
.schedule-form [hidden] { display: none !important; }
.schedule-advanced {
  display: flex; flex-direction: column; gap: 6px; padding-top: 6px;
  border-top: 1px dashed var(--border);
}
.schedule-advanced > summary { cursor: pointer; color: var(--text-muted); font-size: 12px; }
`

const STATUS_LABEL: Record<Status, string> = {
  active: '活动',
  paused: '暂停',
  ended: '已结束',
}

const WEEKDAYS: Array<[number, string]> = [[1, '一'], [2, '二'], [3, '三'], [4, '四'], [5, '五'], [6, '六'], [7, '日']]

/** 常用四种时间规则；Cron 收进「高级」，避免新建时被术语挡住。 */
const RULE_OPTIONS: Array<[string, string]> = [
  ['once', '一次（N 分钟后）'], ['daily', '每天'], ['weekly', '每周'], ['interval', '间隔'],
]

const TARGET_OPTIONS: Array<[string, string]> = [
  ['session', '指定会话'], ['new_once', '新会话（复用）'], ['new', '每次新会话'],
]

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString()
}

/** 规则的人类可读摘要；与服务的存储形态保持一致。 */
function describeTiming(timing: TaskTiming): string {
  switch (timing.kind) {
    case 'at':
      return `一次 · ${formatTime(timing.at)}`
    case 'every':
      return `每 ${timing.everySeconds ?? 0} 秒`
    case 'daily':
      return `每天 ${timing.time ?? ''}`
    case 'weekly': {
      const days = (timing.weekdays ?? []).map((day) => WEEKDAYS.find(([value]) => value === day)?.[1] ?? '?').join('')
      return `每周${days} ${timing.time ?? ''}`
    }
    case 'cron':
      return `Cron · ${timing.expression ?? ''}`
    default:
      return '未知规则'
  }
}

function describeTarget(target: TaskTarget): string {
  if (target.kind === 'session') return target.sessionId ? `会话 ${target.sessionId.slice(0, 8)}` : '已有会话'
  if (target.kind === 'new_once') return '新会话（复用）'
  return '每次新会话'
}

/** 定时任务面板：列表、创建、暂停/恢复、立即运行、删除。 */
const plugin: UiPluginDefinition = {
  id: 'ui-schedule',
  name: '定时任务',
  contributions: [{
    id: 'schedule.panel',
    slot: 'files',
    title: '定时',
    order: 60,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      const bridge = context.bridge

      const root = document.createElement('div')
      root.className = 'schedule'
      const head = document.createElement('div')
      head.className = 'schedule-head'
      const status = document.createElement('p')
      status.className = 'schedule-status'
      const createButton = document.createElement('button')
      createButton.type = 'button'
      createButton.className = 'schedule-btn'
      createButton.dataset.primary = 'true'
      createButton.textContent = '新建'
      const refresh = document.createElement('button')
      refresh.type = 'button'
      refresh.className = 'schedule-btn'
      refresh.textContent = '刷新'
      head.append(status, createButton, refresh)

      const list = document.createElement('div')
      list.className = 'schedule-list'
      root.append(head, list)
      mount.append(root)

      let disposed = false
      let tasks: Task[] = []
      let sessions: UiSessionSummary[] = []
      let currentSession: string | null = null
      let formShown = false
      let timer: ReturnType<typeof setInterval> | undefined

      const invoke = async <T>(operation: string, payload: unknown = {}): Promise<T> => {
        if (!bridge) throw new Error('当前宿主没有连接内核')
        return await bridge.invokePlugin(PLUGIN, operation, payload) as T
      }

      const refreshSessions = async (): Promise<void> => {
        if (!bridge?.listSessions) return
        try {
          sessions = await bridge.listSessions()
        } catch {
          sessions = []
        }
      }

      const load = async (silent = false): Promise<void> => {
        if (disposed) return
        if (!bridge) {
          status.textContent = '浏览器预览模式：未连接内核'
          return
        }
        if (!silent) status.textContent = '读取中…'
        try {
          const page = await invoke<TaskPage>('list', { limit: 500 })
          if (disposed) return
          tasks = page.items
          status.textContent = tasks.length === 0 ? '还没有定时任务' : `共 ${page.total} 个任务`
          render()
          if (formShown) renderForm()
        } catch (error) {
          if (disposed) return
          status.textContent = `读取失败: ${error instanceof Error ? error.message : String(error)}`
        }
      }

      const act = async (operation: string, payload: unknown): Promise<void> => {
        try {
          status.textContent = '处理中…'
          await invoke(operation, payload)
          await load(true)
        } catch (error) {
          status.textContent = `操作失败: ${error instanceof Error ? error.message : String(error)}`
        }
      }

      const render = (): void => {
        list.replaceChildren()
        if (tasks.length === 0) {
          const empty = document.createElement('div')
          empty.className = 'schedule-empty'
          empty.textContent = '点「新建」添加一条定时任务；到点会自动在目标会话执行一轮。'
          list.append(empty)
          return
        }
        for (const task of tasks) {
          const item = document.createElement('div')
          item.className = 'schedule-item'
          item.dataset.status = task.status
          item.dataset.taskId = task.id

          const titleRow = document.createElement('div')
          titleRow.className = 'schedule-title-row'
          const title = document.createElement('span')
          title.className = 'schedule-title'
          title.textContent = task.title
          title.title = task.prompt
          const badge = document.createElement('span')
          badge.className = 'schedule-badge'
          badge.dataset.status = task.status
          badge.textContent = STATUS_LABEL[task.status] ?? task.status
          titleRow.append(title, badge)

          const meta = document.createElement('div')
          meta.className = 'schedule-meta'
          const next = task.status === 'active' ? `下次 ${formatTime(task.nextRun)}` : `上次计划 ${formatTime(task.nextRun)}`
          meta.textContent = `${describeTiming(task.timing)} · ${describeTarget(task.target)} · ${next}`

          const actions = document.createElement('div')
          actions.className = 'schedule-actions'
          const run = document.createElement('button')
          run.type = 'button'
          run.className = 'schedule-btn'
          run.textContent = '立即运行'
          run.addEventListener('click', () => { void act('run', { id: task.id }) })
          const toggle = document.createElement('button')
          toggle.type = 'button'
          toggle.className = 'schedule-btn'
          toggle.textContent = task.status === 'active' ? '暂停' : '恢复'
          toggle.addEventListener('click', () => {
            void act('edit', { id: task.id, action: 'update', active: task.status !== 'active' })
          })
          const remove = document.createElement('button')
          remove.type = 'button'
          remove.className = 'schedule-btn'
          remove.dataset.danger = 'true'
          remove.textContent = '删除'
          remove.addEventListener('click', () => {
            if (!window.confirm(`删除定时任务「${task.title}」？`)) return
            void act('edit', { id: task.id, action: 'delete' })
          })
          actions.append(run, toggle, remove)
          if (task.lastRun?.sessionId) {
            const open = document.createElement('button')
            open.type = 'button'
            open.className = 'schedule-btn'
            open.textContent = '打开会话'
            open.title = task.lastRun.sessionId
            open.addEventListener('click', () => {
              context.events.emit('session/open', { id: task.lastRun?.sessionId })
            })
            actions.append(open)
          }

          if (task.lastRun) {
            const last = document.createElement('div')
            last.className = task.lastRun.ok ? 'schedule-run-ok' : 'schedule-run-fail'
            const where = task.lastRun.sessionId ? ` · 会话 ${task.lastRun.sessionId.slice(0, 8)}` : ''
            last.textContent = task.lastRun.ok
              ? `上次执行成功 · ${formatTime(task.lastRun.at)}${where}`
              : `上次执行失败 · ${formatTime(task.lastRun.at)}${where} · ${task.lastRun.error ?? '未知错误'}`
            last.title = task.lastRun.error ?? ''
            item.append(titleRow, meta, last, actions)
          } else {
            item.append(titleRow, meta, actions)
          }
          list.append(item)
        }
      }

      let form: HTMLFormElement | undefined
      let fillSessions: (() => void) | undefined

      const renderForm = (): void => {
        if (!form) return
        const rule = form.querySelector<HTMLSelectElement>('[name="kind"]')?.value ?? 'once'
        const cronOn = form.querySelector<HTMLInputElement>('[name="useCron"]')?.checked === true
        const once = form.querySelector<HTMLElement>('[data-field="once"]')
        const interval = form.querySelector<HTMLElement>('[data-field="interval"]')
        const time = form.querySelector<HTMLElement>('[data-field="time"]')
        const days = form.querySelector<HTMLElement>('[data-field="weekdays"]')
        if (once) once.hidden = cronOn || rule !== 'once'
        if (interval) interval.hidden = cronOn || rule !== 'interval'
        if (time) time.hidden = cronOn || (rule !== 'daily' && rule !== 'weekly')
        if (days) days.hidden = cronOn || rule !== 'weekly'

        const target = form.querySelector<HTMLSelectElement>('[name="targetKind"]')
        const sessionField = form.querySelector<HTMLElement>('[data-field="session"]')
        if (target && sessionField) sessionField.hidden = target.value !== 'session'
      }

      const buildForm = (): HTMLFormElement => {
        const element = document.createElement('form')
        element.className = 'schedule-form'

        const titleLabel = document.createElement('label')
        titleLabel.textContent = '名称'
        const title = document.createElement('input')
        title.name = 'title'
        title.required = true
        title.placeholder = '例如：检查部署状态'
        titleLabel.append(title)

        const promptLabel = document.createElement('label')
        promptLabel.textContent = '指令'
        const prompt = document.createElement('textarea')
        prompt.name = 'prompt'
        prompt.required = true
        prompt.placeholder = '到点时发给模型的指令'
        promptLabel.append(prompt)

        const kindLabel = document.createElement('label')
        kindLabel.textContent = '规则'
        const kind = document.createElement('select')
        kind.name = 'kind'
        for (const [value, label] of RULE_OPTIONS) {
          const option = document.createElement('option')
          option.value = value
          option.textContent = label
          kind.append(option)
        }
        kindLabel.append(kind)

        const onceField = document.createElement('label')
        onceField.dataset.field = 'once'
        onceField.textContent = '多少分钟后执行'
        const once = document.createElement('input')
        once.type = 'number'
        once.name = 'afterMinutes'
        once.min = '1'
        once.value = '10'
        onceField.append(once)

        const intervalField = document.createElement('label')
        intervalField.dataset.field = 'interval'
        intervalField.hidden = true
        intervalField.textContent = '每隔多少分钟'
        const interval = document.createElement('input')
        interval.type = 'number'
        interval.name = 'everyMinutes'
        interval.min = '1'
        interval.value = '30'
        intervalField.append(interval)

        const timeField = document.createElement('label')
        timeField.dataset.field = 'time'
        timeField.hidden = true
        timeField.textContent = '时间'
        const time = document.createElement('input')
        time.type = 'time'
        time.name = 'time'
        time.step = '60'
        time.value = '09:00'
        timeField.append(time)

        const daysField = document.createElement('div')
        daysField.dataset.field = 'weekdays'
        daysField.hidden = true
        const daysLabel = document.createElement('div')
        daysLabel.className = 'schedule-hint'
        daysLabel.textContent = '星期'
        const days = document.createElement('div')
        days.className = 'schedule-days'
        for (const [value, label] of WEEKDAYS) {
          const wrapper = document.createElement('label')
          wrapper.className = 'schedule-day'
          const checkbox = document.createElement('input')
          checkbox.type = 'checkbox'
          checkbox.name = 'weekday'
          checkbox.value = String(value)
          // 默认工作日，符合大多数「每周提醒」的用法。
          checkbox.checked = value <= 5
          wrapper.append(checkbox, document.createTextNode(label))
          days.append(wrapper)
        }
        daysField.append(daysLabel, days)

        const notifyLabel = document.createElement('label')
        notifyLabel.className = 'schedule-inline'
        const notify = document.createElement('input')
        notify.type = 'checkbox'
        notify.name = 'notify'
        notify.checked = true
        notifyLabel.append(notify, document.createTextNode('到点提醒手机'))

        const cronField = document.createElement('label')
        cronField.dataset.field = 'cron'
        cronField.textContent = 'Cron（分 时 日 月 周）'
        const cron = document.createElement('input')
        cron.name = 'expression'
        cron.placeholder = '*/15 9-17 * * 1-5'
        cronField.append(cron)

        const useCronLabel = document.createElement('label')
        useCronLabel.className = 'schedule-inline'
        const useCron = document.createElement('input')
        useCron.type = 'checkbox'
        useCron.name = 'useCron'
        useCronLabel.append(useCron, document.createTextNode('改用 Cron 表达式（覆盖上面的时间）'))

        const targetLabel = document.createElement('label')
        targetLabel.textContent = '投递到'
        const target = document.createElement('select')
        target.name = 'targetKind'
        for (const [value, label] of TARGET_OPTIONS) {
          const option = document.createElement('option')
          option.value = value
          option.textContent = label
          target.append(option)
        }
        targetLabel.append(target)

        const sessionField = document.createElement('label')
        sessionField.dataset.field = 'session'
        sessionField.textContent = '会话'
        const session = document.createElement('select')
        session.name = 'sessionId'
        sessionField.append(session)

        const cwdField = document.createElement('label')
        cwdField.textContent = '工作目录（留空用当前工作区）'
        const cwd = document.createElement('input')
        cwd.name = 'cwd'
        cwd.placeholder = '例如 C:\\work\\repo'
        cwdField.append(cwd)

        // 高级项收进折叠区：常用创建只需要「名称 / 指令 / 什么时候 / 提醒」。
        const advanced = document.createElement('details')
        advanced.className = 'schedule-advanced'
        const advancedSummary = document.createElement('summary')
        advancedSummary.textContent = '高级'
        advanced.append(advancedSummary, useCronLabel, cronField, targetLabel, sessionField, cwdField)

        const hint = document.createElement('div')
        hint.className = 'schedule-hint'
        hint.textContent = '到点会把指令作为用户消息写入目标会话，并立即执行一轮模型。'

        const submit = document.createElement('button')
        submit.type = 'submit'
        submit.className = 'schedule-btn'
        submit.dataset.primary = 'true'
        submit.textContent = '创建'
        const cancel = document.createElement('button')
        cancel.type = 'button'
        cancel.className = 'schedule-btn'
        cancel.textContent = '取消'

        const actions = document.createElement('div')
        actions.className = 'schedule-actions'
        actions.append(submit, cancel)

        element.append(
          titleLabel, promptLabel, kindLabel, onceField, intervalField, timeField, daysField,
          notifyLabel, advanced, hint, actions,
        )

        const fillSessionsImpl = (): void => {
          session.replaceChildren()
          for (const item of sessions) {
            const option = document.createElement('option')
            option.value = item.id
            option.textContent = item.title || item.id.slice(0, 8)
            session.append(option)
          }
          if (currentSession && !sessions.some((item) => item.id === currentSession)) {
            const option = document.createElement('option')
            option.value = currentSession
            option.textContent = '当前会话'
            session.prepend(option)
          }
          if (currentSession) session.value = currentSession
        }
        fillSessions = fillSessionsImpl
        fillSessionsImpl()

        kind.addEventListener('change', renderForm)
        target.addEventListener('change', renderForm)
        useCron.addEventListener('change', renderForm)
        cancel.addEventListener('click', () => {
          formShown = false
          element.remove()
          form = undefined
        })
        element.addEventListener('submit', (event) => {
          event.preventDefault()
          void (async () => {
            const rule = kind.value
            const payload: Record<string, unknown> = {
              title: title.value,
              prompt: prompt.value,
              targetKind: target.value,
              notify: notify.checked,
            }
            if (target.value === 'session') payload.sessionId = session.value
            if (cwd.value.trim()) payload.cwd = cwd.value.trim()
            if (useCron.checked) {
              if (!cron.value.trim()) throw new Error('请填写 Cron 表达式')
              payload.kind = 'cron'
              payload.expression = cron.value.trim()
            } else if (rule === 'once') {
              payload.kind = 'after'
              payload.afterSeconds = Math.max(1, Math.round(Number(once.value))) * 60
            } else if (rule === 'interval') {
              payload.kind = 'every'
              payload.everySeconds = Math.max(60, Math.round(Number(interval.value) * 60))
            } else if (rule === 'daily') {
              payload.kind = 'daily'
              payload.time = time.value || '09:00'
            } else {
              const picked = [...days.querySelectorAll<HTMLInputElement>('input[name="weekday"]:checked')]
                .map((input) => Number(input.value))
              if (picked.length === 0) throw new Error('每周至少要选一天')
              payload.kind = 'weekly'
              payload.time = time.value || '09:00'
              payload.weekdays = picked
            }
            try {
              // 后台执行沿用当前界面选中的模型，避免退到默认适配器。
              const selection = bridge?.getLlmSelection
                ? await bridge.getLlmSelection().catch(() => null)
                : null
              if (selection?.provider) payload.provider = selection.provider
              if (selection?.model) payload.model = selection.model
              if (selection?.reasoning) payload.reasoning = selection.reasoning
              status.textContent = '创建中…'
              await invoke('create', payload)
              formShown = false
              element.remove()
              form = undefined
              await load(true)
            } catch (error) {
              status.textContent = `创建失败: ${error instanceof Error ? error.message : String(error)}`
            }
          })()
        })

        form = element
        return element
      }

      createButton.addEventListener('click', () => {
        if (formShown) {
          form?.remove()
          form = undefined
          formShown = false
          return
        }
        formShown = true
        const element = buildForm()
        root.append(element)
        void refreshSessions().then(() => {
          if (disposed || form !== element) return
          fillSessions?.()
          renderForm()
        })
        renderForm()
      })

      refresh.addEventListener('click', () => { void load() })

      const offOpened = context.events.on('session/opened', (payload) => {
        const id = (payload as { id?: unknown } | undefined)?.id
        if (typeof id === 'string') currentSession = id
      })
      const offWorkspace = context.events.on('workspace/changed', () => {
        currentSession = null
        void refreshSessions()
        void load(true)
      })

      void refreshSessions()
      void load()
      timer = setInterval(() => { if (!disposed) void load(true) }, POLL_MS)

      return () => {
        disposed = true
        if (timer !== undefined) clearInterval(timer)
        offOpened()
        offWorkspace()
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin

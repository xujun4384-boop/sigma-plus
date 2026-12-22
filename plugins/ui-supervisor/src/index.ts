import type { UiPluginDefinition } from '@sigma-plus/ui'

/**
 * 管家状态：在顶栏右侧放一个很小的状态指示。
 * 只是展示，不提供任何操作入口；数据通过 bridge 调用 supervisor.status。
 */

const STYLE = `
.sv-chip {
  display: inline-flex; align-items: center; gap: 5px;
  height: 22px; padding: 0 8px; border-radius: 999px;
  background: var(--surface-muted); color: var(--text-muted);
  font-size: 11px; line-height: 22px; white-space: nowrap;
  cursor: default; user-select: none;
}
.sv-dot {
  width: 7px; height: 7px; border-radius: 50%; background: #9aa0a6; flex: none;
}
.sv-chip[data-state="ok"] .sv-dot { background: #2ea121; }
.sv-chip[data-state="warn"] .sv-dot { background: #ef8f1c; }
.sv-chip[data-state="error"] .sv-dot { background: #e8463a; }
.sv-chip[data-state="running"] .sv-dot { background: var(--brand); animation: sv-pulse 1s ease-in-out infinite; }
.sv-label { font-variant-numeric: tabular-nums; max-width: 180px; overflow: hidden; text-overflow: ellipsis; }
@keyframes sv-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
.svp { display: flex; flex-direction: column; gap: 8px; min-height: 0; font-size: 12px; }
.svp-head { display: flex; align-items: center; gap: 6px; }
.svp-count { margin: 0; flex: 1; min-width: 0; color: var(--text-muted); font-size: 12px; }
.svp-badge {
  flex: none; padding: 0 6px; border-radius: 999px; font-size: 11px; line-height: 17px;
  background: var(--surface-muted); color: var(--text-muted);
}
.svp-badge[data-tone="warn"] { color: #ef8f1c; }
.svp-note { margin: 0; color: var(--text-muted); font-size: 11px; overflow-wrap: anywhere; }
.svp-error { margin: 0; color: #e8463a; font-size: 12px; overflow-wrap: anywhere; }
.svp-list { display: flex; flex-direction: column; gap: 6px; overflow: auto; min-height: 0; }
.svp-item {
  display: flex; flex-direction: column; gap: 3px; padding: 8px;
  border: 1px solid var(--border); border-radius: 6px; background: var(--surface);
}
.svp-item[data-first="true"] { border-color: var(--brand); }
.svp-time-row { display: flex; align-items: baseline; gap: 6px; min-width: 0; flex-wrap: wrap; }
.svp-time { font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--text); }
.svp-wait { font-size: 11px; color: var(--brand-text); white-space: nowrap; }
.svp-reason { color: var(--text); overflow-wrap: anywhere; }
.svp-target { color: var(--text-muted); font-size: 11px; overflow-wrap: anywhere; }
.svp-empty { color: var(--text-muted); padding: 6px 0; }
`

interface SupervisorActivity {
  kind?: 'inspection' | 'dialog' | string
  phase?: 'thinking' | 'calling-tool' | string
  detail?: string
  toolName?: string
  startedAt?: string
  updatedAt?: string
}

interface SupervisorFailure {
  at?: string
  kind?: 'inspection' | 'dialog' | 'channel' | string
  message?: string
}

interface PendingConfirmation {
  confirmationId?: string
  appId?: string
  appName?: string
  command?: string
  detail?: string
  createdAt?: string
}

interface PendingSessionConfirmation {
  confirmationId?: string
  kind?: 'question' | 'approval' | string
  sessionId?: string
  sessionTitle?: string
  workspace?: string
  approval?: { title?: string; detail?: string; reason?: string }
  createdAt?: string
}

interface PendingWakeUp {
  id?: string
  at?: string
  reason?: string
  workspace?: string
  sessionId?: string
  createdAt?: string
}

interface SupervisorStatus {
  enabled?: boolean
  running?: boolean
  paused?: boolean
  notificationsMuted?: boolean
  activity?: SupervisorActivity | null
  lastFailure?: SupervisorFailure | null
  pendingOperatorConfirmations?: PendingConfirmation[]
  pendingSessionConfirmations?: PendingSessionConfirmation[]
  dailyAt?: string
  nextRun?: string
  pendingWakeUps?: PendingWakeUp[]
  sessionId?: string
  channels?: string[]
  memoryCount?: number
  lastRun?: {
    at?: string
    ok?: boolean
    trigger?: string
    candidates?: number
    findings?: number
    highestSeverity?: string
    model?: { provider?: string; model?: string }
    summaryPreview?: string
    topWorkspaces?: string[]
    focus?: { workspace?: string; sessionId?: string }
    wakeUpsScheduled?: number
    error?: string
  } | null
  lastTopWorkspaces?: string[]
  topWorkspaces?: number
  usageWindowDays?: number
}

function pad(value: number): string {
  return String(Math.trunc(Math.abs(value))).padStart(2, '0')
}

/** 本地时区的绝对时间（中国即北京时间），用于 tooltip 里的精确时刻。 */
function formatLocal(iso: string | undefined): string {
  if (!iso) return '未知'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return iso
  const date = new Date(ts)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatRelative(iso: string | undefined): string {
  if (!iso) return '未知'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return iso
  const diffMs = Date.now() - ts
  if (diffMs < 60_000) return '刚刚'
  const minutes = Math.floor(diffMs / 60_000)
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  return `${Math.floor(hours / 24)} 天前`
}

/** 侧栏唤醒条目的倒计时（未来时间）。 */
function formatCountdown(iso: string | undefined): string {
  if (!iso) return ''
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ''
  const diffMs = ts - Date.now()
  if (diffMs <= 0) return '即将执行'
  const minutes = Math.ceil(diffMs / 60_000)
  if (minutes < 60) return `还有 ${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  const restMinutes = minutes % 60
  if (hours < 24) return restMinutes > 0 ? `还有 ${hours} 小时 ${restMinutes} 分钟` : `还有 ${hours} 小时`
  const days = Math.floor(hours / 24)
  const restHours = hours % 24
  return restHours > 0 ? `还有 ${days} 天 ${restHours} 小时` : `还有 ${days} 天`
}

function describeWakeTarget(item: PendingWakeUp): string {
  const parts: string[] = []
  if (item.workspace) parts.push(`工作区：${item.workspace}`)
  if (item.sessionId) parts.push(`会话：${item.sessionId}`)
  return parts.length > 0 ? parts.join(' · ') : '目标：全量 Top 工作区复核'
}

function describe(status: SupervisorStatus | undefined): { state: string; text: string; title: string } {
  if (!status) {
    return { state: 'idle', text: '管家', title: '管家状态未知' }
  }
  if (status.enabled === false) {
    return { state: 'idle', text: '管家已关闭', title: '管家已在配置中关闭' }
  }
  const activity = status.activity
  if (activity?.phase === 'calling-tool' || activity?.phase === 'thinking') {
    const isInspection = activity.kind === 'inspection'
    const kindLabel = isInspection ? '巡检' : '对话'
    const lines: string[] = []
    if (activity.phase === 'calling-tool') {
      lines.push(`管家正在调用工具：${activity.toolName ?? activity.detail ?? '未知工具'}`)
    } else {
      lines.push(isInspection ? '管家正在巡检思考中' : '管家正在思考')
    }
    if (activity.detail) lines.push(`详情：${activity.detail}`)
    lines.push(`类型：${kindLabel}`)
    if (activity.startedAt) lines.push(`开始：${formatLocal(activity.startedAt)}（${formatRelative(activity.startedAt)}）`)
    const text = activity.phase === 'calling-tool'
      ? `管家调用工具${activity.toolName ? `：${activity.toolName}` : ''}`
      : isInspection ? '管家巡检中' : '管家思考中'
    return { state: 'running', text, title: lines.join('\n') }
  }
  if (status.lastFailure) {
    const failure = status.lastFailure
    const kindLabel = failure.kind === 'inspection'
      ? '巡检'
      : failure.kind === 'dialog'
        ? '对话'
        : failure.kind === 'channel'
          ? '推送'
          : '运行'
    const lines = [
      `最近失败：${formatLocal(failure.at)}（${formatRelative(failure.at)}）`,
      `类型：${kindLabel}`,
      `原因：${failure.message ?? '未知错误'}`,
    ]
    return { state: 'error', text: `管家遇到${kindLabel}问题`, title: lines.join('\n') }
  }
  const operatorPending = status.pendingOperatorConfirmations ?? []
  const sessionPending = status.pendingSessionConfirmations ?? []
  const totalPending = operatorPending.length + sessionPending.length
  if (totalPending > 0) {
    const lines = [`等待用户确认 ${totalPending} 项：`]
    for (const item of operatorPending.slice(0, 3)) {
      lines.push(`  · Operator ${item.appName ?? item.appId ?? 'App'}：${item.command ?? '命令'}${item.createdAt ? `（${formatLocal(item.createdAt)}）` : ''}`)
    }
    for (const item of sessionPending.slice(0, 3)) {
      const target = item.sessionTitle ?? item.sessionId ?? '会话'
      const what = item.kind === 'question'
        ? '等待回答提问'
        : `等待确认审批${item.approval?.title ? `：${item.approval.title}` : ''}`
      lines.push(`  · 会话 ${target}：${what}${item.createdAt ? `（${formatLocal(item.createdAt)}）` : ''}`)
    }
    return { state: 'warn', text: `管家待确认 ${totalPending} 项`, title: lines.join('\n') }
  }
  if (status.running) {
    return { state: 'running', text: '管家巡检中', title: '管家正在执行巡检' }
  }
  const last = status.lastRun
  if (!last) {
    return {
      state: 'idle',
      text: '管家待巡检',
      title: `管家尚未执行巡检${status.nextRun ? `，计划 ${formatRelative(status.nextRun)}` : ''}`,
    }
  }
  const lines: string[] = []
  lines.push(`上次巡检：${formatLocal(last.at)}（${formatRelative(last.at)}，${last.trigger === 'manual' ? '手动' : last.trigger === 'self' ? '管家自主唤醒' : '每日定时'}）`)
  if (last.focus) {
    const target = last.focus.sessionId ?? last.focus.workspace ?? '未知目标'
    lines.push(`本次为定向复核：${target}`)
  }
  lines.push(`候选会话 ${last.candidates ?? 0} 个，发现 ${last.findings ?? 0} 项`)
  if (last.model?.provider || last.model?.model) lines.push(`模型：${last.model.provider ?? ''}/${last.model.model ?? ''}`)
  if (status.dailyAt) lines.push(`每日巡检：${status.dailyAt}`)
  if (status.nextRun) lines.push(`下次定时：${formatLocal(status.nextRun)}（${formatRelative(status.nextRun)}）`)
  const wakeUps = status.pendingWakeUps ?? []
  if (wakeUps.length > 0) {
    lines.push(`自主唤醒队列 ${wakeUps.length} 个：`)
    for (const item of wakeUps.slice(0, 3)) lines.push(`  · ${formatLocal(item.at)} ${item.reason ?? ''}`)
  }
  const top = status.lastTopWorkspaces ?? last.topWorkspaces
  if (top && top.length > 0) lines.push(`Top 工作区：${top.join('、')}`)
  if (status.channels?.length) lines.push(`推送通道：${status.channels.join('、')}`)
  if (status.memoryCount !== undefined) lines.push(`长期记忆 ${status.memoryCount} 条`)
  if (last.summaryPreview) lines.push(`摘要：${last.summaryPreview}`)

  if (last.ok === false) {
    lines.unshift(`上次巡检失败：${last.error ?? '未知错误'}`)
    return { state: 'error', text: '管家遇到巡检问题', title: lines.join('\n') }
  }
  if ((last.findings ?? 0) > 0) {
    const severity = last.highestSeverity
    const state = severity === 'error' ? 'error' : 'warn'
    return {
      state,
      text: `管家 ${last.findings} 项`,
      title: lines.join('\n'),
    }
  }
  return { state: 'ok', text: '管家正常', title: lines.join('\n') }
}

const plugin: UiPluginDefinition = {
  id: 'ui-supervisor',
  name: '管家状态',
  contributions: [{
    id: 'supervisor.status',
    slot: 'topbar.right',
    order: 1,
    chrome: 'none',
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      mount.replaceChildren()

      const chip = document.createElement('span')
      chip.className = 'sv-chip'
      chip.dataset.state = 'idle'
      const dot = document.createElement('span')
      dot.className = 'sv-dot'
      const label = document.createElement('span')
      label.className = 'sv-label'
      label.textContent = '管家'
      chip.append(dot, label)
      mount.append(chip)

      let disposed = false
      let inFlight = false

      const refresh = async (): Promise<void> => {
        if (disposed || inFlight) return
        const bridge = context.bridge
        if (!bridge?.invokePlugin) return
        inFlight = true
        try {
          const status = await bridge.invokePlugin('supervisor', 'status', {}) as SupervisorStatus | undefined
          if (disposed) return
          const view = describe(status)
          chip.dataset.state = view.state
          label.textContent = view.text
          chip.title = view.title
        } catch (error) {
          if (disposed) return
          chip.dataset.state = 'error'
          label.textContent = '管家状态异常'
          chip.title = `管家状态读取失败：${error instanceof Error ? error.message : String(error)}`
        } finally {
          inFlight = false
        }
      }

      void refresh()
      const timer = window.setInterval(() => { void refresh() }, 1_000)

      return () => {
        disposed = true
        window.clearInterval(timer)
        removeStyle()
        chip.remove()
      }
    },
  }, {
    id: 'supervisor.wakeups',
    slot: 'files',
    title: '管家',
    order: 65,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)

      const root = document.createElement('div')
      root.className = 'svp'
      const head = document.createElement('div')
      head.className = 'svp-head'
      const count = document.createElement('span')
      count.className = 'svp-count'
      count.textContent = '读取中…'
      const badge = document.createElement('span')
      badge.className = 'svp-badge'
      badge.hidden = true
      head.append(count, badge)
      const note = document.createElement('div')
      note.className = 'svp-note'
      note.hidden = true
      const errorLine = document.createElement('div')
      errorLine.className = 'svp-error'
      errorLine.hidden = true
      const list = document.createElement('div')
      list.className = 'svp-list'
      root.append(head, note, errorLine, list)
      mount.replaceChildren(root)

      let disposed = false
      let inFlight = false

      const renderStatus = (status: SupervisorStatus | undefined): void => {
        errorLine.hidden = true
        errorLine.textContent = ''
        const wakeUps = (status?.pendingWakeUps ?? [])
          .filter((item) => typeof item.at === 'string' && item.at.trim() !== '')
          .sort((left, right) => {
            const leftTs = Date.parse(left.at ?? '')
            const rightTs = Date.parse(right.at ?? '')
            if (Number.isFinite(leftTs) && Number.isFinite(rightTs)) return leftTs - rightTs
            return (left.at ?? '').localeCompare(right.at ?? '')
          })
        const paused = status?.paused === true
        const disabled = status?.enabled === false
        const muted = status?.notificationsMuted === true

        count.textContent = wakeUps.length === 0
          ? '当前没有待执行唤醒'
          : `待执行唤醒 ${wakeUps.length} 个`

        const badgeText = disabled ? '已关闭' : paused ? '已暂停' : muted ? '静默' : ''
        badge.hidden = badgeText === ''
        badge.textContent = badgeText
        badge.dataset.tone = paused ? 'warn' : 'normal'

        const notes: string[] = []
        if (disabled) notes.push('管家已在配置中关闭，以下唤醒不会自动执行。')
        if (paused) notes.push('自动调度已暂停，恢复后才会执行以下唤醒。')
        if (muted) notes.push('静默模式：不会推送巡检消息，调度仍照常运行。')
        note.hidden = notes.length === 0
        note.textContent = notes.join(' ')

        list.replaceChildren()
        if (wakeUps.length === 0) {
          const empty = document.createElement('div')
          empty.className = 'svp-empty'
          empty.textContent = '当前没有待执行的自主唤醒。'
          list.append(empty)
          return
        }
        wakeUps.forEach((item, index) => {
          const row = document.createElement('div')
          row.className = 'svp-item'
          row.dataset.first = index === 0 ? 'true' : 'false'
          if (item.id) row.dataset.wakeupId = item.id

          const timeRow = document.createElement('div')
          timeRow.className = 'svp-time-row'
          const time = document.createElement('span')
          time.className = 'svp-time'
          time.textContent = formatLocal(item.at)
          timeRow.append(time)
          const wait = formatCountdown(item.at)
          if (wait) {
            const waitElement = document.createElement('span')
            waitElement.className = 'svp-wait'
            waitElement.textContent = wait
            timeRow.append(waitElement)
          }

          const reason = document.createElement('div')
          reason.className = 'svp-reason'
          reason.textContent = item.reason?.trim() || '（未填写原因）'

          const target = document.createElement('div')
          target.className = 'svp-target'
          target.textContent = describeWakeTarget(item)

          row.append(timeRow, reason, target)
          list.append(row)
        })
      }

      const refresh = async (): Promise<void> => {
        if (disposed || inFlight) return
        const bridge = context.bridge
        if (!bridge?.invokePlugin) {
          count.textContent = '浏览器预览模式：未连接内核'
          return
        }
        inFlight = true
        try {
          const status = await bridge.invokePlugin('supervisor', 'status', {}) as SupervisorStatus | undefined
          if (disposed) return
          renderStatus(status)
        } catch (error) {
          if (disposed) return
          errorLine.hidden = false
          errorLine.textContent = `读取管家状态失败：${error instanceof Error ? error.message : String(error)}`
        } finally {
          inFlight = false
        }
      }

      void refresh()
      const timer = window.setInterval(() => { void refresh() }, 2_000)

      return () => {
        disposed = true
        window.clearInterval(timer)
        removeStyle()
        root.remove()
      }
    },
  }],
}

export default plugin

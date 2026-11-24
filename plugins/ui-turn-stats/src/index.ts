import type { UiPluginDefinition } from '@sigma-plus/ui'

/**
 * 每轮对话结束后的统计标签：耗时、token、输出速度、上下文占用环。
 * 数据由 ui-chat 通过 `chat/turn/finished` 事件给到（含本轮最后的 usage 与模型窗口）。
 */
const STYLE = `
.ts-chrome { display: none; }
.ts-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--surface-muted);
  color: var(--text-muted);
  font-size: 11px;
  line-height: 22px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ts-badge-icon { display: inline-flex; align-items: center; justify-content: center; width: 12px; height: 12px; }
.ts-ring {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 9px 0 5px;
  border-radius: 999px;
  background: var(--surface-muted);
}
.ts-ring svg { transform: rotate(-90deg); flex: none; }
.ts-ring-bg { fill: none; stroke: var(--border); stroke-width: 2.4; }
.ts-ring-fg { fill: none; stroke-width: 2.4; stroke-linecap: round; transition: stroke-dashoffset .3s ease, stroke .3s ease; }
.ts-ring-text { font-size: 11px; color: var(--text-muted); font-variant-numeric: tabular-nums; line-height: 22px; }
`

interface TurnUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

interface TurnStatsPayload {
  element?: HTMLElement
  calls?: number
  durationMs?: number
  usage?: TurnUsage
  model?: { id?: string; provider?: string; contextWindow?: number }
}

/** 1.2k / 12.3k / 1.2M：标签里只保留一位小数。 */
function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`
  return String(Math.round(value))
}

function formatDuration(ms: number): string {
  const seconds = ms / 1000
  if (seconds < 1) return `${Math.max(1, Math.round(ms))}ms`
  if (seconds < 10) return `${seconds.toFixed(1)}s`
  return `${Math.round(seconds)}s`
}

/** 与副本一致：<60% 正常，60~85% 提醒，>=85% 危险。 */
function ringColor(percent: number): string {
  if (percent >= 85) return '#ef5350'
  if (percent >= 60) return '#f0a94c'
  return 'var(--brand)'
}

const CLOCK_ICON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
  + ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 1.8"/></svg>'

function badge(text: string, title: string, icon?: string): HTMLElement {
  const element = document.createElement('span')
  element.className = 'ts-badge'
  element.title = title
  if (icon) {
    const wrap = document.createElement('span')
    wrap.className = 'ts-badge-icon'
    wrap.innerHTML = icon
    element.append(wrap)
  }
  const label = document.createElement('span')
  label.textContent = text
  element.append(label)
  return element
}

/** 环形上下文占用：半径 5.2，周长用于计算 dashoffset。 */
function ring(percent: number, title: string): HTMLElement {
  const size = 14
  const radius = 5.2
  const circumference = 2 * Math.PI * radius
  const clamped = Math.max(0, Math.min(100, percent))
  const wrap = document.createElement('span')
  wrap.className = 'ts-ring'
  wrap.title = title
  wrap.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 14 14" aria-hidden="true">`
    + `<circle class="ts-ring-bg" cx="7" cy="7" r="${radius}"/>`
    + `<circle class="ts-ring-fg" cx="7" cy="7" r="${radius}" stroke="${ringColor(clamped)}"`
    + ` stroke-dasharray="${circumference.toFixed(2)}" stroke-dashoffset="${(circumference * (1 - clamped / 100)).toFixed(2)}"/>`
    + '</svg>'
  const text = document.createElement('span')
  text.className = 'ts-ring-text'
  text.textContent = `${Math.round(clamped)}%`
  wrap.append(text)
  return wrap
}

function renderStats(payload: TurnStatsPayload): void {
  const target = payload.element
  if (!target) return
  // footer 是共享容器：只清理自己上次渲染的节点，别把其它插件的标签一起抹掉。
  for (const node of target.querySelectorAll(':scope > .ts-badge, :scope > .ts-ring')) node.remove()

  const usage = payload.usage ?? {}
  const promptTokens = (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
  const outputTokens = usage.outputTokens ?? 0
  const totalTokens = promptTokens + outputTokens
  const durationMs = payload.durationMs ?? 0

  if (durationMs > 0) {
    target.append(badge(formatDuration(durationMs), `本轮耗时 ${formatDuration(durationMs)}`, CLOCK_ICON))
  }

  if (totalTokens > 0) {
    const parts = [
      promptTokens > 0 ? `↑${formatTokens(promptTokens)}` : '',
      outputTokens > 0 ? `↓${formatTokens(outputTokens)}` : '',
    ].filter(Boolean)
    const detail = [
      `输入 ${formatTokens(promptTokens)}`,
      usage.cacheReadTokens ? `缓存命中 ${formatTokens(usage.cacheReadTokens)}` : '',
      usage.cacheWriteTokens ? `缓存写入 ${formatTokens(usage.cacheWriteTokens)}` : '',
      `输出 ${formatTokens(outputTokens)}`,
      usage.reasoningTokens ? `思考 ${formatTokens(usage.reasoningTokens)}` : '',
    ].filter(Boolean).join(' · ')
    target.append(badge(parts.join(' ') || formatTokens(totalTokens), detail))
  }

  const seconds = durationMs / 1000
  if (outputTokens > 0 && seconds >= 0.3) {
    const speed = Math.round(outputTokens / seconds)
    target.append(badge(`${speed} tok/s`, `输出速度 ${speed} tokens/s`))
  }

  const window = payload.model?.contextWindow
  if (window && window > 0 && totalTokens > 0) {
    const percent = (totalTokens / window) * 100
    target.append(ring(
      percent,
      `上下文 ${formatTokens(totalTokens)} / ${formatTokens(window)}（${percent.toFixed(1)}%）`
        + (payload.model?.id ? `\n模型 ${payload.model.id}` : ''),
    ))
  }
}

const plugin: UiPluginDefinition = {
  id: 'ui-turn-stats',
  name: '回合统计',
  contributions: [{
    // 没有独立面板：作为 chrome-less 贡献挂到顶栏容器里，只负责订阅事件与注入样式。
    id: 'turn-stats.chrome',
    slot: 'topbar',
    order: 200,
    chrome: 'none',
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      mount.classList.add('ts-chrome')
      mount.replaceChildren()
      const off = context.events.on<TurnStatsPayload>('chat/turn/finished', (payload) => {
        if (!payload?.element) return
        renderStats(payload)
      })
      return () => {
        off()
        removeStyle()
        mount.classList.remove('ts-chrome')
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin

import type { UiPluginDefinition } from '@sigma-plus/ui'

/**
 * 右侧栏的厂商用量面板：只负责展示，所有厂商差异都在 `provider-usage` 的配置里。
 * 因此新增服务商不需要改这里，也不需要在代码里认识任何厂商名字。
 */

interface UsageMeter {
  label: string
  kind: 'amount' | 'quota'
  amount?: number
  currency?: string
  used?: number
  limit?: number
  percentOnly?: boolean
  resetAt?: string
}

interface UsageResult {
  id: string
  label: string
  ok: boolean
  error?: string
  missingKey?: boolean
  meters: UsageMeter[]
}

interface UsageSnapshot {
  items: UsageResult[]
  fetchedAt: string
}

/** 自动刷新间隔：余额变化不快，5 分钟足够，避免给接口添压力。 */
const AUTO_REFRESH_MS = 5 * 60 * 1000

const STYLE = `
.us { flex:1; min-height:0; display:flex; flex-direction:column; gap:8px; font-size:12px; }
.us-head { display:flex; align-items:center; gap:6px; color:var(--text-muted); }
.us-time { margin-left:auto; font-size:11px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.us-btn {
  background:none; border:1px solid var(--border); border-radius:6px; color:var(--text-muted);
  font:inherit; font-size:11px; padding:1px 8px; cursor:pointer; white-space:nowrap;
}
.us-btn:hover { color:var(--brand-text); border-color:var(--brand); }
.us-btn:disabled { opacity:.5; cursor:default; }
.us-list { display:flex; flex-direction:column; gap:8px; overflow:auto; min-height:0; }
.us-card { border:1px solid var(--border); border-radius:8px; padding:8px; background:var(--surface-muted); }
.us-card-head { display:flex; align-items:baseline; gap:6px; margin-bottom:6px; }
.us-name { color:var(--text); font-weight:600; }
.us-amount { margin-left:auto; color:var(--text); font-size:14px; font-variant-numeric:tabular-nums; }
.us-amount-row { display:flex; align-items:baseline; gap:6px; }
.us-meter + .us-meter { margin-top:6px; }
.us-meter-head { display:flex; align-items:center; gap:6px; color:var(--text-muted); font-size:11px; }
.us-meter-label { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.us-meter-value { margin-left:auto; font-variant-numeric:tabular-nums; }
.us-track { height:4px; margin-top:3px; border-radius:99px; background:var(--border); overflow:hidden; }
.us-fill { height:100%; width:0; border-radius:99px; background:var(--brand); transition:width .2s ease; }
.us-fill.warn { background:#e6a23c; }
.us-fill.crit { background:#e8463a; }
.us-reset { margin-top:2px; color:var(--text-muted); font-size:11px; }
.us-error { color:#ef5350; }
.us-muted { color:var(--text-muted); }
.us-empty { color:var(--text-muted); line-height:1.6; }
`

function formatAmount(amount: number, currency?: string): string {
  const text = Math.abs(amount) >= 100 ? amount.toFixed(0) : amount.toFixed(2)
  if (!currency) return text
  return currency.toUpperCase() === 'CNY' ? `¥${text}` : `${currency} ${text}`
}

/** 「2h 15min 后重置」这类相对时间；已过期就说即将重置。 */
function formatResetIn(resetAt?: string): string {
  if (!resetAt) return ''
  const diff = Date.parse(resetAt) - Date.now()
  if (!Number.isFinite(diff)) return ''
  if (diff <= 0) return '即将重置'
  const days = Math.floor(diff / 86400000)
  const hours = Math.floor((diff % 86400000) / 3600000)
  const minutes = Math.floor((diff % 3600000) / 60000)
  const parts: string[] = []
  if (days > 0) parts.push(`${days}d`)
  if (hours > 0) parts.push(`${hours}h`)
  if (minutes > 0) parts.push(`${minutes}min`)
  return `${parts.join(' ') || '1min'}后重置`
}

const plugin: UiPluginDefinition = {
  id: 'ui-usage',
  name: '厂商用量',
  contributions: [{
    id: 'usage.panel',
    slot: 'files',
    title: '用量',
    order: 70,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      const bridge = context.bridge

      const root = document.createElement('div')
      root.className = 'us'
      const head = document.createElement('div')
      head.className = 'us-head'
      const refresh = document.createElement('button')
      refresh.type = 'button'
      refresh.className = 'us-btn us-refresh'
      refresh.textContent = '刷新'
      const time = document.createElement('span')
      time.className = 'us-time'
      head.append(refresh, time)
      const list = document.createElement('div')
      list.className = 'us-list'
      root.append(head, list)
      mount.append(root)

      let disposed = false
      let loading = false
      let timer: number | undefined

      const setStatus = (text: string): void => {
        time.textContent = text
      }

      const renderCard = (item: UsageResult): HTMLElement => {
        const card = document.createElement('div')
        card.className = 'us-card'
        const headEl = document.createElement('div')
        headEl.className = 'us-card-head'
        const name = document.createElement('span')
        name.className = 'us-name'
        name.textContent = item.label
        headEl.append(name)

        if (!item.ok) {
          const note = document.createElement('span')
          note.className = item.missingKey ? 'us-muted' : 'us-error'
          note.textContent = item.error ?? '查询失败'
          if (item.missingKey) note.style.marginLeft = 'auto'
          card.append(headEl, note)
          return card
        }

        // 余额类一行一条（多币种时能看出币种），配额类逐条画进度条。
        card.append(headEl)

        for (const meter of item.meters) {
          if (meter.kind === 'amount' && meter.amount !== undefined) {
            const row = document.createElement('div')
            row.className = 'us-meter us-amount-row'
            const label = document.createElement('span')
            label.className = 'us-meter-label'
            label.textContent = meter.label
            const amount = document.createElement('span')
            amount.className = 'us-amount'
            amount.textContent = formatAmount(meter.amount, meter.currency)
            row.append(label, amount)
            card.append(row)
            continue
          }
          if (meter.kind !== 'quota') continue
          const box = document.createElement('div')
          box.className = 'us-meter'
          const line = document.createElement('div')
          line.className = 'us-meter-head'
          const label = document.createElement('span')
          label.className = 'us-meter-label'
          label.textContent = meter.label
          line.append(label)

          const limit = meter.limit ?? 0
          const used = meter.used ?? 0
          const percent = limit > 0 ? Math.min(100, Math.max(0, (used / limit) * 100)) : 0
          // 只有百分比的读数没有真实计数，别把换算用的 100 当成配额展示。
          const remaining = !meter.percentOnly && limit > 0
            ? Math.max(0, limit - used)
            : undefined
          const value = document.createElement('span')
          value.className = 'us-meter-value'
          // 主读数统一给「已用百分比」，具体计数放在下面一行，避免两种口径混在一起。
          value.textContent = `已用 ${Math.round(percent)}%`
          line.append(value)
          box.append(line)

          const track = document.createElement('div')
          track.className = 'us-track'
          const fill = document.createElement('div')
          fill.className = `us-fill${percent >= 80 ? ' crit' : percent >= 50 ? ' warn' : ''}`
          fill.style.width = `${percent}%`
          track.append(fill)
          box.append(track)

          const notes = [
            remaining === undefined ? '' : `剩余 ${Math.round(remaining)}/${Math.round(limit)}`,
            formatResetIn(meter.resetAt),
          ].filter(Boolean)
          if (notes.length > 0) {
            const resetEl = document.createElement('div')
            resetEl.className = 'us-reset'
            resetEl.textContent = notes.join(' · ')
            box.append(resetEl)
          }
          card.append(box)
        }
        return card
      }

      const render = (snapshot: UsageSnapshot): void => {
        list.replaceChildren()
        if (snapshot.items.length === 0) {
          const empty = document.createElement('div')
          empty.className = 'us-empty'
          empty.textContent = '还没有配置厂商用量。在 设置 → 插件 → 厂商用量 里添加服务商与读数规则。'
          list.append(empty)
          return
        }
        for (const item of snapshot.items) list.append(renderCard(item))
      }

      const load = async (force: boolean): Promise<void> => {
        if (loading || disposed) return
        if (!bridge?.invokePlugin) {
          setStatus('当前宿主不支持插件调用')
          return
        }
        loading = true
        refresh.disabled = true
        setStatus('查询中…')
        try {
          const snapshot = await bridge.invokePlugin('provider-usage', 'query', { refresh: force }) as UsageSnapshot | undefined
          if (disposed || !snapshot) return
          render(snapshot)
          const at = new Date(snapshot.fetchedAt)
          setStatus(Number.isNaN(at.getTime())
            ? ''
            : `更新于 ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`)
        } catch (error) {
          if (disposed) return
          setStatus(error instanceof Error ? error.message : '查询失败')
        } finally {
          loading = false
          refresh.disabled = false
        }
      }

      refresh.addEventListener('click', () => { void load(true) })
      void load(false)
      timer = window.setInterval(() => { void load(false) }, AUTO_REFRESH_MS)

      return () => {
        disposed = true
        if (timer !== undefined) window.clearInterval(timer)
        removeStyle()
        root.remove()
      }
    },
  }],
}

export default plugin

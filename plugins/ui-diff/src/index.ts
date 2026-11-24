import type { UiPluginDefinition } from '@sigma-plus/ui'
import { collapseLocalDiff, localDiffRows } from './local-diff.ts'

/**
 * 本地 Diff：以当前会话首次 edit/write 前的文件快照为基准，
 * 对比磁盘上的最新内容，不读取也不依赖 Git。
 */

const STYLE = `
.df-chrome { display: none; }
.df { flex:1; min-height:0; display:flex; flex-direction:column; background:#1e1e1e; color:#d4d4d4; font:12.5px/20px "JetBrains Mono",ui-monospace,Consolas,monospace; }
.df-head { flex:none; display:flex; align-items:center; gap:10px; min-height:34px; padding:0 12px; border-bottom:1px solid #333; background:var(--surface-muted); font-family:"SF Pro Text","PingFang SC",system-ui,sans-serif; font-size:12px; }
.df-name { flex:none; color:var(--text); font-weight:500; }
.df-path { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--text-muted); font-size:11.5px; }
.df-stats { flex:none; display:flex; gap:8px; font-variant-numeric:tabular-nums; }
.df-add-count { color:#3fb950; }
.df-del-count { color:#f85149; }
.df-btn { flex:none; padding:2px 10px; border:1px solid var(--border); border-radius:4px; background:transparent; color:var(--text); font:inherit; font-size:11px; cursor:pointer; }
.df-btn:hover { border-color:var(--brand); color:var(--brand-text); }
.df-note { flex:none; padding:6px 12px; color:#d7ba7d; border-bottom:1px solid #333; font-family:"SF Pro Text","PingFang SC",system-ui,sans-serif; font-size:11.5px; }
.df-body { flex:1; min-height:0; overflow:auto; padding:6px 0; }
.df-line { display:flex; min-width:max-content; white-space:pre; }
.df-num { flex:none; width:44px; padding-right:10px; text-align:right; color:#5a5a5a; user-select:none; }
.df-sign { flex:none; width:18px; text-align:center; color:#6b6b6b; user-select:none; }
.df-text { flex:1; padding-right:16px; }
.df-line.add { background:rgba(46,160,67,.14); }
.df-line.add .df-sign,.df-line.add .df-text { color:#b5cea8; }
.df-line.del { background:rgba(248,81,73,.14); }
.df-line.del .df-sign,.df-line.del .df-text { color:#f48771; }
.df-line.hunk { color:#569cd6; background:rgba(86,156,214,.08); }
.df-empty { flex:1; display:flex; align-items:center; justify-content:center; padding:24px; color:#9aa0a6; font-family:"SF Pro Text","PingFang SC",system-ui,sans-serif; font-size:13px; text-align:center; white-space:pre-wrap; }
`

interface Snapshot {
  content?: string
  ref?: string
}

function basenameOf(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).pop() ?? path
}

const plugin: UiPluginDefinition = {
  id: 'ui-diff',
  name: '本地 Diff',
  contributions: [{
    id: 'diff.chrome',
    slot: 'topbar',
    order: 210,
    chrome: 'none',
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      mount.classList.add('df-chrome')
      mount.replaceChildren()
      const bridge = context.bridge

      const renderDiff = (container: HTMLElement, path: string, sessionId: string): (() => void) => {
        let stopped = false

        const empty = (text: string): void => {
          if (stopped) return
          const node = document.createElement('div')
          node.className = 'df-empty'
          node.textContent = text
          container.replaceChildren(node)
        }

        const paint = (before: string, after: string): void => {
          if (stopped) return
          if (before === after) {
            empty('文件与首次修改前的快照一致')
            return
          }
          const rows = collapseLocalDiff(localDiffRows(before, after))
          let added = 0
          let removed = 0
          for (const row of rows) {
            if (row.kind === 'add') added += 1
            if (row.kind === 'del') removed += 1
          }

          const root = document.createElement('div')
          root.className = 'df'
          const head = document.createElement('div')
          head.className = 'df-head'
          const name = document.createElement('span')
          name.className = 'df-name'
          name.textContent = basenameOf(path)
          const pathLabel = document.createElement('span')
          pathLabel.className = 'df-path'
          pathLabel.textContent = path
          pathLabel.title = path
          const stats = document.createElement('span')
          stats.className = 'df-stats'
          const addedLabel = document.createElement('span')
          addedLabel.className = 'df-add-count'
          addedLabel.textContent = `+${added}`
          const removedLabel = document.createElement('span')
          removedLabel.className = 'df-del-count'
          removedLabel.textContent = `-${removed}`
          stats.append(addedLabel, removedLabel)
          const openFile = document.createElement('button')
          openFile.type = 'button'
          openFile.className = 'df-btn'
          openFile.textContent = '打开文件'
          openFile.addEventListener('click', () => {
            context.events.emit('file/open', { path })
          })
          const refresh = document.createElement('button')
          refresh.type = 'button'
          refresh.className = 'df-btn'
          refresh.textContent = '刷新'
          refresh.addEventListener('click', () => { void load() })
          head.append(name, pathLabel, stats, openFile, refresh)

          const note = document.createElement('div')
          note.className = 'df-note'
          note.textContent = '基准：本会话首次修改前的文件快照 → 当前磁盘内容（不依赖 Git）'

          const body = document.createElement('div')
          body.className = 'df-body'
          const fragment = document.createDocumentFragment()
          for (const row of rows) {
            const line = document.createElement('div')
            line.className = `df-line ${row.kind}`
            const oldNo = document.createElement('span')
            oldNo.className = 'df-num'
            oldNo.textContent = row.oldNo
            const newNo = document.createElement('span')
            newNo.className = 'df-num'
            newNo.textContent = row.newNo
            const sign = document.createElement('span')
            sign.className = 'df-sign'
            sign.textContent = row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ''
            const text = document.createElement('span')
            text.className = 'df-text'
            text.textContent = row.text
            line.append(oldNo, newNo, sign, text)
            fragment.append(line)
          }
          body.append(fragment)
          root.append(head, note, body)
          container.replaceChildren(root)
        }

        const load = async (): Promise<void> => {
          const loading = document.createElement('div')
          loading.className = 'df-empty'
          loading.textContent = `读取本地差异… ${basenameOf(path)}`
          container.replaceChildren(loading)
          if (!bridge?.readFile) {
            empty('当前宿主不支持读取本地文件')
            return
          }
          try {
            if (!sessionId) {
              empty('当前没有活动会话，无法定位修改前快照')
              return
            }
            const snapshot = await bridge.invokePlugin('tool-fs', 'snapshot', { sessionId, path }) as Snapshot | undefined
            if (stopped) return
            if (!snapshot || typeof snapshot.content !== 'string') {
              empty('这个会话还没有该文件的修改前快照。\n只有在本会话中通过 edit / write 修改过的文件才能查看本地 Diff。')
              return
            }
            const file = await bridge.readFile(path)
            if (stopped) return
            paint(snapshot.content, file.content)
          } catch (error) {
            if (!stopped) empty(error instanceof Error ? error.message : String(error))
          }
        }

        void load()
        return () => { stopped = true }
      }

      const off = context.events.on<{ path?: unknown; sessionId?: unknown }>('preview/diff', (payload) => {
        const path = payload?.path
        if (typeof path !== 'string' || path === '') return
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : ''
        context.events.emit('preview/view', {
          id: `diff:${path}`,
          title: `Diff · ${basenameOf(path)}`,
          render: (container: HTMLElement) => renderDiff(container, path, sessionId),
        })
      })

      return () => {
        off()
        removeStyle()
        mount.classList.remove('df-chrome')
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin

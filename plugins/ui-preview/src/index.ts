import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import css from 'highlight.js/lib/languages/css'
import diff from 'highlight.js/lib/languages/diff'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import dos from 'highlight.js/lib/languages/dos'
import go from 'highlight.js/lib/languages/go'
import ini from 'highlight.js/lib/languages/ini'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import kotlin from 'highlight.js/lib/languages/kotlin'
import lua from 'highlight.js/lib/languages/lua'
import markdown from 'highlight.js/lib/languages/markdown'
import php from 'highlight.js/lib/languages/php'
import powershell from 'highlight.js/lib/languages/powershell'
import python from 'highlight.js/lib/languages/python'
import ruby from 'highlight.js/lib/languages/ruby'
import rust from 'highlight.js/lib/languages/rust'
import sql from 'highlight.js/lib/languages/sql'
import swift from 'highlight.js/lib/languages/swift'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
import * as monaco from 'monaco-editor'
// CSS 通过 esbuild 的 text loader 内联，运行时插到 <head>
// 用相对路径绕过 monaco-editor 的 exports 映射（只暴露 .js）
import monacoCss from '../../../node_modules/monaco-editor/min/vs/editor/editor.main.css'
import type { UiPluginDefinition } from '@sigma-plus/ui'

// highlight.js 注册：用于代码预览（非编辑模式）
hljs.registerLanguage('bash', bash)
hljs.registerLanguage('c', c)
hljs.registerLanguage('cpp', cpp)
hljs.registerLanguage('csharp', csharp)
hljs.registerLanguage('css', css)
hljs.registerLanguage('diff', diff)
hljs.registerLanguage('dockerfile', dockerfile)
hljs.registerLanguage('dos', dos)
hljs.registerLanguage('go', go)
hljs.registerLanguage('ini', ini)
hljs.registerLanguage('java', java)
hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('json', json)
hljs.registerLanguage('kotlin', kotlin)
hljs.registerLanguage('lua', lua)
hljs.registerLanguage('markdown', markdown)
hljs.registerLanguage('php', php)
hljs.registerLanguage('powershell', powershell)
hljs.registerLanguage('python', python)
hljs.registerLanguage('ruby', ruby)
hljs.registerLanguage('rust', rust)
hljs.registerLanguage('sql', sql)
hljs.registerLanguage('swift', swift)
hljs.registerLanguage('typescript', typescript)
hljs.registerLanguage('xml', xml)
hljs.registerLanguage('yaml', yaml)

// Monaco worker：编辑器主 worker 用 inline blob 兜底；语法/TS worker 关闭（预览场景用不上）
window.MonacoEnvironment = {
  getWorkerUrl: () => URL.createObjectURL(new Blob(['self.onmessage=()=>{}'], { type: 'text/javascript' })),
}

// 注入 Monaco 的 CSS（只注入一次）
if (!document.getElementById('pv-monaco-css')) {
  const style = document.createElement('style')
  style.id = 'pv-monaco-css'
  style.textContent = monacoCss
  document.head.append(style)
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  json: 'json', py: 'python', md: 'markdown', markdown: 'markdown',
  css: 'css', html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', vue: 'xml',
  sh: 'bash', bash: 'bash', zsh: 'bash', yml: 'yaml', yaml: 'yaml',
  java: 'java', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp',
  cs: 'csharp', go: 'go', rs: 'rust', rb: 'ruby', php: 'php', sql: 'sql',
  ps1: 'powershell', bat: 'dos', cmd: 'dos', toml: 'ini', ini: 'ini', cfg: 'ini',
  kt: 'kotlin', kts: 'kotlin', swift: 'swift', lua: 'lua',
  diff: 'diff', patch: 'diff', dockerfile: 'dockerfile',
}

const MONACO_LANGUAGE: Record<string, string> = {
  javascript: 'javascript', typescript: 'typescript', json: 'json',
  python: 'python', markdown: 'markdown', css: 'css', xml: 'html',
  bash: 'shell', yaml: 'yaml',
  java: 'java', c: 'cpp', cpp: 'cpp', csharp: 'csharp', go: 'go',
  rust: 'rust', ruby: 'ruby', php: 'php', sql: 'sql', powershell: 'powershell',
  dos: 'bat', ini: 'ini', kotlin: 'kotlin', lua: 'lua', swift: 'swift',
  dockerfile: 'dockerfile',
}

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'])
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv', 'avi', 'wmv', 'flv'])
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'wma', 'aif', 'aiff'])
const TEXT_LIKE_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'json', 'py', 'js', 'mjs', 'cjs', 'jsx',
  'ts', 'tsx', 'mts', 'cts', 'css', 'html', 'htm', 'xml', 'svg',
  'sh', 'bash', 'zsh', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'log',
  'java', 'c', 'h', 'cpp', 'cc', 'hpp', 'cs', 'go', 'rs', 'rb',
  'php', 'sql', 'vue', 'ps1', 'bat', 'cmd',
  'kt', 'kts', 'swift', 'lua', 'diff', 'patch', 'dockerfile',
])

const REPLACE_WINDOW_MS = 5 * 60 * 1000

interface Tab {
  path: string
  name: string
  extension: string
  /** 插件自定义视图：由其它插件提供渲染，预览只负责开 tab 与生命周期。 */
  view?: UiPreviewView
}

/** 其它 UI 插件通过 `preview/view` 事件交给预览面板的自定义视图。 */
export interface UiPreviewView {
  /** 同一个 id 复用同一个 tab。 */
  id: string
  title: string
  /** true 时只在标签栏挂一个后台标签，不抢当前预览焦点。 */
  background?: boolean
  render(container: HTMLElement): void | (() => void)
}

const STYLE = `
.pv { flex:1; min-height:0; display:flex; flex-direction:column; background:var(--surface); }
.pv-tab-bar { display:flex; align-items:center; gap:0; background:var(--surface-muted); border-bottom:1px solid var(--border); overflow-x:auto; flex-shrink:0; min-height:34px; }
.pv-tab { display:flex; align-items:center; gap:6px; padding:6px 10px 5px; font-size:12px; color:var(--text-muted); cursor:pointer; border-right:1px solid var(--border); white-space:nowrap; max-width:180px; user-select:none; flex-shrink:0; }
.pv-tab:hover { color:var(--text); }
.pv-tab.active { background:var(--surface); color:var(--text); border-bottom:2px solid var(--brand); padding-bottom:3px; }
.pv-tab-name { overflow:hidden; text-overflow:ellipsis; }
.pv-tab-close { display:flex; align-items:center; justify-content:center; width:18px; height:18px; border:none; border-radius:4px; background:transparent; color:var(--text-muted); cursor:pointer; font-size:14px; padding:0; }
.pv-tab-close:hover { background:rgba(239,83,80,.2); color:#ef5350; }
.pv-body { flex:1; min-height:0; display:flex; flex-direction:column; position:relative; }
.pv-empty { flex:1; display:flex; align-items:center; justify-content:center; color:var(--text-muted); font-size:13px; }
.pv-error { flex:1; display:flex; align-items:center; justify-content:center; color:#e8463a; font-size:13px; padding:20px; text-align:center; }
.pv-loading { flex:1; display:flex; align-items:center; justify-content:center; color:var(--text-muted); font-size:13px; }
.pv-toolbar { display:flex; align-items:center; gap:8px; padding:6px 12px; background:var(--surface-muted); border-bottom:1px solid var(--border); flex-shrink:0; font-size:11px; }
.pv-toolbar-lang { color:var(--text-muted); text-transform:uppercase; letter-spacing:.5px; }
.pv-toolbar-info { color:var(--text-muted); }
.pv-toolbar-actions { margin-left:auto; display:flex; gap:6px; }
.pv-btn { padding:3px 10px; border:1px solid var(--border); border-radius:4px; background:transparent; color:var(--text); font:inherit; font-size:11px; cursor:pointer; }
.pv-btn:hover:not(:disabled) { border-color:var(--brand); color:var(--brand-text); }
.pv-btn.primary { background:var(--brand); border-color:var(--brand); color:var(--surface); }
.pv-btn:disabled { opacity:.5; cursor:default; }
.pv-code-view { flex:1; display:flex; background:#1e1e1e; min-height:0; overflow:auto; }
.pv-gutter { display:flex; flex-direction:column; padding:12px 0; background:#1e1e1e; border-right:1px solid #333; user-select:none; min-width:48px; text-align:right; flex-shrink:0; align-self:flex-start; position:relative; z-index:1; }
.pv-gutter-line { padding:0 14px 0 10px; font:13px/22px "JetBrains Mono", ui-monospace, Consolas, monospace; color:#555; white-space:pre; }
.pv-code-body { flex:1; min-width:0; }
.pv-code-pre { margin:0; padding:12px 16px; font:13px/22px "JetBrains Mono", ui-monospace, Consolas, monospace; background:#1e1e1e; color:#d4d4d4; white-space:pre; tab-size:4; }
.pv-code-pre code { font:inherit; background:transparent; color:#d4d4d4; }
/* highlight.js 的 token 配色（VS Code Dark+ 风格），只作用于代码预览区 */
.pv-code-pre .hljs-keyword,
.pv-code-pre .hljs-literal,
.pv-code-pre .hljs-symbol,
.pv-code-pre .hljs-name,
.pv-code-pre .hljs-tag { color:#569cd6; }
.pv-code-pre .hljs-built_in,
.pv-code-pre .hljs-type,
.pv-code-pre .hljs-link { color:#4ec9b0; }
.pv-code-pre .hljs-number,
.pv-code-pre .hljs-class { color:#b8d7a3; }
.pv-code-pre .hljs-string,
.pv-code-pre .hljs-regexp,
.pv-code-pre .hljs-meta .hljs-string { color:#ce9178; }
.pv-code-pre .hljs-title,
.pv-code-pre .hljs-title.function_,
.pv-code-pre .hljs-title.class_ { color:#dcdcaa; }
.pv-code-pre .hljs-attr,
.pv-code-pre .hljs-attribute,
.pv-code-pre .hljs-variable,
.pv-code-pre .hljs-template-variable,
.pv-code-pre .hljs-params,
.pv-code-pre .hljs-property { color:#9cdcfe; }
.pv-code-pre .hljs-comment,
.pv-code-pre .hljs-quote { color:#6a9955; font-style:italic; }
.pv-code-pre .hljs-meta { color:#9b9b9b; }
.pv-code-pre .hljs-section { color:#569cd6; }
.pv-code-pre .hljs-selector-tag { color:#569cd6; }
.pv-code-pre .hljs-selector-class,
.pv-code-pre .hljs-selector-id { color:#d7ba7d; }
.pv-code-pre .hljs-selector-attr,
.pv-code-pre .hljs-selector-pseudo { color:#c586c0; }
.pv-code-pre .hljs-doctag { color:#608b4e; }
.pv-code-pre .hljs-addition { color:#b5cea8; background:rgba(155,185,85,.12); }
.pv-code-pre .hljs-deletion { color:#f44747; background:rgba(244,71,71,.12); }
.pv-code-pre .hljs-emphasis { font-style:italic; }
.pv-code-pre .hljs-strong { font-weight:600; }
.pv-editor { flex:1; min-height:0; display:flex; flex-direction:column; }
.pv-editor-mount { flex:1; min-height:0; }
.pv-md { flex:1; overflow:auto; padding:20px 24px; font-size:14px; line-height:1.7; color:var(--text); user-select:text; }
.pv-md > :first-child { margin-top:0; }
.pv-md h1,.pv-md h2,.pv-md h3,.pv-md h4,.pv-md h5,.pv-md h6 { margin:16px 0 8px; line-height:1.3; }
.pv-md h1 { font-size:24px; } .pv-md h2 { font-size:20px; } .pv-md h3 { font-size:17px; }
.pv-md h4,.pv-md h5,.pv-md h6 { font-size:14px; }
.pv-md p { margin:8px 0; }
.pv-md ul,.pv-md ol { margin:8px 0; padding-left:24px; }
.pv-md li { margin:3px 0; }
.pv-md li > p { margin:2px 0; }
.pv-md a { color:var(--brand-text); text-decoration:none; }
.pv-md a:hover { text-decoration:underline; }
.pv-md code { background:var(--surface-muted); padding:2px 6px; border-radius:4px; font-size:13px; }
.pv-md pre { background:var(--surface-muted); padding:12px; border-radius:8px; overflow-x:auto; }
.pv-md pre code { background:none; padding:0; font-size:13px; }
.pv-md table { width:100%; border-collapse:collapse; margin:8px 0; display:block; overflow-x:auto; }
.pv-md th,.pv-md td { border:1px solid var(--border); padding:6px 10px; text-align:left; }
.pv-md th { background:var(--surface-muted); font-weight:600; }
.pv-md blockquote { border-left:3px solid var(--brand); padding-left:12px; margin:8px 0; color:var(--text-muted); }
.pv-md hr { border:none; border-top:1px solid var(--border); margin:16px 0; }
.pv-md img { max-width:100%; height:auto; }
.pv-img-wrap { flex:1; display:flex; align-items:center; justify-content:center; padding:20px; overflow:auto; }
.pv-img-wrap img { max-width:100%; max-height:100%; border-radius:4px; box-shadow:0 4px 20px rgba(0,0,0,.4); object-fit:contain; }
.pv-media-wrap { flex:1; display:flex; align-items:center; justify-content:center; padding:20px; background:#000; }
.pv-media-wrap video { max-width:100%; max-height:100%; }
.pv-media-wrap audio { width:100%; max-width:560px; }
.pv-pdf-wrap { flex:1; min-height:0; display:flex; }
.pv-pdf-wrap iframe { width:100%; height:100%; flex:1; border:none; background:#fff; }
.pv-docx { flex:1; overflow:auto; padding:40px 48px; background:#fff; color:#1a1a1a; font-size:14px; line-height:1.8; }
.pv-docx h1,.pv-docx h2,.pv-docx h3 { color:#1a1a1a; font-weight:600; margin:16px 0 8px; }
.pv-docx p { margin:8px 0; }
.pv-docx table { border-collapse:collapse; width:100%; }
.pv-docx th,.pv-docx td { border:1px solid #ddd; padding:6px 10px; text-align:left; }
.pv-xlsx { flex:1; overflow:auto; padding:16px; background:#fff; }
.pv-xlsx table { border-collapse:collapse; font-size:13px; }
.pv-xlsx th,.pv-xlsx td { border:1px solid #ddd; padding:6px 10px; text-align:left; min-width:80px; color:#1a1a1a; }
.pv-xlsx th { background:#f5f5f5; font-weight:600; position:sticky; top:0; }
.pv-pptx-controls { display:flex; align-items:center; justify-content:center; gap:12px; padding:8px 12px; background:var(--surface-muted); border-bottom:1px solid var(--border); flex-shrink:0; }
.pv-pptx-info { font-size:12px; color:var(--text-muted); min-width:80px; text-align:center; }
.pv-pptx-wrap { flex:1; overflow:auto; display:flex; align-items:center; justify-content:center; padding:20px; background:#2a2a2a; }
.pv-pptx-wrap img { max-width:100%; max-height:100%; object-fit:contain; box-shadow:0 4px 20px rgba(0,0,0,.5); border-radius:4px; background:#fff; }
.pv-html-wrap { flex:1; min-height:0; display:flex; flex-direction:column; }
.pv-html-wrap iframe { width:100%; flex:1; border:none; background:#fff; }
`

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

function escapeHtml(text: string): string {
  return text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
}

/** Windows 盘符开头的绝对路径（如 C:\a\b.png），不是 URL scheme。 */
const WINDOWS_ABS_PATH = /^[a-zA-Z]:[\\/]/u

/** 远程 URL / 协议地址 / 站点根路径：这类地址不做本地解析。 */
function isRemoteUrl(value: string): boolean {
  if (WINDOWS_ABS_PATH.test(value)) return false
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/)/iu.test(value)
}

/**
 * 把 Markdown 中的相对路径按当前文件所在目录解析成新的路径。
 * 预览里的文件路径是相对工作区的（文件树就是这么给的），所以结果也保持相对；
 * 绝对路径（附加目录等）同样能处理。
 */
function resolveRelativePath(filePath: string, relative: string): string | null {
  let decoded = relative
  try {
    decoded = decodeURIComponent(relative)
  } catch {
    // 保留原始字符串
  }
  const normalized = decoded.replace(/\\/gu, '/')
  if (WINDOWS_ABS_PATH.test(decoded)) return normalized
  const base = filePath.replace(/\\/gu, '/')
  const cut = base.lastIndexOf('/')
  const parts = cut > 0 ? base.slice(0, cut).split('/').filter(Boolean) : []
  for (const part of normalized.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length === 0) return null
      parts.pop()
      continue
    }
    parts.push(part)
  }
  return parts.length > 0 ? parts.join('/') : null
}

const plugin: UiPluginDefinition = {
  id: 'ui-preview',
  name: '预览',
  contributions: [{
    id: 'preview.main',
    slot: 'preview',
    title: '预览',
    order: 10,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      const bridge = context.bridge
      let disposed = false

      const root = document.createElement('div')
      root.className = 'pv'
      const tabBar = document.createElement('div')
      tabBar.className = 'pv-tab-bar'
      const body = document.createElement('div')
      body.className = 'pv-body'
      root.append(tabBar, body)
      mount.append(root)

      if (!bridge) {
        body.innerHTML = '<div class="pv-empty">浏览器预览模式：未连接内核</div>'
        return () => {
          disposed = true
          removeStyle()
          mount.replaceChildren()
        }
      }

      const tabs: Tab[] = []
      let activePath: string | null = null
      let lastClickAt = 0
      let openSeq = 0
      /** 自定义视图的清理函数：切换/关闭 tab 时调用。 */
      let viewCleanup: (() => void) | undefined
      let workspaceRoot: string | null = null
      /** 当前 Monaco 实例（编辑模式），切 tab 时销毁。 */
      let editor: monaco.editor.IStandaloneCodeEditor | undefined
      /** PPTX 图片缓存：path → base64[] */
      const pptxCache = new Map<string, string[]>()

      const syncWorkspace = async (): Promise<void> => {
        try {
          workspaceRoot = (await bridge.workspace?.get())?.path ?? null
        } catch {
          workspaceRoot = null
        }
      }

      const closeEditor = (): void => {
        editor?.dispose()
        editor = undefined
      }

      /** 通知关心预览状态的插件（欢迎页据此显示/隐藏）；没有文件时也算一种状态。 */
      const announceState = (): void => {
        context.events.emit('preview/state', { empty: tabs.length === 0, activePath })
      }

      const renderTabs = (): void => {
        tabBar.replaceChildren()
        for (const tab of tabs) {
          const el = document.createElement('div')
          el.className = `pv-tab${tab.path === activePath ? ' active' : ''}`
          const name = document.createElement('span')
          name.className = 'pv-tab-name'
          name.textContent = tab.name
          const close = document.createElement('button')
          close.className = 'pv-tab-close'
          close.type = 'button'
          close.textContent = '×'
          close.title = '关闭'
          close.addEventListener('click', (e) => {
            e.stopPropagation()
            closeTab(tab.path)
          })
          el.append(name, close)
          el.addEventListener('click', () => {
            activePath = tab.path
            lastClickAt = Date.now()
            renderTabs()
            void renderBody()
          })
          tabBar.append(el)
        }
        announceState()
      }

      const closeTab = (path: string): void => {
        const index = tabs.findIndex((t) => t.path === path)
        if (index < 0) return
        tabs.splice(index, 1)
        if (activePath === path) {
          const next = tabs[Math.min(index, tabs.length - 1)]
          activePath = next?.path ?? null
        }
        renderTabs()
        void renderBody()
      }

      const openTab = (next: Tab, activate = true): void => {
        const now = Date.now()
        const withinWindow = activate && now - lastClickAt < REPLACE_WINDOW_MS
        if (activate) lastClickAt = now
        const existing = tabs.find((t) => t.path === next.path)
        if (existing) {
          if (activate) activePath = next.path
        } else if (withinWindow && activePath) {
          // 在替换窗口内：替换当前活动 tab
          const idx = tabs.findIndex((t) => t.path === activePath)
          if (idx >= 0) tabs[idx] = next
          else tabs.push(next)
          activePath = next.path
        } else {
          tabs.push(next)
          if (activate) activePath = next.path
        }
        renderTabs()
        if (activate && activePath === next.path) void renderBody()
      }

      const openFile = (path: string, name: string, extension: string): void => {
        openTab({ path, name, extension })
      }

      const openView = (view: UiPreviewView): void => {
        openTab(
          { path: `view:${view.id}`, name: view.title, extension: 'view', view },
          view.background !== true,
        )
      }

      const renderBody = async (): Promise<void> => {
        closeEditor()
        viewCleanup?.()
        viewCleanup = undefined
        const seq = ++openSeq
        const tab = tabs.find((t) => t.path === activePath)
        if (!tab) {
          body.innerHTML = '<div class="pv-empty">在左侧文件树中选择一个文件</div>'
          return
        }
        if (tab.view) {
          body.replaceChildren()
          const cleanup = tab.view.render(body)
          viewCleanup = typeof cleanup === 'function' ? cleanup : undefined
          return
        }
        body.innerHTML = `<div class="pv-loading">读取中… ${escapeHtml(tab.name)}</div>`
        try {
          await renderTab(tab, seq)
        } catch (error) {
          if (disposed || seq !== openSeq) return
          body.innerHTML = `<div class="pv-error">${escapeHtml(error instanceof Error ? error.message : String(error))}</div>`
        }
      }

      const renderTab = async (tab: Tab, seq: number): Promise<void> => {
        const ext = tab.extension.toLowerCase()
        // 视频 / 音频 / PDF：走本地媒体服务器（http + Range）
        if (VIDEO_EXTENSIONS.has(ext) || AUDIO_EXTENSIONS.has(ext) || ext === 'pdf') {
          if (!bridge.getFileUrl) throw new Error('当前宿主不支持媒体流加载')
          const { url } = await bridge.getFileUrl(tab.path)
          if (disposed || seq !== openSeq) return
          renderMedia(url, ext)
          return
        }
        // 图片
        if (IMAGE_EXTENSIONS.has(ext)) {
          if (!bridge.readFileAsBase64) throw new Error('当前宿主不支持二进制读取')
          const { base64 } = await bridge.readFileAsBase64(tab.path)
          if (disposed || seq !== openSeq) return
          renderImage(base64, ext, tab.name)
          return
        }
        // DOCX
        if (ext === 'docx') {
          if (!bridge.readFileAsBase64) throw new Error('当前宿主不支持二进制读取')
          const { base64 } = await bridge.readFileAsBase64(tab.path)
          if (disposed || seq !== openSeq) return
          await renderDocx(base64)
          return
        }
        // XLSX
        if (ext === 'xlsx') {
          if (!bridge.readFileAsBase64) throw new Error('当前宿主不支持二进制读取')
          const { base64 } = await bridge.readFileAsBase64(tab.path)
          if (disposed || seq !== openSeq) return
          await renderXlsx(base64)
          return
        }
        // PPTX
        if (ext === 'pptx') {
          if (!bridge.convertPptxToImages) throw new Error('当前宿主不支持 PPTX 转换')
          let images = pptxCache.get(tab.path)
          if (!images) {
            const result = await bridge.convertPptxToImages(tab.path)
            if (!result.success || !result.images || result.images.length === 0) {
              throw new Error(result.error ?? 'PPTX 转换失败')
            }
            images = result.images
            pptxCache.set(tab.path, images)
          }
          if (disposed || seq !== openSeq) return
          renderPptx(images)
          return
        }
        // HTML：iframe srcDoc 渲染（含源码查看切换）
        if (ext === 'html' || ext === 'htm') {
          const file = await bridge.readFile?.(tab.path)
          if (disposed || seq !== openSeq) return
          if (!file) throw new Error('读取失败')
          renderHtml(file.content, tab.name)
          return
        }
        // Markdown：渲染成富文本，保留编辑入口
        if (ext === 'md' || ext === 'markdown') {
          const file = await bridge.readFile?.(tab.path)
          if (disposed || seq !== openSeq) return
          if (!file) throw new Error('读取失败')
          await renderMarkdown(tab, file.content)
          return
        }
        // 文本/代码/JSON
        if (TEXT_LIKE_EXTENSIONS.has(ext)) {
          const file = await bridge.readFile?.(tab.path)
          if (disposed || seq !== openSeq) return
          if (!file) throw new Error('读取失败')
          renderTextLike(tab, file.content)
          return
        }
        // 兜底：按文本尝试
        try {
          const file = await bridge.readFile?.(tab.path)
          if (disposed || seq !== openSeq) return
          if (!file) throw new Error('读取失败')
          renderTextLike(tab, file.content)
        } catch {
          body.innerHTML = `<div class="pv-empty">暂不支持预览 .${escapeHtml(ext)} 文件</div>`
        }
      }

      // ── 各类型渲染 ──

      function renderMedia(url: string, ext: string): void {
        body.replaceChildren()
        if (ext === 'pdf') {
          const wrap = document.createElement('div')
          wrap.className = 'pv-pdf-wrap'
          const iframe = document.createElement('iframe')
          iframe.src = url
          wrap.append(iframe)
          body.append(wrap)
          return
        }
        const wrap = document.createElement('div')
        wrap.className = 'pv-media-wrap'
        if (VIDEO_EXTENSIONS.has(ext)) {
          const video = document.createElement('video')
          video.controls = true
          video.src = url
          wrap.append(video)
        } else {
          const audio = document.createElement('audio')
          audio.controls = true
          audio.src = url
          wrap.append(audio)
        }
        body.append(wrap)
      }

      function renderImage(base64: string, ext: string, name: string): void {
        body.replaceChildren()
        const wrap = document.createElement('div')
        wrap.className = 'pv-img-wrap'
        const img = document.createElement('img')
        const mime = ext === 'svg' ? 'image/svg+xml' : `image/${ext === 'jpg' ? 'jpeg' : ext}`
        img.src = `data:${mime};base64,${base64}`
        img.alt = name
        wrap.append(img)
        body.append(wrap)
      }

      async function renderDocx(base64: string): Promise<void> {
        const { default: mammoth } = await import('mammoth')
        const bytes = base64ToBytes(base64)
        const result = await mammoth.convertToHtml({ arrayBuffer: bytes.buffer as ArrayBuffer })
        body.replaceChildren()
        const wrap = document.createElement('div')
        wrap.className = 'pv-docx'
        wrap.innerHTML = result.value || '<p>(空文档)</p>'
        body.append(wrap)
      }

      async function renderXlsx(base64: string): Promise<void> {
        const XLSX = await import('xlsx')
        const bytes = base64ToBytes(base64)
        const wb = XLSX.read(bytes, { type: 'array' })
        const name = wb.SheetNames[0] ?? 'Sheet1'
        const ws = wb.Sheets[name]
        if (!ws) throw new Error(`工作表不存在: ${name}`)
        const html = XLSX.utils.sheet_to_html(ws, { id: 'xlsx-table', editable: false })
        body.replaceChildren()
        const wrap = document.createElement('div')
        wrap.className = 'pv-xlsx'
        wrap.innerHTML = html
        body.append(wrap)
      }

      function renderPptx(images: string[]): void {
        body.replaceChildren()
        let slide = 0
        const controls = document.createElement('div')
        controls.className = 'pv-pptx-controls'
        const prev = document.createElement('button')
        prev.className = 'pv-btn'
        prev.textContent = '‹'
        const info = document.createElement('span')
        info.className = 'pv-pptx-info'
        const next = document.createElement('button')
        next.className = 'pv-btn'
        next.textContent = '›'
        controls.append(prev, info, next)
        const wrap = document.createElement('div')
        wrap.className = 'pv-pptx-wrap'
        const img = document.createElement('img')
        wrap.append(img)
        const update = (): void => {
          img.src = `data:image/png;base64,${images[slide]}`
          info.textContent = `${slide + 1} / ${images.length}`
          prev.disabled = slide === 0
          next.disabled = slide >= images.length - 1
        }
        prev.addEventListener('click', () => { if (slide > 0) { slide -= 1; update() } })
        next.addEventListener('click', () => { if (slide < images.length - 1) { slide += 1; update() } })
        update()
        body.append(controls, wrap)
      }

      function renderHtml(content: string, name: string): void {
        body.replaceChildren()
        const wrap = document.createElement('div')
        wrap.className = 'pv-html-wrap'
        const iframe = document.createElement('iframe')
        iframe.srcdoc = content
        iframe.setAttribute('sandbox', 'allow-scripts allow-modals allow-forms allow-popups')
        iframe.title = name
        wrap.append(iframe)
        body.append(wrap)
      }

      /** Markdown → HTML 渲染；点击链接走系统浏览器或打开工作区内的其它文件。 */
      async function renderMarkdown(tab: Tab, content: string): Promise<void> {
        const [{ marked }, { default: DOMPurify }] = await Promise.all([
          import('marked'),
          import('dompurify'),
        ])
        const html = await marked.parse(content, { gfm: true })
        body.replaceChildren()

        const toolbar = document.createElement('div')
        toolbar.className = 'pv-toolbar'
        const langLabel = document.createElement('span')
        langLabel.className = 'pv-toolbar-lang'
        langLabel.textContent = 'markdown'
        const info = document.createElement('span')
        info.className = 'pv-toolbar-info'
        info.textContent = `${content.split('\n').length} 行`
        const actions = document.createElement('div')
        actions.className = 'pv-toolbar-actions'
        const editBtn = document.createElement('button')
        editBtn.className = 'pv-btn'
        editBtn.textContent = '编辑'
        actions.append(editBtn)
        toolbar.append(langLabel, info, actions)

        const wrap = document.createElement('div')
        wrap.className = 'pv-md'
        // 本地 Markdown 可能夹带任意 HTML，先清洗再插入（CSP 允许内联脚本）。
        wrap.innerHTML = DOMPurify.sanitize(html)

        wrap.addEventListener('click', (event) => {
          const anchor = (event.target as HTMLElement | null)?.closest('a[href]')
          if (!(anchor instanceof HTMLAnchorElement)) return
          const href = anchor.getAttribute('href') ?? ''
          event.preventDefault()
          if (/^https?:/iu.test(href) || href.startsWith('mailto:')) {
            void bridge?.openExternal?.(href)
            return
          }
          if (!href || href.startsWith('#')) return
          const target = resolveRelativePath(tab.path, href.split('#')[0] ?? '')
          if (target) context.events.emit('file/open', { path: target })
        })

        body.append(toolbar, wrap)
        editBtn.addEventListener('click', () => enterEditMode(tab, content, 'markdown'))
        void resolveMarkdownImages(wrap, tab.path)
      }

      /** 把 Markdown 里的相对图片地址换成媒体服务器 URL（远端地址保持原样）。 */
      async function resolveMarkdownImages(wrap: HTMLElement, filePath: string): Promise<void> {
        if (!bridge?.getFileUrl) return
        const tasks = [...wrap.querySelectorAll('img')].map(async (img) => {
          const raw = img.getAttribute('src') ?? ''
          if (!raw || isRemoteUrl(raw)) return
          const target = resolveRelativePath(filePath, raw)
          if (!target) return
          try {
            const { url } = await bridge.getFileUrl!(target)
            img.src = url
          } catch {
            // 图片不存在或不在工作区内：保持原始地址
          }
        })
        await Promise.all(tasks)
      }

      function renderTextLike(tab: Tab, content: string): void {
        body.replaceChildren()
        const ext = tab.extension.toLowerCase()
        const lang = LANGUAGE_BY_EXTENSION[ext] ?? 'plaintext'
        const lines = content.split('\n')

        const toolbar = document.createElement('div')
        toolbar.className = 'pv-toolbar'
        const langLabel = document.createElement('span')
        langLabel.className = 'pv-toolbar-lang'
        langLabel.textContent = lang
        const info = document.createElement('span')
        info.className = 'pv-toolbar-info'
        info.textContent = `${lines.length} 行`
        const actions = document.createElement('div')
        actions.className = 'pv-toolbar-actions'
        const editBtn = document.createElement('button')
        editBtn.className = 'pv-btn'
        editBtn.textContent = '编辑'
        actions.append(editBtn)
        toolbar.append(langLabel, info, actions)

        const view = document.createElement('div')
        view.className = 'pv-code-view'
        const gutter = document.createElement('div')
        gutter.className = 'pv-gutter'
        for (let i = 0; i < lines.length; i++) {
          const line = document.createElement('div')
          line.className = 'pv-gutter-line'
          line.textContent = String(i + 1)
          gutter.append(line)
        }
        const codeBody = document.createElement('div')
        codeBody.className = 'pv-code-body'
        const pre = document.createElement('pre')
        pre.className = 'pv-code-pre'
        const code = document.createElement('code')
        const result = lang && hljs.getLanguage(lang)
          ? hljs.highlight(content, { language: lang })
          : hljs.highlightAuto(content)
        code.innerHTML = result.value
        pre.append(code)
        codeBody.append(pre)
        view.append(gutter, codeBody)

        // 行号栏不再用 position:sticky（高元素会被按首屏高度裁剪，滚动后行号空白），
        // 横向滚动时用 transform 跟着平移，保持行号可见。
        const syncGutter = (): void => {
          gutter.style.transform = view.scrollLeft ? `translateX(${view.scrollLeft}px)` : ''
        }
        view.addEventListener('scroll', syncGutter, { passive: true })

        body.append(toolbar, view)

        editBtn.addEventListener('click', () => {
          enterEditMode(tab, content, lang)
        })
      }

      function enterEditMode(tab: Tab, content: string, lang: string): void {
        if (!bridge) return
        closeEditor()
        body.replaceChildren()
        const toolbar = document.createElement('div')
        toolbar.className = 'pv-toolbar'
        const langLabel = document.createElement('span')
        langLabel.className = 'pv-toolbar-lang'
        langLabel.textContent = lang
        const actions = document.createElement('div')
        actions.className = 'pv-toolbar-actions'
        const cancelBtn = document.createElement('button')
        cancelBtn.className = 'pv-btn'
        cancelBtn.textContent = '取消'
        const saveBtn = document.createElement('button')
        saveBtn.className = 'pv-btn primary'
        saveBtn.textContent = '保存'
        actions.append(cancelBtn, saveBtn)
        toolbar.append(langLabel, actions)

        const editorWrap = document.createElement('div')
        editorWrap.className = 'pv-editor'
        const mountEl = document.createElement('div')
        mountEl.className = 'pv-editor-mount'
        editorWrap.append(mountEl)
        body.append(toolbar, editorWrap)

        editor = monaco.editor.create(mountEl, {
          value: content,
          language: MONACO_LANGUAGE[lang] ?? 'plaintext',
          theme: document.documentElement.dataset.theme === 'light' ? 'vs' : 'vs-dark',
          minimap: { enabled: false },
          fontSize: 13,
          lineNumbers: 'on',
          scrollBeyondLastLine: false,
          wordWrap: 'off',
          automaticLayout: true,
          tabSize: 2,
        })

        cancelBtn.addEventListener('click', () => {
          closeEditor()
          void renderBody()
        })

        saveBtn.addEventListener('click', () => {
          void (async (): Promise<void> => {
            if (!editor || !bridge.writeFile) return
            saveBtn.disabled = true
            try {
              await bridge.writeFile(tab.path, editor.getValue())
              closeEditor()
              void renderBody()
            } catch (error) {
              saveBtn.disabled = false
              alert(`保存失败: ${error instanceof Error ? error.message : String(error)}`)
            }
          })()
        })
      }

      // ── 事件订阅 ──

      const off = context.events.on<{ path?: string; name?: string }>('file/open', (payload) => {
        if (!payload?.path) return
        const path = payload.path
        const name = payload.name ?? path.split(/[\\/]/u).pop() ?? path
        const ext = name.split('.').pop()?.toLowerCase() ?? ''
        openFile(path, name, ext)
      })

      // 其它插件（例如 diff）把自己渲染的内容挂进预览 tab。
      const offView = context.events.on<UiPreviewView>('preview/view', (payload) => {
        if (!payload || typeof payload.id !== 'string' || typeof payload.title !== 'string') return
        if (typeof payload.render !== 'function') return
        openView(payload)
      })

      const offWorkspace = context.events.on('workspace/changed', () => {
        tabs.length = 0
        activePath = null
        viewCleanup?.()
        viewCleanup = undefined
        closeEditor()
        renderTabs()
        body.innerHTML = '<div class="pv-empty">在左侧文件树中选择一个文件</div>'
        void syncWorkspace()
      })

      // 欢迎页等插件挂载较晚，会主动询问一次当前状态。
      const offQuery = context.events.on('preview/state/query', announceState)

      void syncWorkspace()
      body.innerHTML = '<div class="pv-empty">在左侧文件树中选择一个文件</div>'
      announceState()

      return () => {
        disposed = true
        closeEditor()
        viewCleanup?.()
        viewCleanup = undefined
        off()
        offView()
        offWorkspace()
        offQuery()
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin

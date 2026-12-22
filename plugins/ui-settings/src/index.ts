import type {
  UiJsonSchema,
  UiLlmPreset,
  UiModelInfo,
  UiPluginDefinition,
  UiPluginDescriptor,
  UiThemeMode,
} from '@sigma-plus/ui'
import { defaultValueOf, renderSchemaForm } from './form.ts'

/** 识别形如 { provider, model, reasoning } 的模型配置字段，由模型选择器单独渲染。 */
function isModelSelectorSchema(schema: UiJsonSchema | undefined): boolean {
  if (!schema || schema.type !== 'object' || !schema.properties) return false
  const { provider, model, reasoning } = schema.properties
  if (!provider || !model || !reasoning) return false
  return provider.type === 'string' && model.type === 'string' && reasoning.type === 'string'
}

function modelMultiplierLabel(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  return value === 0 ? '免费' : `${value}x`
}

/** 设置展开状态与当前页放在模块级：面板重渲染不会关掉设置。 */
let settingsOpen = false
let activePage = 'general'
let settingsScrollTop = 0
let pluginSearchQuery = ''
/**
 * 抽屉内容只有一份 DOM，但每次面板重渲染都会产生新的闭包。
 * 已弃用闭包里的异步绘制若晚于新闭包返回，就会把新内容覆盖掉；
 * 用模块级序号保证只有最后一次绘制能真正写入。
 */
let drawSeq = 0

/**
 * 设置面板的 DOM 挂在 body 上，不随 UI 插件重渲染销毁。
 * 插件启停会重建所有面板，若每次都重建抽屉，用户会看到闪一下并跳回顶部。
 */
interface PanelDom {
  overlay: HTMLElement
  panel: HTMLElement
  tabs: HTMLElement
  content: HTMLElement
  generation: number
}

let panelDom: PanelDom | null = null
let panelGeneration = 0

const STYLE = `
[data-contribution-id="settings.topbar"] { display: flex; align-items: center; }
.settings-hamburger {
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding: 0;
}
.settings-hamburger:hover {
  border-color: var(--border);
  background: rgba(127, 127, 127, 0.12);
  color: var(--text);
}
.settings-hamburger svg { display: block; }
.settings-overlay { position: fixed; inset: 0; z-index: 1000; }
/*
 * 抽屉压在顶栏之上，而顶栏是窗口拖拽区。无边框窗口的命中测试在原生层完成，
 * 不声明 no-drag 的话，抽屉顶部（关闭按钮所在的一带）的点击会被当作拖动窗口。
 */
.settings-panel { -webkit-app-region: no-drag; }
.settings-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  opacity: 0;
  transition: opacity 0.25s ease;
}
.settings-overlay[data-open="true"] .settings-backdrop { opacity: 1; }
.settings-panel {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  width: 800px;
  max-width: 92vw;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface);
  border-right: 1px solid var(--border);
  box-shadow: 12px 0 40px rgba(0, 0, 0, 0.35);
  transform: translateX(-100%);
  transition: transform 0.25s ease;
}
.settings-panel[data-open="true"] { transform: translateX(0); }
.settings-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 18px;
  border-bottom: 1px solid var(--border);
  font-size: 16px;
  font-weight: 600;
  flex-shrink: 0;
}
.settings-close {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
}
.settings-close:hover { border-color: var(--border); color: var(--text); }
.settings-tabs {
  display: flex;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.settings-tabs::-webkit-scrollbar { display: none; }
.settings-tab {
  flex: 1 0 auto;
  height: 38px;
  padding: 0 10px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
}
.settings-tab:hover { color: var(--text); background: rgba(127, 127, 127, 0.08); }
.settings-tab[data-active="true"] { color: var(--brand); border-bottom-color: var(--brand); }
.settings-content { flex: 1; min-height: 0; padding: 16px 18px; overflow-y: auto; overflow-x: hidden; }
.settings-title { margin: 0 0 4px; font-size: 16px; font-weight: 600; }
.settings-subtitle { margin: 0 0 14px; font-size: 12px; color: var(--text-muted); }
.settings-section { margin-bottom: 18px; }
.settings-label {
  margin: 0 0 6px;
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.settings-row { display: flex; align-items: center; gap: 8px; padding: 5px 0; }
.settings-select {
  width: 100%;
  height: 32px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface-muted);
  color: var(--text);
  font: inherit;
}
.settings-hint { margin: 6px 0 0; font-size: 12px; color: var(--text-muted); }
.settings-toggle {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 4px 0;
  font-size: 13px;
  color: var(--text);
  cursor: pointer;
  user-select: none;
}
.settings-toggle input { flex: none; margin: 2px 0 0; accent-color: var(--brand); cursor: pointer; }
.settings-toggle input:disabled { cursor: default; }
.settings-toggle-text { min-width: 0; }
.settings-plugin-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  margin-bottom: 8px;
  background: var(--surface-muted);
  min-width: 0;
}
.settings-search-wrap { margin: 12px 0 4px; }
.settings-search {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 13px;
}
.settings-search::placeholder { color: var(--text-muted); }
.settings-search:focus { outline: 2px solid var(--brand); outline-offset: -1px; border-color: var(--brand); }
.settings-section-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px 4px;
  background: transparent;
  border: 0;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}
.settings-section-head:hover { color: var(--brand); }
.settings-section-chevron {
  flex: none;
  transition: transform 0.15s ease;
  color: var(--text-muted);
  font-size: 10px;
}
.settings-section[data-collapsed="true"] .settings-section-chevron { transform: rotate(-90deg); }
.settings-section-count { margin-left: auto; font-weight: 400; color: var(--text-muted); font-size: 11px; }
.settings-section-body { margin-top: 6px; }
.settings-section[data-collapsed="true"] .settings-section-body { display: none; }
.settings-section-empty { padding: 6px 4px; font-size: 12px; color: var(--text-muted); }
.settings-plugin-main { flex: 1; min-width: 0; }
.settings-plugin-name { font-weight: 600; color: var(--text); }
.settings-plugin-meta { margin-top: 2px; font-size: 12px; color: var(--text-muted); word-break: break-word; }
.settings-plugin-desc { margin-top: 4px; font-size: 12px; color: var(--text-muted); word-break: break-word; }
.settings-plugin-actions { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
.settings-badge {
  display: inline-block;
  padding: 0 6px;
  margin-left: 6px;
  border-radius: 999px;
  background: var(--brand-soft);
  color: var(--brand-text);
  font-size: 11px;
}
.settings-check { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text); }
.settings-check input { accent-color: var(--brand); }
.settings-button-small {
  height: 26px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
  font: inherit;
}
.settings-button-small:hover { border-color: var(--brand); color: var(--brand); }
.settings-back {
  margin-bottom: 12px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--brand);
  cursor: pointer;
  font: inherit;
}
.settings-field { margin-bottom: 12px; }
.settings-field-label { display: block; margin-bottom: 4px; font-size: 12px; color: var(--text); }
.settings-field-label span { color: var(--text-muted); }
.settings-input, .settings-textarea {
  width: 100%;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface-muted);
  color: var(--text);
  font: inherit;
}
.settings-textarea { min-height: 72px; resize: vertical; font-family: "JetBrains Mono", ui-monospace, Consolas, monospace; font-size: 12px; }
.settings-field-error { margin-top: 4px; font-size: 12px; color: #e8463a; }
/* ── schema 表单：分组 / 可增删数组 / 档位多选 / 键值对 ── */
.settings-field-hint { margin: -2px 0 6px; font-size: 11px; line-height: 1.5; color: var(--text-muted); }
.settings-group {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
  margin: 8px 0;
  background: var(--surface-muted);
}
.settings-group-title { margin: 0 0 8px; font-size: 12px; font-weight: 600; color: var(--text); }
.settings-array { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
.settings-array-item {
  width: 100%;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
  background: var(--surface);
  box-sizing: border-box;
}
.settings-array-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.settings-array-title { font-size: 12px; font-weight: 600; color: var(--text); }
.settings-array-body > .settings-field:last-child { margin-bottom: 0; }
.settings-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
.settings-chip {
  padding: 2px 10px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface-muted);
  color: var(--text-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.settings-chip:hover { border-color: var(--brand); color: var(--brand-text); }
.settings-chip[data-active="true"] { border-color: var(--brand); background: var(--brand-soft); color: var(--brand-text); }
.settings-kv-row { display: flex; gap: 6px; align-items: center; width: 100%; }
.settings-kv-key { flex: 0 0 120px; }
.settings-kv-value { flex: 1 1 auto; min-width: 0; }
.settings-remove { color: var(--text-muted); flex: 0 0 auto; }
.settings-remove:hover { border-color: #e8463a; color: #e8463a; }
/* ── 服务列表与居中弹窗：侧栏只放摘要，编辑在弹窗里做 ── */
.settings-route-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  margin-bottom: 6px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface-muted);
}
.settings-route-main { flex: 1; min-width: 0; }
.settings-route-name { font-size: 13px; font-weight: 600; color: var(--text); }
.settings-route-meta { margin-top: 2px; font-size: 11px; color: var(--text-muted); word-break: break-all; }
.settings-route-actions { display: flex; gap: 6px; flex: 0 0 auto; }
.settings-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 1100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.settings-modal-backdrop { position: absolute; inset: 0; background: rgba(0, 0, 0, 0.5); }
.settings-modal {
  position: relative;
  width: 720px;
  max-width: 92vw;
  max-height: 84vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
}
.settings-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border);
  font-size: 14px;
  font-weight: 600;
}
.settings-modal-body { flex: 1; min-height: 0; overflow-y: auto; padding: 16px 18px; }
.settings-modal-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px;
  border-top: 1px solid var(--border);
}
.settings-button-primary { border-color: var(--brand); background: var(--brand-soft); color: var(--brand-text); }
.settings-segments { display: flex; gap: 6px; margin-bottom: 14px; }
.settings-segment {
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface-muted);
  color: var(--text-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.settings-segment:hover { border-color: var(--brand); color: var(--brand-text); }
.settings-segment[data-active="true"] { border-color: var(--brand); background: var(--brand-soft); color: var(--brand-text); }
.settings-modal-advanced { margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--border); }
.settings-modal-advanced > summary { cursor: pointer; font-size: 12px; color: var(--text-muted); }
.settings-modal-advanced > summary:hover { color: var(--text); }
.settings-modal-advanced-body { margin-top: 10px; }
.settings-footer { margin-top: 16px; display: flex; align-items: center; gap: 10px; }
.settings-note { font-size: 12px; color: var(--brand-text); }
.settings-error { font-size: 12px; color: #e8463a; }
.settings-theme-group {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  max-width: 460px;
  margin-top: 6px;
}
.settings-theme-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 14px 8px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface-muted);
  color: var(--text-muted);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 120ms ease, background 120ms ease, color 120ms ease;
}
.settings-theme-btn:hover { color: var(--text); border-color: color-mix(in srgb, var(--brand) 45%, var(--border)); }
.settings-theme-btn[data-active="true"] {
  border-color: var(--brand);
  background: var(--brand-soft);
  color: var(--brand-text);
  font-weight: 600;
}
.settings-theme-btn svg { flex: none; }
`

/** 外观三选一的图标；与参考实现一致（月亮 / 太阳 / 显示器）。 */
const THEME_ICONS: Record<UiThemeMode, string> = {
  dark: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
    + ' stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + '<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/></svg>',
  light: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
    + ' stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4"/></svg>',
  auto: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
    + ' stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + '<rect x="3.5" y="4.5" width="17" height="12" rx="2"/><path d="M9 20h6M12 16.5V20"/></svg>',
}

const THEME_LABELS: Record<UiThemeMode, string> = {
  dark: '深色',
  light: '浅色',
  auto: '自动',
}

/** 保存结果统一文案：能热重载就别让用户去重启。 */
function describeSave(result: { restartRequired?: boolean; reloaded?: boolean }): string {
  if (result.reloaded) return '已保存，已重新加载插件。'
  return result.restartRequired ? '已保存，重启后生效。' : '已保存。'
}

/**
 * 哪些 provider 属于"模型服务"：约定用 routes 数组声明可添加的服务端点。
 * 没有 routes 的 provider（例如 mock、本地测试用的）不进模型页，避免把假服务混进列表。
 */
function isModelProvider(info: UiPluginDescriptor): boolean {
  if (info.kind !== 'provider' || !info.configSchema) return false
  return info.configSchema.properties?.routes?.type === 'array'
}

/** 服务列表的一行摘要（routes 条目的展示约定：providerId / name / baseUrl / models）。 */
function routeName(route: Record<string, unknown>): string {
  const name = typeof route.name === 'string' ? route.name : ''
  const id = typeof route.providerId === 'string' ? route.providerId : ''
  return name !== '' ? name : (id !== '' ? id : '未命名服务')
}

function routeMeta(route: Record<string, unknown>): string {
  const id = typeof route.providerId === 'string' ? route.providerId : ''
  const baseUrl = typeof route.baseUrl === 'string' ? route.baseUrl : ''
  const models = Array.isArray(route.models) ? route.models.length : 0
  return [id, baseUrl, `${models} 个模型`].filter((part) => part !== '').join(' · ')
}

/** 同一时刻只允许一个设置弹窗；切换页面或关闭抽屉时统一关掉。 */
let settingsModal: { overlay: HTMLElement; close: () => void } | null = null

function closeSettingsModal(): void {
  const current = settingsModal
  if (!current) return
  settingsModal = null
  current.close()
}

interface ModalShellOptions {
  title: string
  confirmLabel: string
  /** 画正文，返回提交回调；提交返回错误文案时弹窗保持打开。 */
  buildBody: (body: HTMLElement) => () => Promise<string | undefined> | string | undefined
  onSuccess?: () => void
}

/**
 * 设置页的通用弹窗外壳：标题 + 可滚动正文 + 取消/确认。
 * 确认回调返回错误文案时不关闭，返回 undefined 才关闭。
 */
function openModalShell(options: ModalShellOptions): void {
  closeSettingsModal()

  const overlay = document.createElement('div')
  overlay.className = 'settings-modal-overlay'
  const backdrop = document.createElement('div')
  backdrop.className = 'settings-modal-backdrop'
  const modal = document.createElement('div')
  modal.className = 'settings-modal'

  const head = document.createElement('div')
  head.className = 'settings-modal-head'
  const title = document.createElement('span')
  title.textContent = options.title
  const closeButton = document.createElement('button')
  closeButton.type = 'button'
  closeButton.className = 'settings-close'
  closeButton.textContent = '×'
  closeButton.title = '关闭'
  head.append(title, closeButton)

  const body = document.createElement('div')
  body.className = 'settings-modal-body'
  const submit = options.buildBody(body)
  const errorEl = document.createElement('p')
  errorEl.className = 'settings-error'
  body.append(errorEl)

  const foot = document.createElement('div')
  foot.className = 'settings-modal-foot'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'settings-button-small'
  cancel.textContent = '取消'
  const confirm = document.createElement('button')
  confirm.type = 'button'
  confirm.className = 'settings-button-small settings-button-primary'
  confirm.textContent = options.confirmLabel
  confirm.dataset.action = 'modal-confirm'
  foot.append(cancel, confirm)

  modal.append(head, body, foot)
  overlay.append(backdrop, modal)
  document.body.append(overlay)

  const close = (): void => {
    document.removeEventListener('keydown', onKeydown, true)
    overlay.remove()
    if (settingsModal?.overlay === overlay) settingsModal = null
  }
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    // 抽屉也在监听 Esc：这里先截住，避免一次按键同时关弹窗和抽屉。
    event.stopPropagation()
    close()
  }

  closeButton.addEventListener('click', close)
  backdrop.addEventListener('click', close)
  cancel.addEventListener('click', close)
  confirm.addEventListener('click', () => {
    void (async () => {
      confirm.disabled = true
      cancel.disabled = true
      errorEl.textContent = ''
      let error: string | undefined
      try {
        error = await submit()
      } catch (failure) {
        error = failure instanceof Error ? failure.message : String(failure)
      }
      confirm.disabled = false
      cancel.disabled = false
      if (error) {
        errorEl.textContent = error
        return
      }
      close()
      options.onSuccess?.()
    })()
  })
  document.addEventListener('keydown', onKeydown, true)

  settingsModal = { overlay, close }
  body.querySelector<HTMLElement>('input, select')?.focus()
}

/** 服务端点用哪个凭据名：配置里的引用，或从 providerId 推导（DEEPSEEK_API_KEY 这种）。 */
function keyRefOf(route: Record<string, unknown>): string {
  const named = typeof route.apiKeyEnv === 'string' && route.apiKeyEnv !== ''
    ? route.apiKeyEnv
    : (typeof route.apiKeyKey === 'string' ? route.apiKeyKey : '')
  if (named !== '') return named
  const providerId = typeof route.providerId === 'string' ? route.providerId : ''
  const base = providerId.replace(/[^a-zA-Z0-9]+/gu, '_').replace(/^_+|_+$/gu, '').toUpperCase()
  return base === '' ? '' : `${base}_API_KEY`
}

interface ServiceEditorOptions {
  title: string
  mode: 'preset' | 'custom' | 'edit'
  presets: readonly UiLlmPreset[]
  route: Record<string, unknown>
  schema: UiJsonSchema | undefined
  hasCredential?: (ref: string) => Promise<boolean>
  onSubmit: (payload: {
    route: Record<string, unknown>
    keyRef?: string
    keyValue?: string
  }) => Promise<string | undefined>
  onSuccess: () => void
}

/**
 * 服务编辑弹窗，按 dsh 的形态分成三种：
 * - 预设：下拉选厂家 + 只填一个 API Key，地址与模型都由预设带出；
 * - 自定义：全部字段直接展开（自定义路由没有预设兜底）；
 * - 编辑：与预设相同，只把 API Key 放在最外层，其余收进「高级设置」。
 */
function openServiceEditor(options: ServiceEditorOptions): void {
  let route = options.route
  let keyInput: HTMLInputElement | undefined
  let keyHint: HTMLElement | undefined
  let formHost: HTMLElement | undefined

  const renderForm = (): void => {
    if (!formHost) return
    formHost.replaceChildren()
    if (options.schema) renderSchemaForm(formHost, options.schema, route, () => undefined)
  }

  const refreshKeyHint = (): void => {
    if (!keyHint) return
    const ref = keyRefOf(route)
    if (ref === '') {
      keyHint.textContent = '填写后会存进托管凭据仓库。'
      return
    }
    keyHint.textContent = `会存为托管凭据「${ref}」；留空则沿用已有凭据或环境变量。`
    void options.hasCredential?.(ref).then((exists) => {
      if (!exists || !keyHint) return
      keyHint.textContent = `已检测到凭据「${ref}」，留空则继续使用。`
    }).catch(() => undefined)
  }

  const switchMode = (mode: 'preset' | 'custom'): void => {
    const presets = options.mode === 'preset' || options.mode === 'custom' ? options.presets : []
    const picked = mode === 'preset' ? presets[0] : undefined
    const initial = picked
      ? structuredClone(picked.route)
      : ((): Record<string, unknown> => {
        const value = options.schema ? defaultValueOf(options.schema) : {}
        return (typeof value === 'object' && value !== null && !Array.isArray(value)
          ? value
          : {}) as Record<string, unknown>
      })()
    closeSettingsModal()
    openServiceEditor({ ...options, mode, route: initial, title: mode === 'preset' ? '添加预设服务' : '添加自定义服务' })
  }

  openModalShell({
    title: options.title,
    confirmLabel: options.mode === 'edit' ? '保存' : '添加',
    buildBody(body) {
      if (options.mode !== 'edit') {
        const segments = document.createElement('div')
        segments.className = 'settings-segments'
        for (const [mode, label] of [['preset', '预设服务'], ['custom', '自定义服务']] as const) {
          const item = document.createElement('button')
          item.type = 'button'
          item.className = 'settings-segment'
          item.textContent = label
          item.dataset.action = `mode-${mode}`
          if (options.mode === mode) item.dataset.active = 'true'
          item.addEventListener('click', () => {
            if (options.mode === mode) return
            switchMode(mode)
          })
          segments.append(item)
        }
        body.append(segments)
      }

      if (options.mode === 'preset') {
        const field = document.createElement('div')
        field.className = 'settings-field'
        field.dataset.field = 'preset'
        const label = document.createElement('label')
        label.className = 'settings-field-label'
        label.textContent = '服务'
        const select = document.createElement('select')
        select.className = 'settings-select'
        select.dataset.action = 'preset-select'
        for (const preset of options.presets) {
          const option = document.createElement('option')
          option.value = preset.id
          option.textContent = preset.name
          option.title = preset.description ?? preset.id
          if (preset.id === route.providerId) option.selected = true
          select.append(option)
        }
        select.addEventListener('change', () => {
          const picked = options.presets.find((preset) => preset.id === select.value)
          if (!picked) return
          route = structuredClone(picked.route)
          renderForm()
          refreshKeyHint()
        })
        field.append(label, select)
        body.append(field)
      }

      const keyField = document.createElement('div')
      keyField.className = 'settings-field'
      keyField.dataset.field = 'apiKey'
      const keyLabel = document.createElement('label')
      keyLabel.className = 'settings-field-label'
      keyLabel.textContent = 'API Key'
      keyInput = document.createElement('input')
      keyInput.className = 'settings-input'
      keyInput.type = 'password'
      keyInput.autocomplete = 'off'
      keyInput.placeholder = '粘贴 API Key（留空则用已有凭据或环境变量）'
      keyInput.dataset.action = 'api-key'
      keyHint = document.createElement('div')
      keyHint.className = 'settings-field-hint'
      keyField.append(keyLabel, keyInput, keyHint)
      body.append(keyField)

      const details = document.createElement('details')
      details.className = 'settings-modal-advanced'
      details.open = options.mode === 'custom'
      const summary = document.createElement('summary')
      summary.textContent = '高级设置（地址、凭据引用、模型、思考档位）'
      formHost = document.createElement('div')
      formHost.className = 'settings-modal-advanced-body'
      details.append(summary, formHost)
      body.append(details)
      renderForm()
      refreshKeyHint()

      return async () => {
        const keyValue = keyInput?.value.trim() ?? ''
        const keyRef = keyRefOf(route)
        if (keyValue !== '' && keyRef !== '' && route.apiKeyEnv === undefined
          && route.apiKeyKey === undefined) {
          // 自定义路由没有预设，填了 key 就把引用名补进配置。
          route.apiKeyEnv = keyRef
        }
        return options.onSubmit({
          route,
          ...(keyValue !== '' && keyRef !== '' ? { keyRef, keyValue } : {}),
        })
      }
    },
    onSuccess: options.onSuccess,
  })
}

/** 删除前的确认弹窗。 */
function openConfirm(options: {
  title: string
  message: string
  confirmLabel: string
  onConfirm: () => Promise<string | undefined>
  onSuccess: () => void
}): void {
  openModalShell({
    title: options.title,
    confirmLabel: options.confirmLabel,
    buildBody(body) {
      const message = document.createElement('p')
      message.className = 'settings-hint'
      message.textContent = options.message
      body.append(message)
      return options.onConfirm
    },
    onSuccess: options.onSuccess,
  })
}

const plugin: UiPluginDefinition = {
  id: 'ui-settings',
  name: '设置',
  contributions: [{
    id: 'settings.topbar',
    slot: 'topbar',
    order: 10,
    chrome: 'none',
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      let overlay: HTMLElement | null = null
      let panelEl: HTMLElement | null = null
      let tabsEl: HTMLElement | null = null
      let contentEl: HTMLElement | null = null
      let pageCleanup: (() => void) | undefined
      let disposed = false
      let generation = 0

      /** 复用上一次渲染留下的抽屉 DOM；没有则返回 false。 */
      const claimPanel = (): boolean => {
        if (!settingsOpen || !panelDom) return false
        panelGeneration += 1
        generation = panelGeneration
        panelDom.generation = generation
        overlay = panelDom.overlay
        panelEl = panelDom.panel
        tabsEl = panelDom.tabs
        contentEl = panelDom.content
        return true
      }

      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'settings-hamburger'
      button.title = '设置'
      button.setAttribute('aria-label', '设置')
      button.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">'
        + '<path d="M2 4h12M2 8h12M2 12h12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'
        + '</svg>'
      mount.append(button)

      const setActive = (page: string): void => {
        activePage = page
        settingsScrollTop = 0
        if (contentEl) contentEl.scrollTop = 0
        void drawContent()
        drawTabs()
      }

      const clearPage = (): void => {
        if (!pageCleanup) return
        const cleanup = pageCleanup
        pageCleanup = undefined
        try {
          cleanup()
        } catch {
          // 自定义设置页清理失败不应影响设置本身。
        }
      }

      const drawTabs = (): void => {
        if (!tabsEl || disposed) return
        tabsEl.replaceChildren()

        const entries: Array<{ id: string; title: string }> = [
          { id: 'general', title: '通用' },
          { id: 'models', title: '模型' },
          { id: 'plugins', title: '插件' },
          ...context.settingsPages.map((page) => ({ id: `custom:${page.id}`, title: page.title })),
        ]

        for (const entry of entries) {
          const item = document.createElement('button')
          item.type = 'button'
          item.className = 'settings-tab'
          item.dataset.settingsPage = entry.id
          item.textContent = entry.title
          const active = activePage === entry.id
            || (entry.id === 'plugins' && activePage.startsWith('plugin:'))
          if (active) item.dataset.active = 'true'
          item.addEventListener('click', () => {
            setActive(entry.id)
          })
          tabsEl.append(item)
        }
      }

      const drawContent = async (): Promise<void> => {
        const content = contentEl
        if (!content || disposed) return
        const current = ++drawSeq
        // 抽屉 DOM 跨渲染复用，元素自身的滚动位置最可靠；新元素（重新打开）则沿用上次记住的值。
        const keepScroll = content.scrollTop > 0 ? content.scrollTop : settingsScrollTop
        const page = activePage

        // 先把异步数据取回来再动 DOM：已经弃用的闭包一旦先清空再等待，
        // 就会把新闭包刚画好的内容清掉。
        let plugins: UiPluginDescriptor[] | undefined
        let presets: UiLlmPreset[] | undefined
        if (page === 'plugins' || page.startsWith('plugin:') || page === 'models') {
          plugins = await context.plugins.list()
        }
        if (page === 'models') {
          try {
            presets = (await context.bridge?.listLlmPresets?.()) ?? []
          } catch {
            presets = []
          }
        }
        if (disposed || current !== drawSeq || contentEl !== content) return

        // 页面要重画了，任何还开着的弹窗都失去意义（它绑的是上一份草稿）。
        closeSettingsModal()
        clearPage()
        content.replaceChildren()

        if (page === 'models') {
          renderModels(content, plugins ?? [], presets ?? [])
        } else if (page === 'plugins') {
          renderPluginList(content, plugins ?? [])
        } else if (page.startsWith('plugin:')) {
          const id = page.slice('plugin:'.length)
          if ((plugins ?? []).some((item) => item.id === id)) {
            renderPluginDetail(content, id, plugins ?? [])
          } else {
            // 插件在当前工作区被隐藏（例如自身目录锁定沙箱插件）：退回插件列表。
            activePage = 'plugins'
            drawTabs()
            renderPluginList(content, plugins ?? [])
          }
        } else if (page.startsWith('custom:')) {
          renderCustomPage(content, page.slice('custom:'.length))
        } else {
          if (page !== 'general') activePage = 'general'
          renderGeneral(content)
        }

        content.scrollTop = keepScroll
      }

      const renderGeneral = (content: HTMLElement): void => {
        const title = document.createElement('h2')
        title.className = 'settings-title'
        title.textContent = '通用'
        const subtitle = document.createElement('p')
        subtitle.className = 'settings-subtitle'
        subtitle.textContent = '外观、布局与工作区行为设置。'
        content.append(title, subtitle)

        const themeSection = document.createElement('div')
        themeSection.className = 'settings-section'
        const themeLabel = document.createElement('p')
        themeLabel.className = 'settings-label'
        themeLabel.textContent = '外观'
        const themeGroup = document.createElement('div')
        themeGroup.className = 'settings-theme-group'
        const themeButtons: HTMLButtonElement[] = []
        const markTheme = (mode: UiThemeMode): void => {
          for (const button of themeButtons) {
            if (button.dataset.themeMode === mode) button.dataset.active = 'true'
            else delete button.dataset.active
          }
        }
        for (const mode of ['dark', 'light', 'auto'] as const) {
          const button = document.createElement('button')
          button.type = 'button'
          button.className = 'settings-theme-btn'
          button.dataset.settingsTheme = mode
          button.dataset.themeMode = mode
          button.title = THEME_LABELS[mode]
          button.innerHTML = `${THEME_ICONS[mode]}<span>${THEME_LABELS[mode]}</span>`
          button.addEventListener('click', () => {
            context.ui.setThemeMode(mode)
            markTheme(mode)
          })
          themeButtons.push(button)
          themeGroup.append(button)
        }
        markTheme(context.ui.getThemeMode())
        const themeHint = document.createElement('p')
        themeHint.className = 'settings-hint'
        themeHint.textContent = '自动：19:00–08:00 使用深色，其余时间使用浅色。'
        themeSection.append(themeLabel, themeGroup, themeHint)

        const layoutSection = document.createElement('div')
        layoutSection.className = 'settings-section'
        const layoutLabel = document.createElement('p')
        layoutLabel.className = 'settings-label'
        layoutLabel.textContent = '活动布局'
        const layouts = context.ui.listLayouts()
        if (layouts.length === 0) {
          const hint = document.createElement('p')
          hint.className = 'settings-hint'
          hint.textContent = '没有可用布局，请启用一个布局插件。'
          layoutSection.append(layoutLabel, hint)
        } else {
          const select = document.createElement('select')
          select.className = 'settings-select'
          select.dataset.settingsControl = 'layout'
          const current = context.ui.getActiveLayoutId() ?? layouts[0]?.id ?? ''
          for (const layout of layouts) {
            const option = document.createElement('option')
            option.value = layout.id
            option.textContent = layout.id
            if (layout.id === current) option.selected = true
            select.append(option)
          }
          select.addEventListener('change', () => {
            void context.ui.setActiveLayout(select.value || null)
          })
          const hint = document.createElement('p')
          hint.className = 'settings-hint'
          hint.textContent = '布局切换会立即重建面板。'
          layoutSection.append(layoutLabel, select, hint)
        }

        const watchSection = document.createElement('div')
        watchSection.className = 'settings-section'
        const watchLabel = document.createElement('p')
        watchLabel.className = 'settings-label'
        watchLabel.textContent = '工作区监听'
        const watchRow = document.createElement('label')
        watchRow.className = 'settings-toggle'
        const watchBox = document.createElement('input')
        watchBox.type = 'checkbox'
        watchBox.dataset.settingsControl = 'watch-workspace'
        watchBox.disabled = true
        const watchText = document.createElement('span')
        watchText.className = 'settings-toggle-text'
        watchText.textContent = '监听工作区文件变化'
        watchRow.append(watchBox, watchText)
        const watchHint = document.createElement('p')
        watchHint.className = 'settings-hint'
        watchHint.textContent = '默认关闭，按需开启。打开后文件树与预览会跟随磁盘变化（含脚本生成的文件）；'
          + '关闭后需要手动刷新。构建产物多的项目建议保持关闭。'
        watchSection.append(watchLabel, watchRow, watchHint)

        void context.ui.getWatchWorkspace().then((enabled) => {
          if (!watchBox.isConnected) return
          watchBox.checked = enabled
          watchBox.disabled = false
        }).catch(() => {
          if (watchBox.isConnected) watchBox.disabled = false
        })

        watchBox.addEventListener('change', () => {
          const next = watchBox.checked
          watchBox.disabled = true
          void context.ui.setWatchWorkspace(next).then(() => {
            if (watchBox.isConnected) watchBox.disabled = false
          }).catch((error: unknown) => {
            if (!watchBox.isConnected) return
            watchBox.checked = !next
            watchBox.disabled = false
            watchHint.textContent = `保存失败: ${error instanceof Error ? error.message : String(error)}`
          })
        })

        content.append(themeSection, layoutSection, watchSection)
      }

      /**
       * 「模型」页：直接渲染 provider 插件的配置。
       * 这里不认具体插件——凡是 kind=provider 且有 routes 数组的都会出现；
       * 服务端点既可以来自插件声明的预设目录，也可以自定义填写。
       */
      const renderModels = (
        content: HTMLElement,
        plugins: UiPluginDescriptor[],
        presets: readonly UiLlmPreset[],
      ): void => {
        const title = document.createElement('h2')
        title.className = 'settings-title'
        title.textContent = '模型'
        const subtitle = document.createElement('p')
        subtitle.className = 'settings-subtitle'
        subtitle.textContent = '点「添加模型服务」：预设只要选厂家 + 填 API Key，地址与模型自动带出；自定义才需要逐项填写。'
        content.append(title, subtitle)

        const providers = plugins.filter(isModelProvider)
        if (providers.length === 0) {
          const hint = document.createElement('p')
          hint.className = 'settings-hint'
          hint.textContent = '没有可配置的 provider 插件。'
          content.append(hint)
          return
        }

        for (const info of providers) content.append(renderProviderConfig(info, presets))
      }

      const renderProviderConfig = (
        info: UiPluginDescriptor,
        presets: readonly UiLlmPreset[],
      ): HTMLElement => {
        const section = document.createElement('div')
        section.className = 'settings-section'

        const head = document.createElement('div')
        head.className = 'settings-array-head'
        const name = document.createElement('div')
        name.className = 'settings-plugin-name'
        name.textContent = info.name ?? info.id
        const badge = document.createElement('span')
        badge.className = 'settings-badge'
        badge.textContent = info.enabled ? '已启用' : '已禁用'
        name.append(badge)
        const status = document.createElement('span')
        status.className = 'settings-hint'
        status.textContent = info.description ?? ''
        head.append(name, status)
        section.append(head)

        if (!info.enabled) {
          const hint = document.createElement('p')
          hint.className = 'settings-hint'
          hint.textContent = '插件当前被禁用：保存后请把它启用，模型才会注册到路由。'
          section.append(hint)
        }

        const draft = structuredClone(info.config ?? {}) as Record<string, unknown>
        const routeItemSchema = info.configSchema?.properties?.routes?.items
        const mine = presets.filter((preset) => preset.pluginId === info.id)
        const routeList = (): Array<Record<string, unknown>> => {
          if (!Array.isArray(draft.routes)) draft.routes = []
          return draft.routes as Array<Record<string, unknown>>
        }

        /** 每个动作都立即写回并重载内核；界面随后按新的插件描述重画。 */
        const commit = async (): Promise<string | undefined> => {
          try {
            const result = await context.plugins.setConfig(info.id, draft)
            if (!result.reloaded) return '配置已保存，但内核没有重载，请重启应用后生效。'
            context.events.emit('llm/models-changed', { pluginId: info.id })
            return undefined
          } catch (error) {
            return error instanceof Error ? error.message : String(error)
          }
        }

        const submitRoute = (index: number | undefined) => async (payload: {
          route: Record<string, unknown>
          keyRef?: string
          keyValue?: string
        }): Promise<string | undefined> => {
          if (payload.keyRef && payload.keyValue) {
            try {
              await context.bridge?.setCredential?.(payload.keyRef, payload.keyValue)
            } catch (error) {
              return `保存 API Key 失败：${error instanceof Error ? error.message : String(error)}`
            }
          }
          if (index === undefined) routeList().push(payload.route)
          else routeList()[index] = payload.route
          return commit()
        }

        const hasCredential = context.bridge?.hasCredential
          ? (ref: string): Promise<boolean> => context.bridge!.hasCredential!(ref)
          : undefined

        const toolbar = document.createElement('div')
        toolbar.className = 'settings-section'
        const add = document.createElement('button')
        add.type = 'button'
        add.className = 'settings-button-small settings-button-primary'
        add.textContent = '添加模型服务'
        add.dataset.action = 'add-service'
        add.addEventListener('click', () => {
          // 已配置的预设不再出现在候选里，避免同一个 providerId 加两遍。
          const used = new Set(
            routeList()
              .map((route) => (typeof route?.providerId === 'string' ? route.providerId : ''))
              .filter((id) => id !== ''),
          )
          const available = mine.filter((preset) => !used.has(preset.id))
          const first = available[0]
          const fallback = (): Record<string, unknown> => {
            const value = routeItemSchema ? defaultValueOf(routeItemSchema) : {}
            return (typeof value === 'object' && value !== null && !Array.isArray(value)
              ? value
              : {}) as Record<string, unknown>
          }
          openServiceEditor({
            title: '添加模型服务',
            mode: first ? 'preset' : 'custom',
            presets: available,
            route: first ? structuredClone(first.route) : fallback(),
            schema: routeItemSchema,
            ...(hasCredential ? { hasCredential } : {}),
            onSubmit: submitRoute(undefined),
            onSuccess: () => {
              void drawContent()
            },
          })
        })
        const addHint = document.createElement('p')
        addHint.className = 'settings-hint'
        addHint.textContent = mine.length > 0
          ? '从下拉框选服务厂家、填 API Key 即可；预设没有的服务可以切到自定义。'
          : '这个协议没有预设，请自定义填写地址与模型。'
        toolbar.append(add, addHint)

        const listBox = document.createElement('div')
        const renderRoutes = (): void => {
          listBox.replaceChildren()
          const routes = routeList()
          if (routes.length === 0) {
            const empty = document.createElement('p')
            empty.className = 'settings-hint'
            empty.textContent = '还没有服务端点。'
            listBox.append(empty)
            return
          }

          routes.forEach((route, index) => {
            const row = document.createElement('div')
            row.className = 'settings-route-row'

            const main = document.createElement('div')
            main.className = 'settings-route-main'
            const name = document.createElement('div')
            name.className = 'settings-route-name'
            name.textContent = routeName(route)
            const meta = document.createElement('div')
            meta.className = 'settings-route-meta'
            meta.textContent = routeMeta(route)
            main.append(name, meta)

            const actions = document.createElement('div')
            actions.className = 'settings-route-actions'
            const edit = document.createElement('button')
            edit.type = 'button'
            edit.className = 'settings-button-small'
            edit.textContent = '编辑'
            edit.dataset.action = 'edit-route'
            edit.addEventListener('click', () => {
              openServiceEditor({
                title: `编辑 ${routeName(route)}`,
                mode: 'edit',
                presets: mine,
                route: structuredClone(route),
                schema: routeItemSchema,
                ...(hasCredential ? { hasCredential } : {}),
                onSubmit: submitRoute(index),
                onSuccess: () => {
                  void drawContent()
                },
              })
            })
            const remove = document.createElement('button')
            remove.type = 'button'
            remove.className = 'settings-button-small settings-remove'
            remove.textContent = '删除'
            remove.dataset.action = 'remove-route'
            remove.addEventListener('click', () => {
              openConfirm({
                title: `删除 ${routeName(route)}？`,
                message: '删除后这个服务不再出现在模型列表里；它用到的凭据会保留。',
                confirmLabel: '删除',
                onConfirm: async () => {
                  routeList().splice(index, 1)
                  return commit()
                },
                onSuccess: () => {
                  void drawContent()
                },
              })
            })
            actions.append(edit, remove)
            row.append(main, actions)
            listBox.append(row)
          })
        }
        renderRoutes()

        section.append(toolbar, listBox)
        return section
      }

      const renderPluginList = (content: HTMLElement, plugins: UiPluginDescriptor[]): void => {
        const title = document.createElement('h2')
        title.className = 'settings-title'
        title.textContent = '插件'
        const subtitle = document.createElement('p')
        subtitle.className = 'settings-subtitle'
        subtitle.textContent = '所有界面插件与内核插件的统一入口。'
        content.append(title, subtitle)

        const groups: Array<[string, string]> = [
          ['ui', '界面'],
          ['tool', '工具'],
          ['provider', '服务'],
          ['agent', '智能体'],
          ['asset', '资源'],
        ]

        // 折叠状态按类目持久化：默认展开，用户折叠过的类目记住。
        const COLLAPSE_KEY = 'sigma:settings:plugin-collapsed'
        const readCollapsed = (): Set<string> => {
          try {
            const raw = localStorage.getItem(COLLAPSE_KEY)
            if (!raw) return new Set()
            const parsed = JSON.parse(raw)
            return new Set(Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [])
          } catch {
            return new Set()
          }
        }
        const writeCollapsed = (set: Set<string>): void => {
          try {
            localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...set]))
          } catch {
            /* 忽略存储失败 */
          }
        }
        const collapsed = readCollapsed()

        const searchWrap = document.createElement('div')
        searchWrap.className = 'settings-search-wrap'
        const search = document.createElement('input')
        search.type = 'search'
        search.className = 'settings-search'
        search.placeholder = '搜索插件（名称 / id / 描述）…'
        search.setAttribute('aria-label', '搜索插件')
        search.value = pluginSearchQuery
        search.addEventListener('input', () => {
          pluginSearchQuery = search.value
        })
        searchWrap.append(search)
        content.append(searchWrap)

        const listHost = document.createElement('div')
        content.append(listHost)

        const haystack = (info: UiPluginDescriptor): string =>
          [info.name, info.id, info.description, info.kind, info.version, info.source]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()

        const drawGroups = (): void => {
          listHost.innerHTML = ''
          const tokens = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
          const searching = tokens.length > 0
          const matches = (info: UiPluginDescriptor): boolean =>
            !searching || tokens.every((token) => haystack(info).includes(token))

          let shown = 0
          for (const [kind, label] of groups) {
            const all = plugins.filter((item) => (item.kind ?? 'tool') === kind)
            if (all.length === 0) continue
            const group = all.filter(matches)
            // 搜索时隐藏没有命中的类目
            if (searching && group.length === 0) continue

            const section = document.createElement('div')
            section.className = 'settings-section'
            // 搜索时强制展开，保证命中结果可见
            const isCollapsed = !searching && collapsed.has(kind)
            section.dataset.collapsed = String(isCollapsed)

            const head = document.createElement('button')
            head.type = 'button'
            head.className = 'settings-section-head'
            head.setAttribute('aria-expanded', String(!isCollapsed))

            const chevron = document.createElement('span')
            chevron.className = 'settings-section-chevron'
            chevron.textContent = '▾'
            const headLabel = document.createElement('span')
            headLabel.textContent = label
            const count = document.createElement('span')
            count.className = 'settings-section-count'
            count.textContent = searching ? `${group.length} / ${all.length}` : String(all.length)
            head.append(chevron, headLabel, count)
            head.addEventListener('click', () => {
              if (searching) return
              if (collapsed.has(kind)) collapsed.delete(kind)
              else collapsed.add(kind)
              writeCollapsed(collapsed)
              const nowCollapsed = collapsed.has(kind)
              section.dataset.collapsed = String(nowCollapsed)
              head.setAttribute('aria-expanded', String(!nowCollapsed))
            })
            section.append(head)

            const body = document.createElement('div')
            body.className = 'settings-section-body'
            for (const info of group) {
              body.append(renderPluginRow(info))
            }
            section.append(body)
            listHost.append(section)
            shown += group.length
          }

          if (shown === 0) {
            const empty = document.createElement('p')
            empty.className = 'settings-section-empty'
            empty.textContent = searching ? `没有匹配「${search.value.trim()}」的插件。` : '没有插件。'
            listHost.append(empty)
          }
        }

        search.addEventListener('input', drawGroups)
        drawGroups()
      }

      const renderPluginRow = (info: UiPluginDescriptor): HTMLElement => {
        const row = document.createElement('div')
        row.className = 'settings-plugin-row'

        const main = document.createElement('div')
        main.className = 'settings-plugin-main'
        const name = document.createElement('div')
        name.className = 'settings-plugin-name'
        name.textContent = info.name ?? info.id
        const badges = document.createElement('span')
        badges.className = 'settings-badge'
        badges.textContent = info.source === 'ui' ? '界面' : '内核'
        name.append(badges)

        const meta = document.createElement('div')
        meta.className = 'settings-plugin-meta'
        meta.textContent = `${info.version ?? '0.0.0'} · ${info.kind ?? 'unknown'} · ${info.runtime ?? 'node'}${info.status ? ` · ${info.status}` : ''}`

        const desc = document.createElement('div')
        desc.className = 'settings-plugin-desc'
        desc.textContent = info.description || info.id

        main.append(name, meta, desc)
        if (info.error) {
          const failure = document.createElement('div')
          failure.className = 'settings-plugin-desc'
          failure.textContent = `失败原因：${info.error}`
          main.append(failure)
        }

        const actions = document.createElement('div')
        actions.className = 'settings-plugin-actions'

        const checkLabel = document.createElement('label')
        checkLabel.className = 'settings-check'
        const checkbox = document.createElement('input')
        checkbox.type = 'checkbox'
        checkbox.checked = info.enabled
        checkbox.disabled = info.locked
        checkbox.addEventListener('change', () => {
          void (async () => {
            try {
              const result = await context.plugins.setEnabled(info.id, checkbox.checked)
              if (result.restartRequired) {
                context.log(`${info.name ?? info.id} 已保存，重启后生效`)
              }
              await drawContent()
              drawTabs()
            } catch (error) {
              checkbox.checked = !checkbox.checked
              context.log(`切换插件失败: ${error instanceof Error ? error.message : String(error)}`)
            }
          })()
        })
        checkLabel.append(checkbox, document.createTextNode('启用'))
        actions.append(checkLabel)

        const detailButton = document.createElement('button')
        detailButton.type = 'button'
        detailButton.className = 'settings-button-small'
        detailButton.textContent = '详情'
        detailButton.addEventListener('click', () => {
          setActive(`plugin:${info.id}`)
        })
        actions.append(detailButton)

        row.append(main, actions)
        return row
      }

      const renderPluginDetail = (
        content: HTMLElement,
        id: string,
        plugins: UiPluginDescriptor[],
      ): void => {
        const info = plugins.find((item) => item.id === id)

        const back = document.createElement('button')
        back.type = 'button'
        back.className = 'settings-back'
        back.textContent = '← 插件列表'
        back.addEventListener('click', () => setActive('plugins'))
        content.append(back)

        if (!info) {
          const missing = document.createElement('p')
          missing.className = 'settings-hint'
          missing.textContent = `插件不存在: ${id}`
          content.append(missing)
          return
        }

        const title = document.createElement('h2')
        title.className = 'settings-title'
        title.textContent = info.name ?? info.id
        const subtitle = document.createElement('p')
        subtitle.className = 'settings-subtitle'
        subtitle.textContent = `${info.id} · ${info.version ?? '0.0.0'} · ${info.kind ?? 'unknown'} · ${info.runtime ?? 'node'}`
        const desc = document.createElement('p')
        desc.className = 'settings-hint'
        desc.textContent = info.description || '该插件没有提供描述。'
        content.append(title, subtitle, desc)

        const enableRow = document.createElement('label')
        enableRow.className = 'settings-check'
        const checkbox = document.createElement('input')
        checkbox.type = 'checkbox'
        checkbox.checked = info.enabled
        checkbox.disabled = info.locked
        checkbox.addEventListener('change', () => {
          void (async () => {
            try {
              const result = await context.plugins.setEnabled(info.id, checkbox.checked)
              if (result.restartRequired) {
                note.textContent = '已保存，重启后生效。'
              }
            } catch (error) {
              checkbox.checked = !checkbox.checked
              note.textContent = error instanceof Error ? error.message : String(error)
            }
          })()
        })
        enableRow.append(checkbox, document.createTextNode(info.locked ? '启用（内置，不可关闭）' : '启用'))
        content.append(enableRow)

        const note = document.createElement('p')
        note.className = 'settings-note'

        if (!info.configSchema) {
          const hint = document.createElement('p')
          hint.className = 'settings-hint'
          hint.textContent = '该插件没有可配置项。'
          content.append(hint)
          return
        }

        const draft = structuredClone(info.config ?? {}) as Record<string, unknown>

        let modelsPromise: Promise<UiModelInfo[]> | undefined
        const loadModels = (): Promise<UiModelInfo[]> => {
          if (!modelsPromise) {
            modelsPromise = (context.bridge?.listModels?.() ?? Promise.resolve([])).catch(() => [])
          }
          return modelsPromise
        }

        const renderModelPicker = (fieldKey: string, field: UiJsonSchema): HTMLElement => {
          const wrapper = document.createElement('div')
          wrapper.className = 'settings-field'
          wrapper.dataset.field = fieldKey
          const label = document.createElement('label')
          label.className = 'settings-field-label'
          label.textContent = field.title ?? fieldKey
          wrapper.append(label)
          if (field.description) {
            const hint = document.createElement('div')
            hint.className = 'settings-field-hint'
            hint.textContent = field.description
            wrapper.append(hint)
          }
          const controls = document.createElement('div')
          controls.className = 'settings-row'
          const loading = document.createElement('span')
          loading.className = 'settings-hint'
          loading.textContent = '正在加载模型列表…'
          controls.append(loading)
          wrapper.append(controls)

          void loadModels().then((models) => {
            if (!wrapper.isConnected) return
            controls.replaceChildren()
            if (models.length === 0) {
              controls.remove()
              const fallback = document.createElement('div')
              wrapper.append(fallback)
              renderSchemaForm(fallback, { type: 'object', properties: { [fieldKey]: field } }, draft, () => undefined)
              return
            }
            const current = draft[fieldKey] && typeof draft[fieldKey] === 'object' && !Array.isArray(draft[fieldKey])
              ? draft[fieldKey] as Record<string, unknown>
              : {}
            const currentProvider = typeof current.provider === 'string' ? current.provider : ''
            const currentModel = typeof current.model === 'string' ? current.model : ''
            const currentReasoning = typeof current.reasoning === 'string' ? current.reasoning : ''
            const keyOf = (provider: string, model: string): string => `${provider}\u0000${model}`
            const modelByKey = new Map<string, UiModelInfo>()
            for (const model of models) modelByKey.set(keyOf(model.provider, model.id), model)

            const modelSelect = document.createElement('select')
            modelSelect.className = 'settings-select'
            modelSelect.dataset.control = `${fieldKey}-model`
            modelSelect.title = field.title ?? '选择模型'
            const placeholder = document.createElement('option')
            placeholder.value = ''
            placeholder.textContent = '未选择（留空）'
            modelSelect.append(placeholder)

            const byProvider = new Map<string, { label: string; items: UiModelInfo[] }>()
            for (const model of models) {
              const groupKey = model.provider
              const group = byProvider.get(groupKey) ?? { label: model.providerName ?? model.provider, items: [] }
              group.items.push(model)
              byProvider.set(groupKey, group)
            }
            for (const group of byProvider.values()) {
              const optgroup = document.createElement('optgroup')
              optgroup.label = group.label
              for (const model of group.items) {
                const option = document.createElement('option')
                option.value = keyOf(model.provider, model.id)
                const multiplier = modelMultiplierLabel(model.displayMultiplier)
                const display = model.name && model.name !== model.id ? `${model.name}（${model.id}）` : model.id
                option.textContent = `${display}${multiplier ? ` · ${multiplier}` : ''}`
                optgroup.append(option)
              }
              modelSelect.append(optgroup)
            }
            const currentKey = currentProvider && currentModel ? keyOf(currentProvider, currentModel) : ''
            if (currentKey && !modelByKey.has(currentKey)) {
              const optgroup = document.createElement('optgroup')
              optgroup.label = '当前配置（不在可用模型列表）'
              const option = document.createElement('option')
              option.value = currentKey
              option.textContent = `${currentProvider}/${currentModel}${currentReasoning ? `（${currentReasoning}）` : ''}`
              optgroup.append(option)
              modelSelect.append(optgroup)
            }
            modelSelect.value = currentKey

            const reasoningSelect = document.createElement('select')
            reasoningSelect.className = 'settings-select'
            reasoningSelect.dataset.control = `${fieldKey}-reasoning`
            reasoningSelect.title = '思考档位'
            controls.append(modelSelect, reasoningSelect)

            const writeValue = (provider: string, model: string, reasoning: string): void => {
              if (!provider || !model) return
              draft[fieldKey] = {
                ...(current && typeof current === 'object' ? current : {}),
                provider,
                model,
                reasoning,
              }
            }

            const renderReasoningOptions = (modelInfo: UiModelInfo | undefined, value: string): void => {
              const efforts = modelInfo?.reasoningEfforts ?? []
              reasoningSelect.replaceChildren()
              const defaultOption = document.createElement('option')
              defaultOption.value = ''
              defaultOption.textContent = '默认思考档位'
              reasoningSelect.append(defaultOption)
              for (const effort of efforts) {
                const option = document.createElement('option')
                option.value = effort
                option.textContent = effort
                reasoningSelect.append(option)
              }
              if (value && !efforts.includes(value)) {
                const option = document.createElement('option')
                option.value = value
                option.textContent = `当前：${value}`
                reasoningSelect.append(option)
              }
              reasoningSelect.value = value
            }

            renderReasoningOptions(modelByKey.get(currentKey), currentReasoning)

            modelSelect.addEventListener('change', () => {
              const selected = modelByKey.get(modelSelect.value)
              if (!selected) {
                if (modelSelect.value === '') {
                  delete draft[fieldKey]
                  renderReasoningOptions(undefined, '')
                }
                return
              }
              const efforts = selected.reasoningEfforts ?? []
              const previousReasoning = reasoningSelect.value
              const fallbackReasoning = previousReasoning && efforts.includes(previousReasoning)
                ? previousReasoning
                : selected.defaultReasoning && efforts.includes(selected.defaultReasoning)
                  ? selected.defaultReasoning
                  : ''
              renderReasoningOptions(selected, fallbackReasoning)
              writeValue(selected.provider, selected.id, fallbackReasoning)
            })
            reasoningSelect.addEventListener('change', () => {
              const selected = modelByKey.get(modelSelect.value)
              if (!selected) return
              writeValue(selected.provider, selected.id, reasoningSelect.value)
            })
          })
          return wrapper
        }

        const modelFields: Array<[string, UiJsonSchema]> = []
        const schemaForForm = structuredClone(info.configSchema) as UiJsonSchema
        if (schemaForForm.properties) {
          for (const [key, field] of Object.entries(schemaForForm.properties)) {
            if (!isModelSelectorSchema(field)) continue
            modelFields.push([key, field])
            delete schemaForForm.properties[key]
          }
        }
        if (modelFields.length > 0) {
          const modelSection = document.createElement('div')
          modelSection.className = 'settings-section'
          for (const [key, field] of modelFields) modelSection.append(renderModelPicker(key, field))
          content.append(modelSection)
        }

        const form = document.createElement('div')
        form.className = 'settings-section'
        const hasFormFields = Object.keys(schemaForForm.properties ?? {}).length > 0
        if (hasFormFields) {
          renderSchemaForm(form, schemaForForm, draft, () => undefined)
          content.append(form)
        }

        const footer = document.createElement('div')
        footer.className = 'settings-footer'
        const save = document.createElement('button')
        save.type = 'button'
        save.className = 'settings-button-small'
        save.textContent = '保存配置'
        save.addEventListener('click', () => {
          void (async () => {
            try {
              const result = await context.plugins.setConfig(info.id, draft)
              note.textContent = describeSave(result)
              if (result.reloaded) context.events.emit('llm/models-changed', { pluginId: info.id })
              // UI 插件保存后会就地重载；重新拉取描述，表单显示新的有效配置。
              if (info.source === 'ui') await drawContent()
            } catch (error) {
              note.textContent = error instanceof Error ? error.message : String(error)
            }
          })()
        })
        const hint = document.createElement('span')
        hint.className = 'settings-hint'
        hint.textContent = info.source === 'kernel'
          ? '保存后内核会就地重新加载。'
          : '保存后界面插件会就地重新加载。'
        footer.append(save, hint, note)
        content.append(footer)
      }

      const renderCustomPage = (content: HTMLElement, id: string): void => {
        const page = context.settingsPages.find((item) => item.id === id)
        if (!page) {
          const missing = document.createElement('p')
          missing.className = 'settings-hint'
          missing.textContent = `设置页不存在: ${id}`
          content.append(missing)
          return
        }
        const title = document.createElement('h2')
        title.className = 'settings-title'
        title.textContent = page.title
        content.append(title)
        const cleanup = page.render(content, context)
        if (typeof cleanup === 'function') pageCleanup = cleanup
      }

      /**
       * 关闭抽屉。只看模块级状态，不看本次渲染的 generation：
       * 抽屉 DOM 会跨渲染复用，旧闭包里的按钮也必须能关掉它。
       */
      const hide = (): void => {
        settingsOpen = false
        closeSettingsModal()
        clearPage()
        const dom = panelDom
        panelDom = null
        overlay = null
        panelEl = null
        tabsEl = null
        contentEl = null
        dom?.overlay.remove()
      }

      const showOverlay = (): void => {
        // 判断依据只能是模块级状态：抽屉可能被别的闭包关掉，闭包自己的 overlay 变量已经过期。
        if (panelDom) return
        overlay = document.createElement('div')
        overlay.className = 'settings-overlay'
        overlay.dataset.open = 'false'

        const backdrop = document.createElement('div')
        backdrop.className = 'settings-backdrop'
        backdrop.addEventListener('click', hide)

        // 侧边呼入：面板从左侧滑入，和 Sigma 本体的 sidebar 一致。
        const panel = document.createElement('div')
        panel.className = 'settings-panel'
        panel.dataset.open = 'false'
        panelEl = panel

        const head = document.createElement('div')
        head.className = 'settings-head'
        const title = document.createElement('span')
        title.textContent = '设置'
        const close = document.createElement('button')
        close.type = 'button'
        close.className = 'settings-close'
        close.textContent = '×'
        close.addEventListener('click', hide)
        head.append(title, close)

        tabsEl = document.createElement('div')
        tabsEl.className = 'settings-tabs'

        contentEl = document.createElement('div')
        contentEl.className = 'settings-content'
        contentEl.addEventListener('scroll', () => {
          // 内容未撑开时的 scrollTop 会被浏览器夹到 0，不能覆盖已保存的位置。
          if (!contentEl) return
          if (contentEl.scrollHeight <= contentEl.clientHeight + 1) return
          settingsScrollTop = contentEl.scrollTop
        })

        panel.append(head, tabsEl, contentEl)
        overlay.append(backdrop, panel)
        document.body.append(overlay)

        panelGeneration += 1
        generation = panelGeneration
        panelDom = { overlay, panel, tabs: tabsEl, content: contentEl, generation }

        drawTabs()
        void drawContent()

        // 先挂载再置为打开，保证 transform 过渡能触发。
        requestAnimationFrame(() => {
          if (!overlay || !panelEl) return
          overlay.dataset.open = 'true'
          panelEl.dataset.open = 'true'
        })
      }

      const show = (): void => {
        settingsOpen = true
        if (claimPanel()) {
          drawTabs()
          void drawContent()
          return
        }
        showOverlay()
      }

      button.addEventListener('click', () => {
        if (settingsOpen) hide()
        else show()
      })

      const onKeydown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape' && settingsOpen) hide()
      }
      document.addEventListener('keydown', onKeydown)

      const offWorkspace = context.events.on('workspace/changed', () => {
        if (!settingsOpen) return
        drawTabs()
        void drawContent()
      })

      if (settingsOpen) show()

      return () => {
        disposed = true
        offWorkspace()
        document.removeEventListener('keydown', onKeydown)
        removeStyle()
        mount.replaceChildren()
        if (!settingsOpen || !panelDom) return
        // 抽屉留在 body 上等下一次渲染接手；若插件被卸载则自动清理。
        const dom = panelDom
        const myGeneration = generation
        setTimeout(() => {
          if (panelDom !== dom || dom.generation !== myGeneration) return
          dom.overlay.remove()
          panelDom = null
          settingsOpen = false
        }, 200)
      }
    },
  }],
}

export default plugin

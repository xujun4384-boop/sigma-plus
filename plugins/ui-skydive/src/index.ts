import type { UiContext, UiModelInfo, UiPluginDefinition } from '@sigma-plus/ui'

/**
 * Skydive 入口：顶栏右侧按钮 + 预览区控制页。
 *
 * 普通聊天界面不做任何修改；点击按钮后在预览区打开 Skydive 控制页，
 * 「进入 Skydive 模式」会把 MiniSkydive 的悬浮条叫出来、把 Sigma 主窗口收到系统托盘。
 */

interface SkydiveEnv {
  ok?: boolean
  installDir?: string
  issues?: string[]
}

interface SkydiveStatus {
  enabled?: boolean
  state?: 'stopped' | 'starting' | 'running' | 'error' | string
  port?: number
  installDir?: string
  brainPid?: number
  uiPid?: number
  lastError?: string
  env?: SkydiveEnv
  model?: { provider?: string; model?: string; reasoning?: string }
  audioDevice?: string
  logsDir?: string
}

interface SkydiveAudioDevice {
  index: number
  name: string
  hostapi?: number
  isDefault?: boolean
}

const STYLE = `
.sk-btn {
  display: inline-flex; align-items: center; gap: 5px;
  height: 22px; padding: 0 9px; border-radius: 999px;
  border: 1px solid var(--border); background: var(--surface-muted);
  color: var(--text); font-size: 11px; line-height: 22px; white-space: nowrap;
  cursor: pointer; user-select: none;
}
.sk-btn:hover { border-color: var(--brand); color: var(--brand-text); }
.sk-dot { width: 7px; height: 7px; border-radius: 50%; background: #9aa0a6; flex: none; }
.sk-btn[data-state="running"] .sk-dot { background: #2ea121; }
.sk-btn[data-state="starting"] .sk-dot { background: var(--brand); animation: sk-pulse 1s ease-in-out infinite; }
.sk-btn[data-state="error"] .sk-dot { background: #e8463a; }
@keyframes sk-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
.skp { display: flex; flex-direction: column; gap: 12px; padding: 14px 16px; font-size: 12px; color: var(--text); overflow: auto; min-height: 0; }
.skp-head { display: flex; align-items: center; gap: 8px; }
.skp-title { margin: 0; font-size: 14px; font-weight: 600; }
.skp-pill { padding: 1px 8px; border-radius: 999px; font-size: 11px; background: var(--surface-muted); color: var(--text-muted); }
.skp-pill[data-state="running"] { color: #2ea121; }
.skp-pill[data-state="starting"] { color: var(--brand-text); }
.skp-pill[data-state="error"] { color: #e8463a; }
.skp-card { border: 1px solid var(--border); border-radius: 9px; padding: 10px 12px; background: var(--surface); display: flex; flex-direction: column; gap: 8px; }
.skp-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.skp-label { color: var(--text-muted); min-width: 76px; }
.skp-text { color: var(--text); overflow-wrap: anywhere; }
.skp-muted { color: var(--text-muted); font-size: 11px; line-height: 1.6; margin: 0; overflow-wrap: anywhere; }
.skp-error { color: #c43a2f; }
.skp-ok { color: #2ea121; }
.skp-select { max-width: 280px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); color: var(--text); font: inherit; font-size: 12px; padding: 4px 6px; }
.skp-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.skp-primary {
  border: 1px solid var(--brand); border-radius: 8px; background: var(--brand); color: #fff;
  font: inherit; font-size: 12px; padding: 6px 14px; cursor: pointer;
}
.skp-primary:hover:not(:disabled) { filter: brightness(1.05); }
.skp-secondary {
  border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--text);
  font: inherit; font-size: 12px; padding: 6px 12px; cursor: pointer;
}
.skp-secondary:hover:not(:disabled) { border-color: var(--brand); color: var(--brand-text); }
.skp-primary:disabled, .skp-secondary:disabled { opacity: .5; cursor: default; }
`

/** 是否正在等待 Skydive 模式结束（关闭悬浮条后自动把 Sigma 窗口叫回来）。 */
let modeArmed = false

async function invoke<T>(context: UiContext, operation: string, payload: unknown = {}): Promise<T> {
  const bridge = context.bridge
  if (!bridge?.invokePlugin) throw new Error('当前环境不支持插件调用')
  return await bridge.invokePlugin('skydive', operation, payload) as T
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function openPanel(context: UiContext): void {
  context.events.emit('preview/view', {
    id: 'skydive',
    title: 'Skydive',
    render: (container: HTMLElement) => renderSkydivePanel(container, context),
  })
}

function renderSkydivePanel(container: HTMLElement, context: UiContext): () => void {
  const removeStyle = context.addStyle(STYLE)
  const root = document.createElement('div')
  root.className = 'skp'

  const head = document.createElement('div')
  head.className = 'skp-head'
  const title = document.createElement('h2')
  title.className = 'skp-title'
  title.textContent = 'Skydive 实时桌面助手'
  const pill = document.createElement('span')
  pill.className = 'skp-pill'
  head.append(title, pill)

  const intro = document.createElement('p')
  intro.className = 'skp-muted'
  intro.textContent = '进入后，MiniSkydive 的悬浮条与点击穿透标注层会出现在屏幕上；Sigma 主窗口会收到系统托盘。关闭悬浮条或点击托盘图标可回到 Sigma。Skydive 的操作记录不会写入当前聊天会话。'

  const envCard = document.createElement('div')
  envCard.className = 'skp-card'
  const envTitle = document.createElement('div')
  envTitle.className = 'skp-text'
  envTitle.style.fontWeight = '600'
  envTitle.textContent = '运行环境'
  const envBody = document.createElement('div')
  envBody.className = 'skp-text'
  envCard.append(envTitle, envBody)

  const modelCard = document.createElement('div')
  modelCard.className = 'skp-card'
  const modelTitle = document.createElement('div')
  modelTitle.className = 'skp-text'
  modelTitle.style.fontWeight = '600'
  modelTitle.textContent = '识别模型'
  const modelRow = document.createElement('div')
  modelRow.className = 'skp-row'
  const modelLabel = document.createElement('span')
  modelLabel.className = 'skp-label'
  modelLabel.textContent = '模型'
  const modelSelect = document.createElement('select')
  modelSelect.className = 'skp-select'
  modelSelect.disabled = true
  modelRow.append(modelLabel, modelSelect)
  const modelNote = document.createElement('p')
  modelNote.className = 'skp-muted'
  modelNote.textContent = '默认使用 DeepSeek V4.1 Flash（DeepSeek 官方），配置与 API Key 复用 Sigma「模型」页，无需重复填写。也可以换成其它支持图片输入的视觉模型。'
  modelCard.append(modelTitle, modelRow, modelNote)

  const micCard = document.createElement('div')
  micCard.className = 'skp-card'
  const micTitle = document.createElement('div')
  micTitle.className = 'skp-text'
  micTitle.style.fontWeight = '600'
  micTitle.textContent = '麦克风'
  const micRow = document.createElement('div')
  micRow.className = 'skp-row'
  const micLabel = document.createElement('span')
  micLabel.className = 'skp-label'
  micLabel.textContent = '输入设备'
  const micSelect = document.createElement('select')
  micSelect.className = 'skp-select'
  micSelect.disabled = true
  micRow.append(micLabel, micSelect)
  const micNote = document.createElement('p')
  micNote.className = 'skp-muted'
  micNote.textContent = '语音识别监听这里选中的输入设备。若系统默认设备被远程控制/虚拟声卡占用（例如 ToDesk、Steam 虚拟音频），说话会没有任何反应，请在这里改选真实麦克风；修改后需重新进入 Skydive 模式生效。'
  micCard.append(micTitle, micRow, micNote)
  const micHint = document.createElement('p')
  micHint.className = 'skp-muted'
  micCard.append(micHint)

  const actions = document.createElement('div')
  actions.className = 'skp-actions'
  const primary = document.createElement('button')
  primary.type = 'button'
  primary.className = 'skp-primary'
  primary.textContent = '进入 Skydive 模式'
  const recheck = document.createElement('button')
  recheck.type = 'button'
  recheck.className = 'skp-secondary'
  recheck.textContent = '重新检测'
  const records = document.createElement('button')
  records.type = 'button'
  records.className = 'skp-secondary'
  records.textContent = '打开 Skydive 记录'
  actions.append(primary, recheck, records)

  const message = document.createElement('p')
  message.className = 'skp-muted'

  root.append(head, intro, envCard, modelCard, micCard, actions, message)
  container.append(root)

  let disposed = false
  let busy = false
  let status: SkydiveStatus = {}
  let models: UiModelInfo[] = []
  let modelsReady = false
  let modelOptionKey = ''
  const modelByValue = new Map<string, UiModelInfo>()
  let audioDevices: SkydiveAudioDevice[] = []
  let audioDevicesReady = false
  let audioDevicesError = ''
  let micOptionKey = ''
  let infoText = ''
  let errorText = ''

  const keyOf = (provider: string, model: string): string => `${provider}\u0000${model}`

  const rebuildModelOptions = (): void => {
    if (!modelsReady || models.length === 0) {
      modelSelect.disabled = true
      return
    }
    const currentProvider = status.model?.provider ?? ''
    const currentModel = status.model?.model ?? ''
    const currentKey = currentProvider && currentModel ? keyOf(currentProvider, currentModel) : ''
    const signature = [currentProvider, currentModel, String(models.length)].join('\u0001')
    if (signature !== modelOptionKey) {
      modelOptionKey = signature
      modelByValue.clear()
      modelSelect.replaceChildren()
      const groups = new Map<string, { label: string; items: UiModelInfo[] }>()
      for (const model of models) {
        const group = groups.get(model.provider) ?? { label: model.providerName ?? model.provider, items: [] }
        group.items.push(model)
        groups.set(model.provider, group)
      }
      let index = 0
      let currentValue = ''
      for (const group of groups.values()) {
        const optgroup = document.createElement('optgroup')
        optgroup.label = group.label
        for (const model of group.items) {
          const value = `m${index++}`
          modelByValue.set(value, model)
          if (keyOf(model.provider, model.id) === currentKey) currentValue = value
          const option = document.createElement('option')
          option.value = value
          const multiplier = typeof model.displayMultiplier === 'number' && Number.isFinite(model.displayMultiplier)
            ? model.displayMultiplier === 0 ? ' · 免费' : ` · ${model.displayMultiplier}x`
            : ''
          option.textContent = `${model.name && model.name !== model.id ? `${model.name}（${model.id}）` : model.id}${multiplier}`
          optgroup.append(option)
        }
        modelSelect.append(optgroup)
      }
      if (currentKey && !currentValue) {
        const optgroup = document.createElement('optgroup')
        optgroup.label = '当前配置（不在可用模型列表）'
        const option = document.createElement('option')
        option.value = 'cur'
        option.textContent = `${currentProvider}/${currentModel}`
        optgroup.append(option)
        modelSelect.append(optgroup)
        currentValue = 'cur'
      }
      modelSelect.value = currentValue
    }
    modelSelect.disabled = busy || modelByValue.size === 0
  }

  const rebuildMicOptions = (): void => {
    if (!audioDevicesReady) return
    const current = status.audioDevice ?? ''
    const signature = [current, audioDevicesError, ...audioDevices.map((item) => `${item.index}:${item.name}`)].join('\u0001')
    if (signature !== micOptionKey) {
      micOptionKey = signature
      micSelect.replaceChildren()
      const fallback = document.createElement('option')
      fallback.value = ''
      fallback.textContent = '系统默认设备'
      micSelect.append(fallback)
      for (const device of audioDevices) {
        const option = document.createElement('option')
        option.value = String(device.index)
        option.textContent = `${device.name}${device.isDefault ? '（系统当前默认）' : ''}`
        micSelect.append(option)
      }
      micSelect.value = current || ''
    }
    micSelect.disabled = busy || audioDevices.length === 0
  }

  const paint = (): void => {
    const state = status.state ?? 'stopped'
    pill.textContent = state === 'running' ? '运行中' : state === 'starting' ? '启动中' : state === 'error' ? '异常' : '未启动'
    pill.dataset.state = state

    const env = status.env
    envBody.replaceChildren()
    const lines: string[] = []
    lines.push(env?.ok ? '环境就绪' : '环境未就绪')
    if (env?.installDir) lines.push(`安装目录：${env.installDir}`)
    if (status.logsDir) lines.push(`日志目录：${status.logsDir}`)
    for (const issue of env?.issues ?? []) lines.push(`· ${issue}`)
    const envText = document.createElement('div')
    envText.className = env?.ok ? 'skp-text skp-ok' : 'skp-text skp-error'
    envText.textContent = lines[0] ?? ''
    envBody.append(envText)
    for (const line of lines.slice(1)) {
      const row = document.createElement('div')
      row.className = 'skp-muted'
      row.textContent = line
      envBody.append(row)
    }
    if (status.enabled === false) {
      const row = document.createElement('div')
      row.className = 'skp-text skp-error'
      row.textContent = 'Skydive 插件当前已禁用（可在「设置 → 插件」中启用）'
      envBody.append(row)
    }

    rebuildModelOptions()
    rebuildMicOptions()
    micHint.className = audioDevicesError || (audioDevicesReady && audioDevices.length === 0) ? 'skp-muted skp-error' : 'skp-muted'
    micHint.textContent = audioDevicesError
      ? `读取麦克风设备失败：${audioDevicesError}`
      : audioDevicesReady && audioDevices.length === 0
        ? '没有检测到可用的麦克风输入设备，请检查 Windows 麦克风权限或音频驱动。'
        : ''

    if (state === 'running') {
      primary.textContent = '退出 Skydive 模式'
      primary.dataset.action = 'leave'
    } else {
      primary.textContent = state === 'starting' ? '正在启动…' : '进入 Skydive 模式'
      primary.dataset.action = 'enter'
    }
    primary.disabled = busy || state === 'starting' || status.enabled === false || !(env?.ok === true)
    recheck.disabled = busy
    records.disabled = state !== 'running'

    const notes: string[] = []
    if (state === 'running') {
      notes.push('Skydive 正在运行：悬浮条与标注层已显示在屏幕上。')
    }
    if (status.lastError) notes.push(`最近错误：${status.lastError}`)
    if (errorText) notes.push(errorText)
    if (infoText) notes.push(infoText)
    message.replaceChildren()
    for (const note of notes) {
      const row = document.createElement('div')
      row.className = note.startsWith('最近错误') || note === errorText ? 'skp-muted skp-error' : 'skp-muted'
      row.textContent = note
      message.append(row)
    }
  }

  const refreshStatus = async (): Promise<void> => {
    try {
      status = await invoke<SkydiveStatus>(context, 'status')
    } catch (error) {
      status = { state: 'error', lastError: messageOf(error) }
    }
    if (!disposed) paint()
  }

  const loadModels = async (): Promise<void> => {
    try {
      models = (await context.bridge?.listModels?.()) ?? []
    } catch {
      models = []
    }
    modelsReady = true
    if (!disposed) paint()
  }

  const loadAudioDevices = async (): Promise<void> => {
    audioDevicesError = ''
    try {
      const result = await invoke<{ devices?: SkydiveAudioDevice[] }>(context, 'listAudioDevices')
      audioDevices = Array.isArray(result?.devices) ? result.devices : []
    } catch (error) {
      audioDevices = []
      audioDevicesError = messageOf(error)
    }
    audioDevicesReady = true
    if (!disposed) paint()
  }

  const enter = async (): Promise<void> => {
    if (busy) return
    busy = true
    errorText = ''
    infoText = ''
    paint()
    try {
      await invoke(context, 'enterMode')
      modeArmed = true
      const control = context.bridge?.windowControl
      if (control?.hideToTray) await control.hideToTray()
    } catch (error) {
      modeArmed = false
      errorText = `进入 Skydive 模式失败：${messageOf(error)}`
    } finally {
      busy = false
    }
    await refreshStatus()
  }

  const leave = async (): Promise<void> => {
    if (busy) return
    busy = true
    errorText = ''
    infoText = ''
    paint()
    try {
      await invoke(context, 'leaveMode')
      modeArmed = false
      infoText = '已退出 Skydive 模式。'
    } catch (error) {
      errorText = `退出 Skydive 模式失败：${messageOf(error)}`
    } finally {
      busy = false
    }
    await refreshStatus()
  }

  primary.addEventListener('click', () => {
    if (primary.dataset.action === 'leave') void leave()
    else void enter()
  })
  recheck.addEventListener('click', () => {
    void refreshStatus()
    void loadAudioDevices()
  })
  records.addEventListener('click', () => {
    const port = status.port ?? 8790
    void context.bridge?.openExternal?.(`http://127.0.0.1:${port}/`).catch((error: unknown) => {
      errorText = `打开记录失败：${messageOf(error)}`
      paint()
    })
  })
  modelSelect.addEventListener('change', () => {
    const value = modelSelect.value
    const picked = modelByValue.get(value)
    if (!picked || busy) return
    busy = true
    errorText = ''
    infoText = ''
    paint()
    void invoke(context, 'setModel', { provider: picked.provider, model: picked.id })
      .then(() => {
        infoText = `模型已切换为 ${picked.name ?? picked.id}`
      })
      .catch((error: unknown) => {
        errorText = `切换模型失败：${messageOf(error)}`
      })
      .finally(() => {
        busy = false
        if (!disposed) void refreshStatus()
      })
  })

  micSelect.addEventListener('change', () => {
    if (busy) return
    const device = micSelect.value
    busy = true
    errorText = ''
    infoText = ''
    paint()
    void invoke<{ restartRequired?: boolean }>(context, 'setAudioDevice', { device })
      .then((result) => {
        infoText = result?.restartRequired
          ? '麦克风设备已保存；退出并重新进入 Skydive 模式后生效。'
          : '麦克风设备已保存。'
      })
      .catch((error: unknown) => {
        errorText = `保存麦克风设备失败：${messageOf(error)}`
      })
      .finally(() => {
        busy = false
        if (!disposed) void refreshStatus()
      })
  })

  void refreshStatus()
  void loadModels()
  void loadAudioDevices()
  const timer = setInterval(() => { void refreshStatus() }, 1_500)

  return () => {
    disposed = true
    clearInterval(timer)
    removeStyle()
    root.remove()
  }
}

const plugin: UiPluginDefinition = {
  id: 'ui-skydive',
  name: 'Skydive 桌面助手',
  contributions: [{
    id: 'skydive.entry',
    slot: 'topbar.right',
    order: 35,
    chrome: 'none',
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'sk-btn'
      button.dataset.state = 'idle'
      const dot = document.createElement('span')
      dot.className = 'sk-dot'
      const label = document.createElement('span')
      label.textContent = 'Skydive'
      button.append(dot, label)
      button.title = 'Skydive 实时桌面助手'
      button.addEventListener('click', () => openPanel(context))
      mount.append(button)

      let disposed = false
      let inFlight = false
      const refresh = async (): Promise<void> => {
        if (disposed || inFlight) return
        inFlight = true
        try {
          const status = await invoke<SkydiveStatus>(context, 'status')
          if (disposed) return
          const state = status.state ?? 'stopped'
          button.dataset.state = state
          button.title = state === 'running'
            ? 'Skydive 运行中（点击查看控制页）'
            : state === 'error'
              ? `Skydive 异常：${status.lastError ?? '未知错误'}`
              : 'Skydive 实时桌面助手（点击打开控制页）'
          // 用户关闭了悬浮条 → 把收在托盘里的 Sigma 窗口显示出来。
          if (modeArmed && state === 'stopped') {
            modeArmed = false
            const control = context.bridge?.windowControl
            if (control?.showFromTray) {
              await control.showFromTray().catch(() => undefined)
            }
          }
        } catch {
          if (!disposed) button.dataset.state = 'error'
        } finally {
          inFlight = false
        }
      }
      void refresh()
      const timer = setInterval(() => { void refresh() }, 1_500)

      return () => {
        disposed = true
        clearInterval(timer)
        removeStyle()
        button.remove()
      }
    },
  }],
}

export default plugin

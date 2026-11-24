import type { UiMcpCatalogEntry, UiMcpServerStatus, UiMcpState, UiPluginDefinition } from '@sigma-plus/ui'

const CLIENT_PLUGIN = 'mcp-client'
const CREDENTIAL = /\$\{credential:([^}]+)\}/gu

const STYLE = `
.mcp { display: flex; flex-direction: column; gap: 10px; }
.mcp-status { margin: 0; font-size: 12px; color: var(--text-muted); }
.mcp-head { display: flex; align-items: center; gap: 8px; }
.mcp-head h3 { margin: 0; font-size: 12px; color: var(--text-muted); font-weight: 600; }
.mcp-head button { margin-left: auto; }
.mcp-refresh {
  background: none;
  border: 1px solid var(--border);
  border-radius: 6px;
  color: var(--text-muted);
  font: inherit;
  font-size: 12px;
  padding: 1px 8px;
  cursor: pointer;
}
.mcp-refresh:hover { color: var(--brand-text); border-color: var(--brand); }
.mcp-rows, .mcp-cards { display: flex; flex-direction: column; gap: 6px; }
.mcp-row, .mcp-card {
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface-muted);
  padding: 8px 10px;
}
.mcp-row-head, .mcp-card-head { display: flex; align-items: center; gap: 6px; }
.mcp-name { font-weight: 600; color: var(--text); }
.mcp-tag {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-muted);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 0 6px;
}
.mcp-meta, .mcp-desc { margin: 3px 0 0; font-size: 12px; color: var(--text-muted); word-break: break-word; }
.mcp-meta[data-error="true"] { color: #e8463a; }
.mcp-actions { display: flex; gap: 6px; margin-top: 6px; }
.mcp-actions button {
  height: 26px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.mcp-actions button:hover:not(:disabled) { border-color: var(--brand); color: var(--brand-text); }
.mcp-actions button:disabled { opacity: 0.55; cursor: default; }
.mcp-creds { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; }
.mcp-creds label { font-size: 12px; color: var(--text-muted); }
.mcp-creds input, .mcp-import textarea {
  width: 100%;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 12px;
  padding: 4px 6px;
}
.mcp-import summary { cursor: pointer; font-size: 12px; color: var(--text-muted); }
.mcp-import textarea { margin-top: 6px; min-height: 96px; resize: vertical; font-family: ui-monospace, monospace; }
.mcp-import-status { margin: 4px 0 0; font-size: 12px; color: var(--text-muted); word-break: break-word; }
.mcp-settings { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--border); }
.mcp-settings-row { display: flex; flex-direction: column; gap: 4px; }
.mcp-settings-row label { font-size: 12px; color: var(--text-muted); }
.mcp-settings-row select, .mcp-settings-row input {
  width: 100%;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 12px;
  padding: 4px 6px;
}
.mcp-settings-help { margin: 0; font-size: 11px; color: var(--text-muted); }
.mcp-settings-check { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-muted); }
.mcp-settings-row .mcp-settings-check input { width: auto; }
`

interface ServerEntry extends Record<string, unknown> {
  id: string
}

/** 已安装 server 在 config 里可声明的额外设置面板（按 schema 渲染，值仍走凭据）。 */
interface SettingsFieldOption {
  value: string
  label: string
}
interface SettingsField {
  credential: string
  label: string
  type: 'select' | 'text'
  allowCustom?: boolean
  customPlaceholder?: string
  placeholder?: string
  options?: SettingsFieldOption[]
  help?: string
}

function settingsSchemaOf(server: ServerEntry): SettingsField[] {
  const raw = server.settingsSchema
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is SettingsField => (
    item !== null
    && typeof item === 'object'
    && typeof (item as SettingsField).credential === 'string'
    && typeof (item as SettingsField).label === 'string'
    && ((item as SettingsField).type === 'select' || (item as SettingsField).type === 'text')
  ))
}

function asServerEntry(value: unknown): ServerEntry | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  return typeof record.id === 'string' && record.id ? record as ServerEntry : undefined
}

function serverList(config: Record<string, unknown> | undefined): ServerEntry[] {
  const servers = config?.servers
  if (!Array.isArray(servers)) return []
  return servers
    .map(asServerEntry)
    .filter((item): item is ServerEntry => item !== undefined)
}

function transportOf(config: Record<string, unknown>): string {
  if (typeof config.transport === 'string') return config.transport
  return typeof config.url === 'string' ? 'http' : 'stdio'
}

/** 凭据引用：`?` 结尾表示可选；设置页要能分清哪些 Key 属于这个 server。 */
interface CredentialRef {
  name: string
  optional: boolean
}

/** 从模板里找出全部 ${credential:NAME} 引用；安装前逐个确认凭据。 */
function credentialRefs(value: unknown): CredentialRef[] {
  const refs = new Map<string, CredentialRef>()
  const walk = (item: unknown): void => {
    if (typeof item === 'string') {
      for (const match of item.matchAll(CREDENTIAL)) {
        const raw = match[1]?.trim() ?? ''
        const optional = raw.endsWith('?')
        const name = optional ? raw.slice(0, -1).trim() : raw
        if (!name) continue
        const existing = refs.get(name)
        // 同一个 Key 出现多次时，只要有一处必填就按必填处理。
        if (existing) existing.optional = existing.optional && optional
        else refs.set(name, { name, optional })
      }
      return
    }
    if (Array.isArray(item)) {
      for (const child of item) walk(child)
      return
    }
    if (item !== null && typeof item === 'object') {
      for (const child of Object.values(item)) walk(child)
    }
  }
  walk(value)
  return [...refs.values()]
}

function credentialNames(value: unknown): string[] {
  return credentialRefs(value).map((ref) => ref.name)
}

function dedupe(entries: UiMcpCatalogEntry[]): UiMcpCatalogEntry[] {
  const merged = new Map<string, UiMcpCatalogEntry>()
  for (const entry of entries) merged.set(entry.id, entry)
  return [...merged.values()]
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * MCP 设置页：装/卸 server、看连接状态、从任意 mcpServers JSON 导入。
 * 安装只是写 mcp-client 的配置，内核热重载后 server 就会连上。
 */
const plugin: UiPluginDefinition = {
  id: 'ui-mcp',
  name: 'MCP',
  settingsPages: [{
    id: 'mcp',
    title: 'MCP',
    order: 20,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      let disposed = false

      let installed: ServerEntry[] = []
      let statuses: UiMcpServerStatus[] = []
      let catalog: UiMcpCatalogEntry[] = []
      let clientEnabled = false
      let imported: UiMcpCatalogEntry[] = []
      let refreshTimer: ReturnType<typeof setTimeout> | undefined
      /** 每个已安装 server 引用到的凭据及「是否已配置」，用于就地修改。 */
      let credentialState = new Map<string, Array<CredentialRef & { configured: boolean }>>()

      const root = document.createElement('div')
      root.className = 'mcp'
      const status = document.createElement('p')
      status.className = 'mcp-status'

      const installedHead = document.createElement('div')
      installedHead.className = 'mcp-head'
      const installedTitle = document.createElement('h3')
      installedTitle.textContent = '已安装'
      const refresh = document.createElement('button')
      refresh.type = 'button'
      refresh.className = 'mcp-refresh'
      refresh.textContent = '刷新'
      installedHead.append(installedTitle, refresh)
      const installedList = document.createElement('div')
      installedList.className = 'mcp-rows'

      const catalogHead = document.createElement('div')
      catalogHead.className = 'mcp-head'
      const catalogTitle = document.createElement('h3')
      catalogTitle.textContent = '目录'
      catalogHead.append(catalogTitle)
      const catalogList = document.createElement('div')
      catalogList.className = 'mcp-cards'

      const importBox = document.createElement('details')
      importBox.className = 'mcp-import'
      const importSummary = document.createElement('summary')
      importSummary.textContent = '导入 mcpServers JSON'
      const importText = document.createElement('textarea')
      importText.placeholder = '{ "mcpServers": { "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"] } } }'
      importText.spellcheck = false
      const importActions = document.createElement('div')
      importActions.className = 'mcp-actions'
      const importButton = document.createElement('button')
      importButton.type = 'button'
      importButton.textContent = '解析并加入目录'
      importActions.append(importButton)
      const importStatus = document.createElement('p')
      importStatus.className = 'mcp-import-status'
      importBox.append(importSummary, importText, importActions, importStatus)

      root.append(status, installedHead, installedList, catalogHead, catalogList, importBox)
      mount.append(root)

      const clear = (): void => {
        installedList.replaceChildren()
        catalogList.replaceChildren()
      }

      const renderInstalled = (): void => {
        if (installed.length === 0) {
          const empty = document.createElement('p')
          empty.className = 'mcp-meta'
          empty.textContent = '还没有安装 MCP server，从下面目录里挑一个。'
          installedList.append(empty)
          return
        }
        for (const server of installed) {
          const enabled = server.enabled !== false
          const row = document.createElement('div')
          row.className = 'mcp-row'
          row.dataset.serverId = server.id
          row.dataset.enabled = String(enabled)
          const head = document.createElement('div')
          head.className = 'mcp-row-head'
          const name = document.createElement('span')
          name.className = 'mcp-name'
          name.textContent = server.id
          const tag = document.createElement('span')
          tag.className = 'mcp-tag'
          tag.textContent = enabled ? transportOf(server) : `${transportOf(server)} · 已停用`
          head.append(name, tag)

          const meta = document.createElement('p')
          meta.className = 'mcp-meta'
          const snapshot = statuses.find((item) => item.id === server.id)
          if (!enabled) {
            meta.textContent = '已停用，不会注册工具'
          } else if (!clientEnabled) {
            meta.textContent = 'mcp-client 插件已禁用'
          } else if (snapshot?.error) {
            meta.textContent = `连接失败：${snapshot.error}`
            meta.dataset.error = 'true'
          } else if (snapshot) {
            meta.textContent = `${snapshot.tools.length} 个工具`
          } else {
            meta.textContent = '未连接（保存配置后自动重试）'
          }

          const actions = document.createElement('div')
          actions.className = 'mcp-actions'
          const toggle = document.createElement('button')
          toggle.type = 'button'
          toggle.textContent = enabled ? '停用' : '启用'
          toggle.dataset.action = enabled ? 'disable' : 'enable'
          toggle.addEventListener('click', () => {
            void setEnabled(server.id, !enabled)
          })
          const remove = document.createElement('button')
          remove.type = 'button'
          remove.textContent = '移除'
          remove.addEventListener('click', () => {
            void uninstall(server.id)
          })
          actions.append(toggle, remove)

          const schema = settingsSchemaOf(server)
          let settingsPanel: HTMLElement | undefined
          const configure = document.createElement('button')
          configure.type = 'button'
          configure.textContent = '配置'
          configure.dataset.action = 'configure'
          configure.addEventListener('click', () => {
            if (!settingsPanel) return
            settingsPanel.style.display = settingsPanel.style.display === 'none' ? '' : 'none'
          })
          actions.append(configure)

          row.append(head, meta, actions)
          const refs = credentialState.get(server.id)
          if (refs && refs.length > 0) row.append(renderCredentials(refs))
          settingsPanel = renderSettings(schema, server)
          settingsPanel.style.display = 'none'
          row.append(settingsPanel)
          installedList.append(row)
        }
      }

      /** 每个 server 的凭据单独一块：已配置也保留入口，允许覆盖或清除。 */
      const renderCredentials = (
        refs: Array<CredentialRef & { configured: boolean }>,
      ): HTMLElement => {
        const form = document.createElement('div')
        form.className = 'mcp-creds'
        const hint = document.createElement('p')
        hint.className = 'mcp-meta'
        hint.textContent = refs
          .map((ref) => `${ref.name}：${ref.configured ? '已配置' : '未配置'}${ref.optional ? '（可选）' : ''}`)
          .join(' · ')
        form.append(hint)

        const inputs = new Map<string, HTMLInputElement>()
        for (const ref of refs) {
          const label = document.createElement('label')
          label.textContent = ref.name
          const input = document.createElement('input')
          input.type = 'password'
          input.placeholder = ref.configured
            ? '已配置，填写新值可覆盖'
            : `填写 ${ref.name}`
          input.dataset.credential = ref.name
          inputs.set(ref.name, input)
          form.append(label, input)
        }

        const actions = document.createElement('div')
        actions.className = 'mcp-actions'
        const save = document.createElement('button')
        save.type = 'button'
        save.textContent = '保存凭据'
        save.addEventListener('click', () => {
          const values = new Map<string, string>()
          for (const [name, input] of inputs) {
            if (input.value.trim()) values.set(name, input.value.trim())
          }
          if (values.size === 0) {
            status.textContent = '请先填写要更新的凭据'
            return
          }
          save.disabled = true
          void saveCredentials(values).catch((error: unknown) => {
            save.disabled = false
            status.textContent = `保存失败: ${messageOf(error)}`
          })
        })
        actions.append(save)

        const configured = refs.filter((ref) => ref.configured)
        if (configured.length > 0) {
          const clearCredentials = document.createElement('button')
          clearCredentials.type = 'button'
          clearCredentials.textContent = '清除'
          clearCredentials.addEventListener('click', () => {
            const names = configured.map((ref) => ref.name)
            if (!window.confirm(`清除 ${names.join('、')} 已保存的值？`)) return
            clearCredentials.disabled = true
            void deleteCredentials(names).catch((error: unknown) => {
              clearCredentials.disabled = false
              status.textContent = `清除失败: ${messageOf(error)}`
            })
          })
          actions.append(clearCredentials)
        }
        form.append(actions)
        return form
      }

      /** 按 settingsSchema 渲染额外设置面板：每个字段仍走凭据存储。 */
      const renderSettings = (fields: SettingsField[], server: ServerEntry): HTMLElement => {
        const form = document.createElement('div')
        form.className = 'mcp-settings'

        // 每个 server 都有的内置项：调用超时。留空使用 mcp-client 的默认 120 秒。
        const timeoutRow = document.createElement('div')
        timeoutRow.className = 'mcp-settings-row'
        const timeoutLabel = document.createElement('label')
        timeoutLabel.textContent = '调用超时（秒）'
        const timeoutInput = document.createElement('input')
        timeoutInput.type = 'number'
        timeoutInput.min = '1'
        timeoutInput.step = '1'
        timeoutInput.placeholder = '120'
        timeoutInput.value = typeof server.timeoutMs === 'number' && server.timeoutMs > 0
          ? String(Math.round(server.timeoutMs / 1000))
          : ''
        const originalTimeout = timeoutInput.value
        const originalDisabled = server.timeoutMs === 0
        const timeoutDisableLabel = document.createElement('label')
        timeoutDisableLabel.className = 'mcp-settings-check'
        const timeoutDisable = document.createElement('input')
        timeoutDisable.type = 'checkbox'
        timeoutDisable.checked = originalDisabled
        timeoutDisableLabel.append(timeoutDisable, document.createTextNode('不设超时（长任务）'))
        if (originalDisabled) timeoutInput.disabled = true
        timeoutDisable.addEventListener('change', () => {
          timeoutInput.disabled = timeoutDisable.checked
        })
        const timeoutHelp = document.createElement('p')
        timeoutHelp.className = 'mcp-settings-help'
        timeoutHelp.textContent = '留空使用默认 120 秒；长任务可填 300~1800，或勾选“不设超时”让工具一直等待。'
        timeoutRow.append(timeoutLabel, timeoutInput, timeoutDisableLabel, timeoutHelp)
        form.append(timeoutRow)

        interface FieldHandle {
          field: SettingsField
          read(): string
          write(value: string): void
        }
        const handles: FieldHandle[] = []

        for (const field of fields) {
          const row = document.createElement('div')
          row.className = 'mcp-settings-row'
          const label = document.createElement('label')
          label.textContent = field.label
          row.append(label)

          if (field.type === 'select') {
            const select = document.createElement('select')
            for (const option of field.options ?? []) {
              const opt = document.createElement('option')
              opt.value = option.value
              opt.textContent = option.label
              select.append(opt)
            }
            let customInput: HTMLInputElement | undefined
            let customOpt: HTMLOptionElement | undefined
            if (field.allowCustom) {
              customOpt = document.createElement('option')
              customOpt.value = '__custom__'
              customOpt.textContent = '自定义…'
              select.append(customOpt)
              customInput = document.createElement('input')
              customInput.type = 'text'
              customInput.placeholder = field.customPlaceholder ?? '自定义值'
              customInput.spellcheck = false
              customInput.style.display = 'none'
              select.addEventListener('change', () => {
                if (customInput) customInput.style.display = select.value === '__custom__' ? '' : 'none'
              })
            }
            row.append(select)
            if (customInput) row.append(customInput)
            handles.push({
              field,
              read: () => (select.value === '__custom__' ? customInput?.value.trim() ?? '' : select.value),
              write: (value) => {
                if (!value) return
                const known = (field.options ?? []).some((option) => option.value === value)
                if (known) {
                  select.value = value
                  if (customInput) {
                    customInput.value = ''
                    customInput.style.display = 'none'
                  }
                  return
                }
                if (field.allowCustom && customInput) {
                  select.value = '__custom__'
                  customInput.value = value
                  customInput.style.display = ''
                }
              },
            })
          } else {
            const input = document.createElement('input')
            input.type = 'text'
            input.placeholder = field.placeholder ?? ''
            input.spellcheck = false
            row.append(input)
            handles.push({
              field,
              read: () => input.value.trim(),
              write: (value) => {
                input.value = value
              },
            })
          }

          if (field.help) {
            const help = document.createElement('p')
            help.className = 'mcp-settings-help'
            help.textContent = field.help
            row.append(help)
          }
          form.append(row)
        }

        // 回填已保存的配置值；宿主只放行 settingsSchema 声明的非敏感项。
        const readSetting = context.bridge?.getCredential?.bind(context.bridge)
        if (readSetting) {
          void Promise.all(handles.map(async (handle) => {
            try {
              const value = await readSetting(handle.field.credential)
              if (disposed || typeof value !== 'string' || value.trim() === '') return
              handle.write(value.trim())
            } catch {
              // 单项读取失败不影响其它字段，保留默认显示。
            }
          }))
        }

        const actions = document.createElement('div')
        actions.className = 'mcp-actions'
        const save = document.createElement('button')
        save.type = 'button'
        save.textContent = '保存设置'
        save.addEventListener('click', () => {
          void (async (): Promise<void> => {
            const bridge = context.bridge
            if (!bridge?.setCredential) {
              status.textContent = '当前环境不能保存凭据'
              return
            }
            const entries = handles
              .map((handle) => ({ name: handle.field.credential, value: handle.read() }))
              .filter((entry) => entry.value)
            const timeoutDisabled = timeoutDisable.checked
            const rawTimeout = timeoutInput.value.trim()
            const timeoutChanged = timeoutDisabled !== originalDisabled
              || (!timeoutDisabled && rawTimeout !== originalTimeout)
            let timeoutMs: number | undefined
            if (timeoutDisabled) {
              timeoutMs = 0
            } else if (rawTimeout !== '') {
              const seconds = Number(rawTimeout)
              if (!Number.isInteger(seconds) || seconds <= 0) {
                status.textContent = '调用超时必须是正整数秒'
                return
              }
              timeoutMs = seconds * 1000
            }
            if (entries.length === 0 && !timeoutChanged) {
              status.textContent = '请先填写要保存的设置'
              return
            }
            save.disabled = true
            try {
              for (const entry of entries) await bridge.setCredential(entry.name, entry.value)
              // 同时写回 server 的 timeoutMs，并触发一次内核重载让新超时立即生效。
              await updateServer(server.id, { timeoutMs })
              if (disposed) return
              const parts = [
                ...(entries.length > 0 ? [`凭据：${entries.map((entry) => entry.name).join(', ')}`] : []),
                ...(timeoutChanged
                  ? [timeoutDisabled
                    ? '超时不限'
                    : (rawTimeout === '' ? '超时恢复默认 120 秒' : `超时 ${rawTimeout} 秒`)]
                  : []),
              ]
              status.textContent = `已保存：${parts.join('；')}`
            } catch (error) {
              if (!disposed) status.textContent = `保存失败: ${messageOf(error)}`
            } finally {
              if (!disposed) save.disabled = false
            }
          })()
        })
        const clear = document.createElement('button')
        clear.type = 'button'
        clear.textContent = '清除设置'
        clear.addEventListener('click', () => {
          void (async (): Promise<void> => {
            const bridge = context.bridge
            if (!bridge?.deleteCredential) {
              status.textContent = '当前环境不能清除凭据'
              return
            }
            const names = fields.map((field) => field.credential)
            if (!window.confirm(`清除 ${names.join('、')} 已保存的值？`)) return
            clear.disabled = true
            try {
              for (const name of names) await bridge.deleteCredential(name)
              await reloadClient()
              if (disposed) return
              status.textContent = '已清除设置'
            } catch (error) {
              if (!disposed) status.textContent = `清除失败: ${messageOf(error)}`
            } finally {
              if (!disposed) clear.disabled = false
            }
          })()
        })
        actions.append(save, clear)
        form.append(actions)
        return form
      }

      /** 写凭据后重写一次 mcp-client 配置，触发内核重载让 server 用新值重连。 */
      const reloadClient = async (): Promise<void> => {
        const descriptors = await context.plugins.list()
        const descriptor = descriptors.find((item) => item.id === CLIENT_PLUGIN)
        if (!descriptor) throw new Error(`内核未加载 ${CLIENT_PLUGIN} 插件`)
        await context.plugins.setConfig(CLIENT_PLUGIN, { ...(descriptor.config ?? {}) })
        await load()
      }

      const saveCredentials = async (values: Map<string, string>): Promise<void> => {
        const bridge = context.bridge
        if (!bridge?.setCredential) throw new Error('当前环境不能保存凭据')
        for (const [name, value] of values) await bridge.setCredential(name, value)
        await reloadClient()
      }

      const deleteCredentials = async (names: string[]): Promise<void> => {
        const bridge = context.bridge
        if (!bridge?.deleteCredential) throw new Error('当前环境不能清除凭据')
        for (const name of names) await bridge.deleteCredential(name)
        await reloadClient()
      }

      /** 逐个 server 检查配置里引用的凭据状态；停用的 server 也要能修改。 */
      const collectCredentials = async (): Promise<void> => {
        const bridge = context.bridge
        const next = new Map<string, Array<CredentialRef & { configured: boolean }>>()
        if (bridge?.hasCredential) {
          for (const server of installed) {
            // settingsSchema 接管的字段由「配置」面板处理，不再出现在凭据区。
            const managed = new Set(settingsSchemaOf(server).map((field) => field.credential))
            const refs = credentialRefs(server).filter((ref) => !managed.has(ref.name))
            if (refs.length === 0) continue
            const entries: Array<CredentialRef & { configured: boolean }> = []
            for (const ref of refs) {
              entries.push({ ...ref, configured: await bridge.hasCredential(ref.name) })
            }
            next.set(server.id, entries)
          }
        }
        credentialState = next
      }

      const renderCatalog = (): void => {
        const entries = dedupe([...catalog, ...imported])
        if (entries.length === 0) {
          const empty = document.createElement('p')
          empty.className = 'mcp-meta'
          empty.textContent = '目录为空：可在 mcp-catalog 配置里加来源，或在下面导入 JSON。'
          catalogList.append(empty)
          return
        }
        for (const entry of entries) {
          catalogList.append(renderCard(entry))
        }
      }

      const renderCard = (entry: UiMcpCatalogEntry): HTMLElement => {
        const card = document.createElement('div')
        card.className = 'mcp-card'

        const head = document.createElement('div')
        head.className = 'mcp-card-head'
        const name = document.createElement('span')
        name.className = 'mcp-name'
        name.textContent = entry.name
        const tag = document.createElement('span')
        tag.className = 'mcp-tag'
        tag.textContent = transportOf(entry.config)
        head.append(name, tag)

        const desc = document.createElement('p')
        desc.className = 'mcp-desc'
        desc.textContent = entry.description ?? entry.source

        const actions = document.createElement('div')
        actions.className = 'mcp-actions'
        const already = installed.some((server) => server.id === entry.id)
        const install = document.createElement('button')
        install.type = 'button'
        install.textContent = already ? '已安装' : '安装'
        install.disabled = already
        install.addEventListener('click', () => {
          void startInstall(entry, card, actions)
        })
        actions.append(install)

        card.append(head, desc, actions)
        return card
      }

      const startInstall = async (
        entry: UiMcpCatalogEntry,
        card: HTMLElement,
        actions: HTMLElement,
      ): Promise<void> => {
        const bridge = context.bridge
        if (!bridge) return
        actions.querySelector('button')?.setAttribute('disabled', 'true')
        try {
          const missing: string[] = []
          if (bridge.hasCredential) {
            for (const name of credentialNames(entry.config)) {
              if (!await bridge.hasCredential(name)) missing.push(name)
            }
          }
          const values = new Map<string, string>()
          if (missing.length > 0) {
            showCredentialForm(entry, missing, card)
            return
          }
          await install(entry, values, card)
        } catch (error) {
          status.textContent = `安装失败: ${messageOf(error)}`
          actions.querySelector('button')?.removeAttribute('disabled')
        }
      }

      const showCredentialForm = (
        entry: UiMcpCatalogEntry,
        names: string[],
        card: HTMLElement,
      ): void => {
        const form = document.createElement('div')
        form.className = 'mcp-creds'
        const inputs = new Map<string, HTMLInputElement>()
        for (const name of names) {
          const label = document.createElement('label')
          label.textContent = name
          const input = document.createElement('input')
          input.type = 'password'
          input.placeholder = `填写 ${name} 的值`
          inputs.set(name, input)
          form.append(label, input)
        }
        const actions = document.createElement('div')
        actions.className = 'mcp-actions'
        const save = document.createElement('button')
        save.type = 'button'
        save.textContent = '保存并安装'
        save.addEventListener('click', () => {
          const values = new Map<string, string>()
          for (const [name, input] of inputs) {
            if (input.value.trim()) values.set(name, input.value.trim())
          }
          save.disabled = true
          void install(entry, values, card).catch((error: unknown) => {
            save.disabled = false
            status.textContent = `安装失败: ${messageOf(error)}`
          })
        })
        actions.append(save)
        form.append(actions)
        card.append(form)
        inputs.values().next().value?.focus()
      }

      const install = async (
        entry: UiMcpCatalogEntry,
        values: Map<string, string>,
        card: HTMLElement,
      ): Promise<void> => {
        const bridge = context.bridge
        if (!bridge) return
        const descriptors = await context.plugins.list()
        const descriptor = descriptors.find((item) => item.id === CLIENT_PLUGIN)
        if (!descriptor) {
          status.textContent = `内核未加载 ${CLIENT_PLUGIN} 插件`
          return
        }

        for (const [name, value] of values) {
          await bridge.setCredential?.(name, value)
        }

        const missing: string[] = []
        if (bridge.hasCredential) {
          for (const name of credentialNames(entry.config)) {
            if (!await bridge.hasCredential(name)) missing.push(name)
          }
        }
        if (missing.length > 0) {
          card.querySelector('.mcp-creds')?.remove()
          showCredentialForm(entry, missing, card)
          status.textContent = `还缺凭据：${missing.join(', ')}`
          return
        }

        const servers = [
          ...installed.filter((server) => server.id !== entry.id),
          { ...entry.config, id: entry.id },
        ]
        if (!descriptor.enabled) {
          await context.plugins.setEnabled(CLIENT_PLUGIN, true)
        }
        await context.plugins.setConfig(CLIENT_PLUGIN, { ...(descriptor.config ?? {}), servers })
        await load()
      }

      /** 只改这个 server 的 enabled；其它 server 原样保留，重载后互不影响。 */
      const setEnabled = async (id: string, enabled: boolean): Promise<void> => {
        try {
          const descriptors = await context.plugins.list()
          const descriptor = descriptors.find((item) => item.id === CLIENT_PLUGIN)
          if (!descriptor) {
            status.textContent = `内核未加载 ${CLIENT_PLUGIN} 插件`
            return
          }
          const servers = installed.map((server) => (
            server.id === id ? { ...server, enabled } : server
          ))
          await context.plugins.setConfig(CLIENT_PLUGIN, { ...(descriptor.config ?? {}), servers })
          await load()
        } catch (error) {
          status.textContent = `更新失败: ${messageOf(error)}`
        }
      }

      const uninstall = async (id: string): Promise<void> => {
        try {
          const descriptors = await context.plugins.list()
          const descriptor = descriptors.find((item) => item.id === CLIENT_PLUGIN)
          if (!descriptor) return
          const servers = installed.filter((server) => server.id !== id)
          await context.plugins.setConfig(CLIENT_PLUGIN, { ...(descriptor.config ?? {}), servers })
          await load()
        } catch (error) {
          status.textContent = `移除失败: ${messageOf(error)}`
        }
      }

      /** 只改这个 server 的字段（如 timeoutMs）；保存后重载内核让新配置立即生效。 */
      const updateServer = async (id: string, patch: Record<string, unknown>): Promise<void> => {
        const descriptors = await context.plugins.list()
        const descriptor = descriptors.find((item) => item.id === CLIENT_PLUGIN)
        if (!descriptor) throw new Error(`内核未加载 ${CLIENT_PLUGIN} 插件`)
        const servers = installed.map((server) => {
          if (server.id !== id) return server
          const next: ServerEntry = { ...server }
          for (const [key, value] of Object.entries(patch)) {
            if (value === undefined) delete next[key]
            else next[key] = value
          }
          return next
        })
        await context.plugins.setConfig(CLIENT_PLUGIN, { ...(descriptor.config ?? {}), servers })
        await load()
      }

      const load = async (): Promise<void> => {
        const bridge = context.bridge
        if (!bridge) {
          status.textContent = '浏览器预览模式：未连接内核'
          return
        }
        try {
          const [descriptors, state] = await Promise.all([
            context.plugins.list(),
            bridge.invokePlugin(CLIENT_PLUGIN, 'state') as Promise<UiMcpState>,
          ])
          if (disposed) return
          const descriptor = descriptors.find((item) => item.id === CLIENT_PLUGIN)
          installed = serverList(descriptor?.config)
          clientEnabled = descriptor?.enabled ?? false
          statuses = state.servers
          catalog = state.catalog
          await collectCredentials()
          if (disposed) return
          clear()
          renderInstalled()
          renderCatalog()
          const connected = statuses.filter((item) => !item.error).length
          if (state.pending) scheduleRefresh()
          status.textContent = descriptor
            ? `已安装 ${installed.length} 个 · 已连接 ${connected} 个${state.pending ? ' · 市场加载中…' : ''}`
            : `内核未加载 ${CLIENT_PLUGIN} 插件`
        } catch (error) {
          if (!disposed) status.textContent = `读取失败: ${messageOf(error)}`
        }
      }

      /** registry 在后台拉取时先展示本地条目，完成后再自动补一次。 */
      const scheduleRefresh = (): void => {
        if (disposed || refreshTimer !== undefined) return
        refreshTimer = setTimeout(() => {
          refreshTimer = undefined
          void load()
        }, 1500)
      }

      refresh.addEventListener('click', () => {
        void load()
      })

      importButton.addEventListener('click', () => {
        const bridge = context.bridge
        if (!bridge) return
        const text = importText.value.trim()
        if (!text) {
          importStatus.textContent = '请先粘贴 JSON'
          return
        }
        importStatus.textContent = '解析中…'
        void bridge.invokePlugin('mcp-catalog', 'parse', { text }).then((result) => {
          const entries = result as UiMcpCatalogEntry[]
          if (disposed) return
          if (entries.length === 0) {
            importStatus.textContent = '没有解析到可用的 server（需要 command 或 url）'
            return
          }
          imported = dedupe([...imported, ...entries])
          importText.value = ''
          importStatus.textContent = `已加入目录：${entries.map((entry) => entry.id).join(', ')}`
          clear()
          renderInstalled()
          renderCatalog()
        }).catch((error: unknown) => {
          if (!disposed) importStatus.textContent = `解析失败: ${messageOf(error)}`
        })
      })

      void load()

      return () => {
        disposed = true
        if (refreshTimer !== undefined) clearTimeout(refreshTimer)
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin

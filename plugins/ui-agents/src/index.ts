import type {
  UiModelInfo,
  UiPluginDefinition,
  UiToolSummary,
} from '@sigma-plus/ui'

const PLUGIN = 'agent-presets'
const DELETE_CONFIRM_MS = 4000

interface Agent {
  id: string
  name?: string
  description?: string
  system?: string
  tools?: string[]
  provider?: string
  model?: string
  reasoning?: string
  maxIterations?: number
}

interface AgentState {
  agents: Agent[]
  defaultAgent?: string
}

interface Draft {
  mode: 'new' | 'edit'
  id: string
  name: string
  description: string
  system: string
  tools: string[]
  provider: string
  model: string
  reasoning: string
  maxIterations: string
}

const STYLE = `
.ag { display: flex; flex-direction: column; gap: 12px; font-size: 13px; color: var(--text); }
.ag-intro { margin: 0; color: var(--text-muted); line-height: 1.7; }
.ag-head { display: flex; align-items: center; gap: 10px; }
.ag-status { margin: 0; min-height: 16px; font-size: 12px; color: var(--text-muted); }
.ag-status[data-error="true"] { color: #ef5350; }
.ag-default { display: flex; flex-direction: column; gap: 6px; padding: 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); }
.ag-label { display: flex; flex-direction: column; gap: 6px; font-size: 12px; color: var(--text-muted); }
.ag-hint { margin: 0; font-size: 11px; line-height: 1.6; color: var(--text-muted); }
.ag-body { display: flex; flex-direction: column; gap: 12px; }
.ag-list { display: flex; flex-direction: column; gap: 8px; }
.ag-card { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); }
.ag-card-head { display: flex; align-items: center; gap: 8px; }
.ag-card-title { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; font-size: 13px; font-weight: 600; }
.ag-tag { padding: 0 6px; border-radius: 999px; background: var(--surface-muted); color: var(--text-muted); font-size: 11px; font-weight: 400; line-height: 17px; }
.ag-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.ag-btn { border: 1px solid var(--border); border-radius: 7px; background: none; color: var(--text); font: inherit; font-size: 12px; padding: 4px 12px; cursor: pointer; }
.ag-btn:hover:not(:disabled) { border-color: var(--brand); color: var(--brand-text); }
.ag-btn[data-primary="true"] { border-color: var(--brand); color: var(--brand-text); }
.ag-btn[data-danger="true"] { border-color: #e8463a; color: #e8463a; }
.ag-btn:disabled { opacity: .55; cursor: default; }
.ag-editor { display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px dashed var(--border); border-radius: 8px; background: var(--surface); }
.ag-editor-title { margin: 0; font-size: 13px; font-weight: 600; }
.ag-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
.ag-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--text-muted); }
.ag-field[data-wide="true"] { grid-column: 1 / -1; }
.ag-input { width: 100%; box-sizing: border-box; padding: 6px 8px; border: 1px solid var(--border); border-radius: 7px; background: var(--surface-muted); color: var(--text); font: inherit; font-size: 12px; }
.ag-input:disabled { opacity: .65; }
textarea.ag-input { min-height: 78px; resize: vertical; }
.ag-inline { display: flex; gap: 6px; }
.ag-tools { display: flex; flex-wrap: wrap; gap: 6px; }
.ag-chip { border: 1px solid var(--border); border-radius: 999px; background: none; color: var(--text-muted); font: inherit; font-size: 11px; padding: 2px 10px; cursor: pointer; }
.ag-chip[data-active="true"] { border-color: var(--brand); background: var(--brand-soft); color: var(--brand-text); }
`

const plugin: UiPluginDefinition = {
  id: 'ui-agents',
  name: '智能体设置',
  settingsPages: [{
    id: 'agents',
    title: '智能体',
    order: 15,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)

      const root = document.createElement('div')
      root.className = 'ag'
      const intro = document.createElement('p')
      intro.className = 'ag-intro'
      intro.textContent = '预置智能体是一套可复用的身份与能力边界：指定工具白名单、模型与思考档位后，'
        + '模型可以在任务里按 id 直接选用，而不是靠提示词临时扮演。'
      const head = document.createElement('div')
      head.className = 'ag-head'
      const newButton = document.createElement('button')
      newButton.type = 'button'
      newButton.className = 'ag-btn'
      newButton.dataset.primary = 'true'
      newButton.textContent = '新建智能体'
      head.append(newButton)
      const status = document.createElement('p')
      status.className = 'ag-status'
      const body = document.createElement('div')
      body.className = 'ag-body'
      root.append(intro, head, status, body)
      mount.append(root)

      let disposed = false
      let saving = false
      let state: AgentState = { agents: [] }
      let draft: Draft | undefined
      let tools: UiToolSummary[] = []
      let models: UiModelInfo[] = []
      let pendingDelete: string | undefined
      let deleteTimer: ReturnType<typeof setTimeout> | undefined

      const call = async <T>(operation: string, payload?: unknown): Promise<T> => {
        if (!context.bridge?.invokePlugin) throw new Error('当前宿主不支持插件调用')
        return await context.bridge.invokePlugin(PLUGIN, operation, payload) as T
      }

      const showNote = (text: string, error = false): void => {
        status.textContent = text
        if (error) status.dataset.error = 'true'
        else status.removeAttribute('data-error')
      }

      const normalizeState = (value: unknown): AgentState => {
        const record = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
        const rows = Array.isArray(record.agents) ? record.agents as Agent[] : []
        const defaultAgent = typeof record.defaultAgent === 'string' && record.defaultAgent
          ? record.defaultAgent
          : undefined
        return { agents: rows, ...(defaultAgent ? { defaultAgent } : {}) }
      }

      const persist = async (agents: Agent[], defaultAgent?: string): Promise<boolean> => {
        if (saving) return false
        saving = true
        showNote('正在保存…')
        let next: AgentState
        try {
          next = await call<AgentState>('save', {
            agents,
            ...(defaultAgent ? { defaultAgent } : {}),
          })
        } catch (error) {
          saving = false
          if (!disposed) showNote(errorText(error), true)
          return false
        }
        saving = false
        if (disposed) return true
        state = normalizeState(next)
        showNote('已保存；子代理下一次派发时生效。')
        draw()
        return true
      }

      const emptyDraft = (): Draft => ({
        mode: 'new',
        id: '',
        name: '',
        description: '',
        system: '',
        tools: [],
        provider: '',
        model: '',
        reasoning: '',
        maxIterations: '',
      })

      const draftFromAgent = (agent: Agent): Draft => ({
        mode: 'edit',
        id: agent.id,
        name: agent.name ?? '',
        description: agent.description ?? '',
        system: agent.system ?? '',
        tools: [...(agent.tools ?? [])],
        provider: agent.provider ?? '',
        model: agent.model ?? '',
        reasoning: agent.reasoning ?? '',
        maxIterations: agent.maxIterations === undefined ? '' : String(agent.maxIterations),
      })

      const draw = (): void => {
        if (disposed) return
        body.replaceChildren()
        if (state.agents.length > 0) body.append(renderDefaultRow())
        body.append(renderAgentList())
        if (draft) body.append(renderEditor(draft))
      }

      const renderDefaultRow = (): HTMLElement => {
        const row = document.createElement('div')
        row.className = 'ag-default'
        const label = document.createElement('label')
        label.className = 'ag-label'
        label.append(document.createTextNode('默认智能体'))
        const select = document.createElement('select')
        select.className = 'ag-input'
        const none = document.createElement('option')
        none.value = ''
        none.textContent = '不预设（沿用调用方设置）'
        select.append(none)
        for (const agent of state.agents) {
          const option = document.createElement('option')
          option.value = agent.id
          option.textContent = labelOf(agent)
          select.append(option)
        }
        select.value = state.defaultAgent ?? ''
        select.disabled = saving
        select.addEventListener('change', () => {
          void persist(state.agents, select.value || undefined)
        })
        const hint = document.createElement('p')
        hint.className = 'ag-hint'
        hint.textContent = '任务没有指定 agent 时使用它；不选则不预设。'
        label.append(select)
        row.append(label, hint)
        return row
      }

      const renderAgentList = (): HTMLElement => {
        const list = document.createElement('div')
        list.className = 'ag-list'
        if (state.agents.length === 0) {
          const empty = document.createElement('p')
          empty.className = 'ag-hint'
          empty.textContent = '还没有预置智能体。新建后，模型就能在任务里按 id 选用它。'
          list.append(empty)
          return list
        }
        for (const agent of state.agents) list.append(renderAgentCard(agent))
        return list
      }

      const renderAgentCard = (agent: Agent): HTMLElement => {
        const card = document.createElement('div')
        card.className = 'ag-card'
        const head = document.createElement('div')
        head.className = 'ag-card-head'
        const title = document.createElement('div')
        title.className = 'ag-card-title'
        title.append(document.createTextNode(labelOf(agent)))
        const tag = document.createElement('span')
        tag.className = 'ag-tag'
        tag.textContent = agent.id
        title.append(tag)
        head.append(title)
        card.append(head)

        const parts: string[] = []
        parts.push(agent.provider || agent.model
          ? `模型：${[agent.provider, agent.model].filter(Boolean).join(' / ')}`
          : '模型：继承当前会话')
        parts.push(agent.tools && agent.tools.length > 0 ? `工具：${agent.tools.length} 个` : '工具：继承默认')
        if (agent.maxIterations !== undefined) parts.push(`轮次上限：${agent.maxIterations}`)
        if (state.defaultAgent === agent.id) parts.push('默认')
        const meta = document.createElement('p')
        meta.className = 'ag-hint'
        meta.textContent = parts.join(' · ')
        card.append(meta)

        if (agent.description) {
          const description = document.createElement('p')
          description.className = 'ag-hint'
          description.textContent = agent.description
          card.append(description)
        }

        const actions = document.createElement('div')
        actions.className = 'ag-actions'
        const edit = document.createElement('button')
        edit.type = 'button'
        edit.className = 'ag-btn'
        edit.textContent = '编辑'
        edit.disabled = saving
        edit.addEventListener('click', () => {
          draft = draftFromAgent(agent)
          showNote('')
          draw()
        })
        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'ag-btn'
        remove.textContent = pendingDelete === agent.id ? '确认删除' : '删除'
        if (pendingDelete === agent.id) remove.dataset.danger = 'true'
        remove.disabled = saving
        remove.addEventListener('click', () => {
          void requestDelete(agent.id)
        })
        actions.append(edit, remove)
        card.append(actions)
        return card
      }

      const requestDelete = async (id: string): Promise<void> => {
        if (pendingDelete !== id) {
          pendingDelete = id
          if (deleteTimer !== undefined) clearTimeout(deleteTimer)
          deleteTimer = setTimeout(() => {
            deleteTimer = undefined
            pendingDelete = undefined
            draw()
          }, DELETE_CONFIRM_MS)
          draw()
          return
        }
        if (deleteTimer !== undefined) clearTimeout(deleteTimer)
        deleteTimer = undefined
        pendingDelete = undefined
        if (draft?.mode === 'edit' && draft.id === id) draft = undefined
        await persist(
          state.agents.filter((agent) => agent.id !== id),
          state.defaultAgent === id ? undefined : state.defaultAgent,
        )
      }

      const renderEditor = (current: Draft): HTMLElement => {
        const editor = document.createElement('div')
        editor.className = 'ag-editor'
        const title = document.createElement('p')
        title.className = 'ag-editor-title'
        title.textContent = current.mode === 'new' ? '新建智能体' : `编辑：${current.id}`
        const fields = document.createElement('div')
        fields.className = 'ag-fields'

        const idInput = input(current.id, '如 reviewer', (value) => {
          current.id = value
        })
        idInput.disabled = current.mode === 'edit'
        fields.append(field('id', idInput, current.mode === 'edit'
          ? 'id 是模型引用名，创建后不可修改。'
          : '任务里通过这个 id 选用智能体，需唯一且非空。'))

        fields.append(field('名称', input(current.name, '如 代码审查', (value) => {
          current.name = value
        })))

        const description = field('职责说明', input(current.description, '给模型看的一句话职责', (value) => {
          current.description = value
        }))
        description.dataset.wide = 'true'
        fields.append(description)

        const system = field('身份说明', area(current.system, '该智能体的身份与工作方式', (value) => {
          current.system = value
        }))
        system.dataset.wide = 'true'
        fields.append(system)

        const toolsField = renderToolsField(current)
        toolsField.dataset.wide = 'true'
        fields.append(toolsField)

        fields.append(renderModelField(current))
        fields.append(renderReasoningField(current))

        const maxIterations = input(current.maxIterations, '如 8', (value) => {
          current.maxIterations = value
        })
        maxIterations.type = 'number'
        maxIterations.min = '1'
        fields.append(field('最大轮次', maxIterations, '留空沿用插件默认。'))

        const actions = document.createElement('div')
        actions.className = 'ag-actions'
        const save = document.createElement('button')
        save.type = 'button'
        save.className = 'ag-btn'
        save.dataset.primary = 'true'
        save.textContent = '保存'
        save.disabled = saving
        save.addEventListener('click', () => {
          void saveDraft()
        })
        const cancel = document.createElement('button')
        cancel.type = 'button'
        cancel.className = 'ag-btn'
        cancel.textContent = '取消'
        cancel.disabled = saving
        cancel.addEventListener('click', () => {
          draft = undefined
          showNote('')
          draw()
        })
        actions.append(save, cancel)

        editor.append(title, fields, actions)
        return editor
      }

      const renderToolsField = (current: Draft): HTMLElement => {
        if (tools.length === 0) {
          const control = input(current.tools.join(', '), '多个工具用逗号分隔', (value) => {
            current.tools = splitList(value)
          })
          return field('工具白名单', control, '留空表示继承默认工具集。')
        }
        const wrap = document.createElement('div')
        wrap.className = 'ag-tools'
        for (const tool of tools) {
          const chip = document.createElement('button')
          chip.type = 'button'
          chip.className = 'ag-chip'
          chip.textContent = tool.name
          chip.title = tool.description
          if (current.tools.includes(tool.name)) chip.dataset.active = 'true'
          chip.addEventListener('click', () => {
            const index = current.tools.indexOf(tool.name)
            if (index >= 0) current.tools.splice(index, 1)
            else current.tools.push(tool.name)
            if (current.tools.includes(tool.name)) chip.dataset.active = 'true'
            else chip.removeAttribute('data-active')
          })
          wrap.append(chip)
        }
        return field('工具白名单', wrap, '不选表示继承默认工具集；只列当前已注册的工具。')
      }

      const renderModelField = (current: Draft): HTMLElement => {
        if (models.length === 0) {
          const row = document.createElement('div')
          row.className = 'ag-inline'
          row.append(
            input(current.provider, 'provider，如 deepseek', (value) => {
              current.provider = value.trim()
            }),
            input(current.model, 'model，如 deepseek-chat', (value) => {
              current.model = value.trim()
            }),
          )
          return field('服务 / 模型', row, '留空表示继承当前会话。')
        }
        const select = document.createElement('select')
        select.className = 'ag-input'
        const inherit = document.createElement('option')
        inherit.value = ''
        inherit.textContent = '继承当前会话的模型'
        select.append(inherit)
        const keyOf = (provider: string, model: string): string => `${provider}\u0000${model}`
        const hasValue = Boolean(current.provider || current.model)
        const currentKey = hasValue ? keyOf(current.provider, current.model) : ''
        let matched = !hasValue
        for (const model of models) {
          const option = document.createElement('option')
          option.value = keyOf(model.provider, model.id)
          option.textContent = `${model.providerName ?? model.provider} / ${model.name ?? model.id}`
          select.append(option)
          if (option.value === currentKey) matched = true
        }
        if (hasValue && !matched) {
          const option = document.createElement('option')
          option.value = currentKey
          option.textContent = `当前：${[current.provider, current.model].filter(Boolean).join(' / ')}（不在可用列表）`
          select.append(option)
        }
        select.value = currentKey
        select.addEventListener('change', () => {
          const [provider, model] = select.value.split('\u0000')
          current.provider = provider ?? ''
          current.model = model ?? ''
          draw()
        })
        return field('服务 / 模型', select, '选定后该智能体固定使用这个模型。')
      }

      const renderReasoningField = (current: Draft): HTMLElement => {
        const model = models.find((item) => (
          item.provider === current.provider && item.id === current.model
        ))
        const efforts = model?.reasoningEfforts ?? []
        const listId = 'ag-reasoning-options'
        const options = document.createElement('datalist')
        options.id = listId
        for (const effort of efforts) {
          const option = document.createElement('option')
          option.value = effort
          options.append(option)
        }
        const control = input(current.reasoning, efforts.length > 0 ? efforts.join(' / ') : '留空用模型默认', (value) => {
          current.reasoning = value.trim()
        })
        control.setAttribute('list', listId)
        const wrap = document.createElement('div')
        wrap.append(control, options)
        return field('思考档位', wrap, '只对声明了档位的模型生效；留空表示默认。')
      }

      const saveDraft = async (): Promise<void> => {
        const current = draft
        if (!current || saving) return
        const id = current.id.trim()
        if (!id) {
          showNote('id 不能为空', true)
          return
        }
        if (current.mode === 'new' && state.agents.some((agent) => agent.id === id)) {
          showNote(`id 已存在：${id}`, true)
          return
        }
        const maxIterations = Number(current.maxIterations)
        const agent: Agent = {
          id,
          ...(current.name.trim() ? { name: current.name.trim() } : {}),
          ...(current.description.trim() ? { description: current.description.trim() } : {}),
          ...(current.system.trim() ? { system: current.system.trim() } : {}),
          ...(current.tools.length > 0 ? { tools: [...current.tools] } : {}),
          ...(current.provider.trim() ? { provider: current.provider.trim() } : {}),
          ...(current.model.trim() ? { model: current.model.trim() } : {}),
          ...(current.reasoning.trim() ? { reasoning: current.reasoning.trim() } : {}),
          ...(Number.isFinite(maxIterations) && maxIterations >= 1
            ? { maxIterations: Math.trunc(maxIterations) }
            : {}),
        }
        const originalId = current.mode === 'edit' ? current.id : undefined
        const agents = originalId === undefined
          ? [...state.agents, agent]
          : state.agents.map((item) => (item.id === originalId ? agent : item))
        draft = undefined
        const ok = await persist(agents, state.defaultAgent)
        // 保存失败时保留草稿，用户可以改完直接重试。
        if (!ok && !disposed) draft = current
      }

      newButton.addEventListener('click', () => {
        draft = emptyDraft()
        showNote('')
        draw()
      })

      const load = async (): Promise<void> => {
        showNote('正在读取…')
        try {
          const [next, toolList, modelList] = await Promise.all([
            call<AgentState>('state'),
            context.bridge ? context.bridge.listTools().catch(() => [] as UiToolSummary[]) : Promise.resolve([] as UiToolSummary[]),
            context.bridge?.listModels
              ? context.bridge.listModels().catch(() => [] as UiModelInfo[])
              : Promise.resolve([] as UiModelInfo[]),
          ])
          if (disposed) return
          state = normalizeState(next)
          tools = [...toolList].sort((left, right) => left.name.localeCompare(right.name))
          models = modelList
          showNote('')
          draw()
        } catch (error) {
          if (!disposed) showNote(errorText(error), true)
        }
      }

      void load()

      return (): void => {
        disposed = true
        if (deleteTimer !== undefined) clearTimeout(deleteTimer)
        removeStyle()
        root.remove()
      }
    },
  }],
}

function labelOf(agent: Agent): string {
  return agent.name && agent.name !== agent.id ? agent.name : agent.id
}

function field(label: string, control: HTMLElement, hint?: string): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'ag-field'
  const caption = document.createElement('span')
  caption.className = 'ag-caption'
  caption.textContent = label
  wrap.append(caption, control)
  if (hint) {
    const note = document.createElement('span')
    note.className = 'ag-hint'
    note.textContent = hint
    wrap.append(note)
  }
  return wrap
}

function input(
  value: string,
  placeholder: string,
  onInput: (next: string) => void,
): HTMLInputElement {
  const element = document.createElement('input')
  element.className = 'ag-input'
  element.value = value
  element.placeholder = placeholder
  element.addEventListener('input', () => onInput(element.value))
  return element
}

function area(
  value: string,
  placeholder: string,
  onInput: (next: string) => void,
): HTMLTextAreaElement {
  const element = document.createElement('textarea')
  element.className = 'ag-input'
  element.value = value
  element.placeholder = placeholder
  element.addEventListener('input', () => onInput(element.value))
  return element
}

function splitList(value: string): string[] {
  const items = value
    .split(/[,，\n]+/u)
    .map((item) => item.trim())
    .filter((item) => item !== '')
  return [...new Set(items)]
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export default plugin

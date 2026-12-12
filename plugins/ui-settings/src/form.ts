import type { UiJsonSchema } from '@sigma-plus/ui'

/**
 * 递归 schema 表单：插件配置里有多少层，表单就能画多少层。
 *
 * 支持的结构：
 * - 基本类型：string / number / integer / boolean / enum
 * - 对象：分组展示（嵌套）
 * - 对象数组：可增删的卡片（服务端点、模型列表都靠它）
 * - 基本类型数组：逐项编辑；format=reasoning-efforts 时渲染成档位多选
 * - additionalProperties 为 schema 的对象：键值对编辑（思考预算等）
 * - format=reasoning-params：按同级思考档位逐个编辑请求参数（JSON 对象）
 *
 * 这里只做渲染与就地修改；最终校验交给宿主（写回时会按同一份 schema 校验）。
 */

type Parent = Record<string, unknown> | unknown[]

interface FieldArgs {
  container: HTMLElement
  schema: UiJsonSchema
  /** 字段在父容器里的位置。 */
  key: string | number
  parent: Parent
  /** 同级值，用于 reasoning-level 这类联动字段。 */
  siblings: Record<string, unknown>
  required: boolean
  onDirty: () => void
  /** 重画整张表单：联动字段（如档位变化影响默认档位下拉）需要它。 */
  refresh: () => void
}

export function renderSchemaForm(
  container: HTMLElement,
  schema: UiJsonSchema,
  value: Record<string, unknown>,
  onDirty: () => void,
): () => void {
  const refresh = (): void => {
    container.replaceChildren()
    renderObjectFields(container, schema, value, onDirty, refresh)
  }
  refresh()
  return refresh
}

export function defaultValueOf(schema: UiJsonSchema): unknown {
  if (schema.default !== undefined) return structuredClone(schema.default)
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type
  if (type === 'object') {
    if (!schema.properties) return {}
    const output: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(schema.properties)) {
      const value = defaultValueOf(child)
      if (value !== undefined) output[key] = value
    }
    return output
  }
  if (type === 'array') return []
  if (type === 'boolean') return false
  return undefined
}

function typeOf(schema: UiJsonSchema): string | undefined {
  return Array.isArray(schema.type) ? schema.type[0] : schema.type
}

function renderObjectFields(
  container: HTMLElement,
  schema: UiJsonSchema,
  value: Record<string, unknown>,
  onDirty: () => void,
  refresh: () => void,
): void {
  for (const [key, field] of Object.entries(schema.properties ?? {})) {
    if (field.hidden) continue
    const required = (schema.required ?? []).includes(key)
    const wrapper = document.createElement('div')
    wrapper.className = 'settings-field'
    wrapper.dataset.field = key

    const label = document.createElement('label')
    label.className = 'settings-field-label'
    label.textContent = field.title ?? humanizeKey(key)
    if (required) {
      const mark = document.createElement('span')
      mark.textContent = ' *'
      label.append(mark)
    }
    wrapper.append(label)

    if (field.description) {
      const hint = document.createElement('div')
      hint.className = 'settings-field-hint'
      hint.textContent = field.description
      wrapper.append(hint)
    }

    renderField({
      container: wrapper,
      schema: field,
      key,
      parent: value,
      siblings: value,
      required,
      onDirty,
      refresh,
    })
    container.append(wrapper)
  }
}

function renderField(args: FieldArgs): void {
  const { container, schema, key, parent, onDirty } = args
  const type = typeOf(schema)

  const read = (): unknown => (
    Array.isArray(parent) ? parent[key as number] : parent[key as string]
  )

  const write = (next: unknown): void => {
    if (Array.isArray(parent)) {
      if (next === undefined) parent.splice(key as number, 1)
      else parent[key as number] = next
    } else if (next === undefined) {
      delete parent[key as string]
    } else {
      parent[key as string] = next
    }
    onDirty()
  }

  if (schema.format === 'reasoning-params') {
    renderReasoningParams(container, schema, args, read, write)
    return
  }

  if (type === 'object') {
    renderObjectEditor(container, schema, read, write, onDirty, args.refresh)
    return
  }
  if (type === 'array') {
    renderArrayEditor(container, schema, read, write, onDirty, args.refresh)
    return
  }
  renderPrimitive(container, schema, args, read, write)
}

function renderPrimitive(
  container: HTMLElement,
  schema: UiJsonSchema,
  args: FieldArgs,
  read: () => unknown,
  write: (next: unknown) => void,
): void {
  const value = read()
  const error = document.createElement('div')
  error.className = 'settings-field-error'

  const setValue = (next: unknown): void => {
    write(next)
    error.textContent = ''
  }

  const markError = (message: string): void => {
    error.textContent = message
  }

  const type = typeOf(schema)

  if (type === 'boolean') {
    const label = document.createElement('label')
    label.className = 'settings-check'
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = value === true
    const text = document.createTextNode(input.checked ? '开启' : '关闭')
    input.addEventListener('change', () => {
      setValue(input.checked)
      text.nodeValue = input.checked ? '开启' : '关闭'
    })
    label.append(input, text)
    container.append(label)
    container.append(error)
    return
  }

  if (schema.format === 'reasoning-level') {
    renderReasoningLevel(container, schema, args, value, setValue)
    container.append(error)
    return
  }

  if (schema.enum) {
    const select = document.createElement('select')
    select.className = 'settings-select'
    const options = schema.enum
    options.forEach((option, index) => {
      const item = document.createElement('option')
      item.value = String(index)
      item.textContent = String(option)
      if (Object.is(option, value)) item.selected = true
      select.append(item)
    })
    select.addEventListener('change', () => {
      setValue(schema.enum?.[Number(select.value)])
    })
    container.append(select)
    container.append(error)
    return
  }

  if (type === 'number' || type === 'integer') {
    const input = document.createElement('input')
    input.className = 'settings-input'
    input.type = 'number'
    if (schema.minimum !== undefined) input.min = String(schema.minimum)
    if (schema.maximum !== undefined) input.max = String(schema.maximum)
    input.value = value === undefined || value === null ? '' : String(value)
    input.addEventListener('input', () => {
      if (input.value === '') {
        if (args.required) {
          markError('必填')
          return
        }
        setValue(undefined)
        return
      }
      const number = Number(input.value)
      if (!Number.isFinite(number) || (type === 'integer' && !Number.isInteger(number))) {
        markError(type === 'integer' ? '需要整数' : '需要数字')
        return
      }
      if (schema.minimum !== undefined && number < schema.minimum) {
        markError(`不得小于 ${schema.minimum}`)
        return
      }
      if (schema.maximum !== undefined && number > schema.maximum) {
        markError(`不得大于 ${schema.maximum}`)
        return
      }
      setValue(number)
    })
    container.append(input)
    container.append(error)
    return
  }

  // string（含未声明类型）默认用单行输入。
  const input = document.createElement('input')
  input.className = 'settings-input'
  input.value = value === undefined || value === null ? '' : String(value)
  if (schema.pattern && input.value) {
    input.title = `需匹配 ${schema.pattern}`
  }
  input.addEventListener('input', () => {
    if (input.value === '') {
      if (args.required) markError('必填')
      else setValue(undefined)
      return
    }
    setValue(input.value)
  })
  container.append(input)
  container.append(error)
}

/** 思考档位：先给 dsh 用的标准档位做快捷多选，再允许自定义取值。 */
const REASONING_LEVELS = ['off', 'low', 'medium', 'high', 'max'] as const

function renderArrayEditor(
  container: HTMLElement,
  schema: UiJsonSchema,
  read: () => unknown,
  write: (next: unknown) => void,
  onDirty: () => void,
  refresh: () => void,
): void {
  const raw = read()
  const items = Array.isArray(raw) ? raw as unknown[] : []
  // 字段还没有值时先把数组挂到父对象上，后续增删才能落进草稿。
  if (!Array.isArray(raw)) write(items)

  const itemSchema = schema.items ?? {}
  const itemType = typeOf(itemSchema)

  if (schema.format === 'reasoning-efforts') {
    renderEffortChips(container, schema, items, onDirty, refresh)
    return
  }

  const list = document.createElement('div')
  list.className = 'settings-array'
  container.append(list)

  const rerender = (): void => {
    list.replaceChildren()
    items.forEach((item, index) => {
      const row = document.createElement('div')
      row.className = itemType === 'object' ? 'settings-array-item' : 'settings-kv-row'

      if (itemType === 'object') {
        const head = document.createElement('div')
        head.className = 'settings-array-head'
        const title = document.createElement('span')
        title.className = 'settings-array-title'
        title.textContent = itemTitle(itemSchema, item, index)
        head.append(title, removeButton(() => {
          items.splice(index, 1)
          onDirty()
          rerender()
        }))
        row.append(head)

        const body = document.createElement('div')
        body.className = 'settings-array-body'
        const record = (typeof item === 'object' && item !== null && !Array.isArray(item)
          ? item
          : {}) as Record<string, unknown>
        if (record !== item) items[index] = record
        renderObjectFields(body, itemSchema, record, onDirty, refresh)
        row.append(body)
        list.append(row)
        return
      }

      const input = document.createElement('input')
      input.className = 'settings-input'
      input.value = item === undefined || item === null ? '' : String(item)
      if (itemType === 'number' || itemType === 'integer') input.type = 'number'
      input.addEventListener('input', () => {
        if (input.type === 'number') {
          const number = Number(input.value)
          items[index] = input.value === '' ? '' : (Number.isFinite(number) ? number : input.value)
        } else {
          items[index] = input.value
        }
        onDirty()
      })
      row.append(input, removeButton(() => {
        items.splice(index, 1)
        onDirty()
        rerender()
      }))
      list.append(row)
    })

    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'settings-button-small'
    add.textContent = '+ 添加'
    add.addEventListener('click', () => {
      items.push(defaultValueOf(itemSchema) ?? (itemType === 'object' ? {} : ''))
      onDirty()
      rerender()
    })
    list.append(add)
  }

  rerender()
}

function renderEffortChips(
  container: HTMLElement,
  schema: UiJsonSchema,
  items: unknown[],
  onDirty: () => void,
  refresh: () => void,
): void {
  const levels: string[] = [...REASONING_LEVELS]
  const current = items.filter((item): item is string => typeof item === 'string' && item !== '')

  const chips = document.createElement('div')
  chips.className = 'settings-chips'
  const custom = document.createElement('div')
  custom.className = 'settings-kv-row'

  for (const level of levels) {
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'settings-chip'
    chip.textContent = level
    if (current.includes(level)) chip.dataset.active = 'true'
    chip.addEventListener('click', () => {
      const index = current.indexOf(level)
      if (index >= 0) current.splice(index, 1)
      else current.push(level)
      items.splice(0, items.length, ...current)
      onDirty()
      // 档位变了，默认档位下拉的候选也要跟着重画。
      refresh()
    })
    chips.append(chip)
  }

  const customInput = document.createElement('input')
  customInput.className = 'settings-input'
  customInput.placeholder = '自定义档位（回车添加）'
  const addCustom = (): void => {
    const value = customInput.value.trim()
    if (!value || current.includes(value)) return
    current.push(value)
    items.splice(0, items.length, ...current)
    onDirty()
    refresh()
  }
  customInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    addCustom()
  })
  const addButton = document.createElement('button')
  addButton.type = 'button'
  addButton.className = 'settings-button-small'
  addButton.textContent = '添加'
  addButton.addEventListener('click', addCustom)
  custom.append(customInput, addButton)

  container.append(chips)
  if (current.length > 0) {
    const summary = document.createElement('div')
    summary.className = 'settings-field-hint'
    summary.textContent = `已选：${current.join(' / ')}`
    container.append(summary)
  }
  container.append(custom)
  if (schema.description) {
    const hint = document.createElement('div')
    hint.className = 'settings-field-hint'
    hint.textContent = schema.description
    container.append(hint)
  }
}

/**
 * 档位请求参数：按同级的 reasoningEfforts 为每个档位提供一个 JSON 编辑器。
 * 留空表示该档位不写参数（回退到路由默认）；null 表示显式关闭该档位。
 */
function renderReasoningParams(
  container: HTMLElement,
  schema: UiJsonSchema,
  args: FieldArgs,
  read: () => unknown,
  write: (next: unknown) => void,
): void {
  const value = read()
  const record = (typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value
    : {}) as Record<string, unknown>
  if (record !== value) write(record)

  const rawEfforts = args.siblings.reasoningEfforts
  const efforts = Array.isArray(rawEfforts)
    ? [...new Set(rawEfforts.filter((item): item is string => typeof item === 'string' && item !== ''))]
    : []
  // 档位里已经不再勾选、但仍有参数的键也保留，避免切换档位时悄悄丢配置。
  const keys = [...efforts]
  for (const key of Object.keys(record)) {
    if (!keys.includes(key)) keys.push(key)
  }

  if (keys.length === 0) {
    const hint = document.createElement('div')
    hint.className = 'settings-field-hint'
    hint.textContent = '先在上方选择思考档位，再为每个档位填写请求参数'
    container.append(hint)
    return
  }

  const list = document.createElement('div')
  list.className = 'settings-array'
  for (const key of keys) {
    const row = document.createElement('div')
    row.className = 'settings-array-item'
    const head = document.createElement('div')
    head.className = 'settings-array-head'
    const title = document.createElement('span')
    title.className = 'settings-array-title'
    title.textContent = key
    const status = document.createElement('span')
    status.className = 'settings-field-error'
    head.append(title, status)

    const area = document.createElement('textarea')
    area.className = 'settings-textarea'
    area.placeholder = '留空=不设置；示例 {"reasoning_effort": "high"}'
    const current = record[key]
    area.value = current === undefined ? '' : JSON.stringify(current, null, 2)
    area.addEventListener('input', () => {
      const text = area.value.trim()
      if (text === '') {
        delete record[key]
        write(record)
        status.textContent = ''
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        status.textContent = 'JSON 无效'
        return
      }
      if (parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed))) {
        status.textContent = '需要 JSON 对象或 null'
        return
      }
      record[key] = parsed
      write(record)
      status.textContent = ''
    })
    row.append(head, area)
    list.append(row)
  }
  container.append(list)
  if (schema.description) {
    const hint = document.createElement('div')
    hint.className = 'settings-field-hint'
    hint.textContent = schema.description
    container.append(hint)
  }
}

/** 档位默认值：从同级 reasoningEfforts 生成候选，避免手打错档位名。 */
function renderReasoningLevel(
  container: HTMLElement,
  schema: UiJsonSchema,
  args: FieldArgs,
  value: unknown,
  setValue: (next: unknown) => void,
): void {
  const efforts = args.siblings.reasoningEfforts
  const options = Array.isArray(efforts)
    ? efforts.filter((item): item is string => typeof item === 'string' && item !== '')
    : []

  if (options.length === 0) {
    const input = document.createElement('input')
    input.className = 'settings-input'
    input.placeholder = '先在上方选择思考档位'
    input.value = value === undefined || value === null ? '' : String(value)
    input.addEventListener('input', () => setValue(input.value === '' ? undefined : input.value))
    container.append(input)
    return
  }

  const select = document.createElement('select')
  select.className = 'settings-select'
  const empty = document.createElement('option')
  empty.value = ''
  empty.textContent = '（默认取第一个档位）'
  select.append(empty)
  for (const effort of options) {
    const option = document.createElement('option')
    option.value = effort
    option.textContent = effort
    if (value === effort) option.selected = true
    select.append(option)
  }
  select.addEventListener('change', () => setValue(select.value === '' ? undefined : select.value))
  container.append(select)
  if (schema.description) {
    const hint = document.createElement('div')
    hint.className = 'settings-field-hint'
    hint.textContent = schema.description
    container.append(hint)
  }
}

function renderObjectEditor(
  container: HTMLElement,
  schema: UiJsonSchema,
  read: () => unknown,
  write: (next: unknown) => void,
  onDirty: () => void,
  refresh: () => void,
): void {
  const value = read()
  const record = (typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value
    : {}) as Record<string, unknown>
  // 对象字段第一次展开时先挂到父对象上，子字段的修改才有地方落。
  if (record !== value) write(record)

  if (!schema.properties && typeof schema.additionalProperties === 'object') {
    renderKeyValueEditor(container, schema.additionalProperties, record, write, onDirty)
    return
  }

  const group = document.createElement('div')
  group.className = 'settings-group'
  if (schema.title) {
    const heading = document.createElement('p')
    heading.className = 'settings-group-title'
    heading.textContent = schema.title
    group.append(heading)
  }
  renderObjectFields(group, schema, record, () => {
    write(record)
    onDirty()
  }, refresh)
  container.append(group)
}

/** thinkingBudgets 这类“档位 → 数值”的配置：键值对逐行编辑。 */
function renderKeyValueEditor(
  container: HTMLElement,
  valueSchema: UiJsonSchema,
  record: Record<string, unknown>,
  write: (next: unknown) => void,
  onDirty: () => void,
): void {
  const list = document.createElement('div')

  const rerender = (): void => {
    list.replaceChildren()
    for (const [key, value] of Object.entries(record)) {
      const row = document.createElement('div')
      row.className = 'settings-kv-row'

      const keyInput = document.createElement('input')
      keyInput.className = 'settings-input settings-kv-key'
      keyInput.value = key
      keyInput.placeholder = '档位'
      keyInput.addEventListener('change', () => {
        const nextKey = keyInput.value.trim()
        if (!nextKey || nextKey === key) return
        const next = record[key]
        delete record[key]
        record[nextKey] = next
        write(record)
        onDirty()
        rerender()
      })

      const valueInput = document.createElement('input')
      valueInput.className = 'settings-input settings-kv-value'
      valueInput.placeholder = String(valueSchema.minimum ?? '数值')
      valueInput.value = value === undefined || value === null ? '' : String(value)
      if (typeOf(valueSchema) === 'number' || typeOf(valueSchema) === 'integer') valueInput.type = 'number'
      valueInput.addEventListener('input', () => {
        if (valueInput.value === '') {
          delete record[key]
        } else if (valueInput.type === 'number') {
          const number = Number(valueInput.value)
          record[key] = Number.isFinite(number) ? number : valueInput.value
        } else {
          record[key] = valueInput.value
        }
        write(record)
        onDirty()
      })

      row.append(keyInput, valueInput, removeButton(() => {
        delete record[key]
        write(record)
        onDirty()
        rerender()
      }))
      list.append(row)
    }

    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'settings-button-small'
    add.textContent = '+ 添加键值'
    add.addEventListener('click', () => {
      let index = 1
      let key = `level-${index}`
      while (key in record) {
        index += 1
        key = `level-${index}`
      }
      const numeric = typeOf(valueSchema) === 'number' || typeOf(valueSchema) === 'integer'
      record[key] = numeric ? (valueSchema.minimum ?? defaultValueOf(valueSchema) ?? 0) : ''
      write(record)
      onDirty()
      rerender()
    })
    list.append(add)
  }

  rerender()
  container.append(list)
}

function removeButton(onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'settings-button-small settings-remove'
  button.textContent = '删除'
  button.addEventListener('click', onClick)
  return button
}

function itemTitle(schema: UiJsonSchema, item: unknown, index: number): string {
  if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
    const record = item as Record<string, unknown>
    const preferred = schema.required?.find((key) => typeof record[key] === 'string')
    const fallback = Object.entries(schema.properties ?? {})
      .find(([, field]) => typeOf(field) === 'string')?.[0]
    const key = preferred ?? fallback
    const value = key ? record[key] : undefined
    if (typeof value === 'string' && value.trim()) return value
  }
  return `#${index + 1}`
}

function humanizeKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/[_-]+/gu, ' ')
    .replace(/^./u, (char) => char.toUpperCase())
}

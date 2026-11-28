import type { UiPluginDefinition } from '@sigma-plus/ui'

const STYLE = `
.pk { flex:1; min-height:0; display:flex; flex-direction:column; gap:10px; overflow:auto; font-size:12px; }
.pk h3 { margin:2px 0 0; font-size:12px; font-weight:600; color:var(--text); }
.pk p { margin:0; color:var(--text-muted); line-height:1.6; }
.pk-form { display:flex; flex-direction:column; gap:6px; }
.pk-form label { display:flex; flex-direction:column; gap:3px; color:var(--text-muted); font-size:11px; }
.pk input { min-width:0; height:26px; padding:0 7px; color:var(--text); background:var(--surface); border:1px solid var(--border); border-radius:6px; font:inherit; font-size:12px; }
.pk-actions { display:flex; gap:6px; flex-wrap:wrap; }
.pk button { padding:4px 9px; color:var(--text-muted); background:none; border:1px solid var(--border); border-radius:6px; font:inherit; font-size:11px; cursor:pointer; white-space:nowrap; }
.pk button:hover:not(:disabled) { border-color:var(--brand); color:var(--brand-text); }
.pk button:disabled { opacity:.5; cursor:default; }
.pk-status { padding:7px 9px; border:1px solid var(--border); border-radius:7px; background:var(--surface-muted); white-space:pre-wrap; }
.pk-error { color:#ef5350 !important; }
.pk-list { display:flex; flex-direction:column; gap:6px; }
.pk-doc { display:flex; align-items:center; gap:6px; padding:6px 8px; border:1px solid var(--border); border-radius:7px; }
.pk-doc-main { min-width:0; flex:1; }
.pk-doc-title { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pk-doc-meta { color:var(--text-muted); font-size:11px; }
.pk-results { white-space:pre-wrap; max-height:220px; overflow:auto; padding:8px; background:var(--surface-muted); border-radius:7px; font-size:11px; }
.pk-search { display:flex; gap:6px; }
.pk-search input { flex:1; }
.pk-hint { font-size:11px; }
`

interface DocumentItem {
  id: string
  title: string
  chunkCount: number
  format: string
  warnings?: string[]
}
interface Status {
  root: string
  documentCount: number
  chunkCount: number
  documents: DocumentItem[]
  embedding: { configured: boolean; baseUrl?: string; model?: string; credentialConfigured: boolean }
  index?: { dimension: number; vectors: number }
  parserAvailable?: boolean
  parserError?: string
}
interface Hit { documentTitle: string; text: string; location: Record<string, unknown> }

const plugin: UiPluginDefinition = {
  id: 'ui-personal-knowledge',
  name: '全局个人知识库',
  contributions: [{
    id: 'knowledge.panel', slot: 'files', title: '知识库', order: 60,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      const root = document.createElement('div')
      root.className = 'pk'
      const intro = document.createElement('p')
      intro.className = 'pk-hint'
      intro.textContent = '跨工作区资料库，只收录你主动导入的内容。支持 Markdown、TXT、Word、Excel、PDF 和 PPTX。'
      const configTitle = document.createElement('h3')
      configTitle.textContent = '语义向量服务'
      const form = document.createElement('div')
      form.className = 'pk-form'
      const baseUrl = field('接口根地址', '例如 http://localhost:11434/v1')
      const model = field('Embedding 模型', '填写向量模型，不是聊天模型')
      const credentialRef = field('凭据引用名', '例如 PERSONAL_KNOWLEDGE_KEY；本地免鉴权可留空')
      const apiKey = field('API Key', '保存后不回显；留空表示不修改已有凭据')
      apiKey.input.type = 'password'
      form.append(baseUrl.label, model.label, credentialRef.label, apiKey.label)
      const save = button('保存向量配置')
      const importButton = button('选择并导入文件')
      const rebuild = button('重建向量索引')
      const configActions = document.createElement('div')
      configActions.className = 'pk-actions'
      configActions.append(save, importButton, rebuild)
      const status = document.createElement('p')
      status.className = 'pk-status'
      const listTitle = document.createElement('h3')
      listTitle.textContent = '已导入资料'
      const list = document.createElement('div')
      list.className = 'pk-list'
      const searchTitle = document.createElement('h3')
      searchTitle.textContent = '测试检索'
      const search = document.createElement('div')
      search.className = 'pk-search'
      const query = document.createElement('input')
      query.placeholder = '输入需要跨工作区查找的资料内容'
      const searchButton = button('检索')
      search.append(query, searchButton)
      const results = document.createElement('div')
      results.className = 'pk-results'
      results.hidden = true
      root.append(intro, configTitle, form, configActions, status, listTitle, list, searchTitle, search, results)
      mount.append(root)
      let disposed = false
      let busy = false
      let current: Status | undefined

      const invoke = async <T>(operation: string, payload?: unknown): Promise<T> => {
        if (!context.bridge?.invokePlugin) throw new Error('当前宿主未连接内核')
        return await context.bridge.invokePlugin('personal-knowledge', operation, payload) as T
      }
      const error = (value: unknown): void => {
        status.classList.add('pk-error')
        status.textContent = value instanceof Error ? value.message : String(value)
      }
      const run = async (operation: () => Promise<void>): Promise<void> => {
        if (busy) return
        busy = true
        for (const item of [save, importButton, rebuild, searchButton]) item.disabled = true
        status.classList.remove('pk-error')
        try { await operation() } catch (value) { error(value) } finally {
          busy = false
          if (!disposed) for (const item of [save, importButton, rebuild, searchButton]) item.disabled = false
        }
      }
      const load = async (): Promise<void> => {
        const next = await invoke<Status>('status')
        if (disposed) return
        current = next
        if (document.activeElement !== baseUrl.input) baseUrl.input.value = next.embedding.baseUrl ?? ''
        if (document.activeElement !== model.input) model.input.value = next.embedding.model ?? ''
        status.textContent = `${next.documentCount} 份资料 · ${next.chunkCount} 个知识片段 · ${next.index ? `${next.index.vectors} 条 ${next.index.dimension} 维向量` : '尚未建立向量索引'}`
          + `\nOffice 解析：${next.parserAvailable ? '可用' : `不可用（${next.parserError ?? '未加载'}），当前只能处理 Markdown 与 TXT`}`
          + `\n存储：${next.root}`
        list.replaceChildren()
        if (next.documents.length === 0) {
          const empty = document.createElement('p')
          empty.textContent = '尚未导入资料。可以先选择自己写过的总结、偏好文档或希望参考的 PPT。'
          list.append(empty)
        }
        for (const doc of next.documents) {
          const row = document.createElement('div')
          row.className = 'pk-doc'
          const main = document.createElement('div')
          main.className = 'pk-doc-main'
          const title = document.createElement('div')
          title.className = 'pk-doc-title'
          title.textContent = doc.title
          title.title = doc.id
          const meta = document.createElement('div')
          meta.className = 'pk-doc-meta'
          meta.textContent = `${doc.format} · ${doc.chunkCount} 片段${doc.warnings?.length ? ` · ${doc.warnings.join('；')}` : ''}`
          main.append(title, meta)
          const remove = button('删除')
          remove.addEventListener('click', () => void run(async () => {
            if (!window.confirm(`确定从知识库删除「${doc.title}」？原始文件不受影响。`)) return
            await invoke('remove', { documentId: doc.id })
            await load()
          }))
          row.append(main, remove)
          list.append(row)
        }
      }
      save.addEventListener('click', () => void run(async () => {
        await invoke('configure', { baseUrl: baseUrl.input.value, model: model.input.value, credentialRef: credentialRef.input.value, ...(apiKey.input.value ? { apiKey: apiKey.input.value } : {}) })
        apiKey.input.value = ''
        status.textContent = '配置已保存。请在「应用」页热重启后导入或重建索引。'
      }))
      importButton.addEventListener('click', () => void run(async () => {
        if (!current?.embedding.configured) throw new Error('请先填写并保存 Embedding 配置，热重启后再导入')
        const paths = await context.bridge?.selectFiles?.()
        if (!paths?.length) return
        status.textContent = `正在解析并建立 ${paths.length} 份资料的向量索引…`
        await invoke('import', { paths })
        await load()
      }))
      rebuild.addEventListener('click', () => void run(async () => {
        status.textContent = '正在按当前向量服务重建全部索引…'
        await invoke('rebuild')
        await load()
      }))
      searchButton.addEventListener('click', () => void run(async () => {
        const response = await invoke<{ hits: Hit[] }>('search', { query: query.value })
        results.hidden = false
        results.textContent = response.hits.length ? response.hits.map(hit => `[${hit.documentTitle} · ${JSON.stringify(hit.location)}]\n${hit.text}`).join('\n\n') : '没有找到相关内容'
      }))
      if (!context.bridge?.invokePlugin) {
        for (const item of [save, importButton, rebuild, searchButton]) item.disabled = true
        status.textContent = '浏览器预览模式：未连接内核'
      } else void load().catch(error)
      return () => { disposed = true; removeStyle(); mount.replaceChildren() }
    },
  }],
}

function field(title: string, placeholder: string): { label: HTMLLabelElement; input: HTMLInputElement } {
  const label = document.createElement('label')
  label.textContent = title
  const input = document.createElement('input')
  input.placeholder = placeholder
  label.append(input)
  return { label, input }
}
function button(text: string): HTMLButtonElement {
  const item = document.createElement('button')
  item.type = 'button'
  item.textContent = text
  return item
}

export default plugin

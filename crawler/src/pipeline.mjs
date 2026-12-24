/**
 * Pipeline 引擎 —— 加载 YAML 声明式管线，按步骤驱动 BridgeClient 执行。
 *
 * YAML 结构：
 *   name: <管线名>
 *   url:  <起始地址>（可选，等价于首个 navigate 步骤）
 *   steps:
 *     - action: navigate | click | smart_click | fill | wait | scroll_to | ...
 *       <其余键作为 params>
 *     - action: extract          # 提取步骤（编译为页面内 JS 执行）
 *       name: <提取结果命名>     # 输出到 results.extracts[name]
 *       selector: <CSS 选择器>
 *       fields: { <字段名>: "$text" | "@attr" | ".子选择器" }
 *
 * 确定性执行：任一步失败立即中止，记录失败位置与原因。
 */

import { readFile } from 'node:fs/promises'
import { parse as parseYaml } from 'yaml'
import { BridgeClient } from './bridge-client.mjs'
import { buildExtractScript, extractFromHtml, parseEvaluateResult } from './extract.mjs'

export async function loadPipeline(filePath) {
  const raw = await readFile(filePath, 'utf8')
  const doc = parseYaml(raw)
  return validatePipeline(doc, filePath)
}

export function validatePipeline(doc, source = '<inline>') {
  if (!doc || typeof doc !== 'object') throw new Error(`${source}: 管线必须是 YAML 对象`)
  if (typeof doc.name !== 'string' || !doc.name) throw new Error(`${source}: 缺少 name`)
  if (!Array.isArray(doc.steps) || doc.steps.length === 0) throw new Error(`${source}: 缺少 steps`)
  for (const [i, step] of doc.steps.entries()) {
    if (!step || typeof step !== 'object') throw new Error(`${source}: steps[${i}] 必须是对象`)
    if (typeof step.action !== 'string' || !step.action) throw new Error(`${source}: steps[${i}] 缺少 action`)
  }
  return doc
}

/**
 * 执行管线。返回结构化结果：
 * { pipeline, started_at, finished_at, duration_ms, steps: [...], extracts: {...}, ok }
 */
export async function runPipeline(pipeline, { client, onStep } = {}) {
  const startedAt = new Date()
  const steps = []
  const extracts = {}
  let failed = null
  // 管线级浏览器上下文：new_tab 返回的 tabId 传给后续所有标签页动作，
  // 不依赖“当前活动标签页”，避免 NTP / about:blank / 其他网页造成路由漂移。
  let pipelineTabId = null
  bindExtractClient(client, () => pipelineTabId)

  // 顶层 url 展开为首个 navigate 步骤（若用户没显式写 navigate）。
  const plan = [...pipeline.steps]
  if (pipeline.url && !plan.some((s) => s.action === 'navigate')) {
    plan.unshift({ action: 'navigate', params: { url: pipeline.url } })
  }

  let cleanup = null
  for (const [index, step] of plan.entries()) {
    const action = step.action
    // 参数兼容两种写法：与 action 平铺，或写在 params: {...} 下
    const { action: _a, params: nested, ...rest } = step
    const params = { ...(nested && typeof nested === 'object' ? nested : {}), ...rest }
    if (pipelineTabId !== null && action !== 'new_tab' && action !== 'wait' && params.tabId === undefined) {
      params.tabId = pipelineTabId
    }

    let reply
    try {
      if (action === 'extract') {
        const result = await runExtract(params)
        steps.push({ index, action, success: true, data: { count: result.count } })
        extracts[params.name || `extract_${index}`] = result
        if (onStep) onStep({ index, action, success: true })
        continue
      }
      reply = await client.send(action, params)
    } catch (cause) {
      failed = { step: index, action, error: cause instanceof Error ? cause.message : String(cause) }
      steps.push({ index, action, success: false, error: failed.error })
      break
    }
    // 扩展可能双层包裹：中继 success=true，但 data 内部是 { success: false, error }
    const inner = reply.data
    const innerFailed = inner && typeof inner === 'object' && inner.success === false
    const ok = Boolean(reply.success) && !innerFailed
    const error = innerFailed ? inner.error : reply.error || `${action} 执行失败`
    const entry = ok
      ? { index, action, success: true, data: innerFailed ? inner : reply.data }
      : { index, action, success: false, error }
    steps.push(entry)
    if (ok && action === 'new_tab') {
      const tabId = reply.data?.tabId ?? reply.data?.data?.tabId
      if (!Number.isInteger(tabId)) {
        failed = { step: index, action, error: 'new_tab 未返回 tabId，无法建立确定性标签页上下文' }
        break
      }
      pipelineTabId = tabId
    }
    if (ok && action === 'close_tab' && params.tabId === pipelineTabId) pipelineTabId = null
    if (onStep) onStep(entry)
    if (!ok) {
      failed = { step: index, action, error }
      break
    }
  }

  // 正常 close_tab 后 pipelineTabId 已清空；异常中止时只清理本次创建的标签页。
  if (pipelineTabId !== null) {
    try {
      const reply = await client.send('close_tab', { tabId: pipelineTabId }, 5000)
      cleanup = { tabId: pipelineTabId, success: Boolean(reply.success), ...(reply.success ? {} : { error: reply.error }) }
    } catch (cause) {
      cleanup = { tabId: pipelineTabId, success: false, error: cause instanceof Error ? cause.message : String(cause) }
    }
  }

  const finishedAt = new Date()
  return {
    pipeline: pipeline.name,
    started_at: startedAt.toISOString(),
    finished_at: finishedAt.toISOString(),
    duration_ms: finishedAt - startedAt,
    steps,
    extracts,
    ...(cleanup ? { cleanup } : {}),
    ok: !failed,
    ...(failed ? { error: failed } : {}),
  }
}

async function runExtract(params) {
  const selector = params.selector
  if (!selector || typeof selector !== 'string') throw new Error('extract 步骤缺少 selector')
  const fields = params.fields || {}
  const strategy = params.strategy || 'html'

  if (strategy === 'evaluate') {
    const script = buildExtractScript(selector, fields)
    const reply = await BridgeClientProbe.send('evaluate', { script }, params.timeoutMs)
    if (!reply.success) throw new Error(`evaluate 执行失败: ${reply.error}`)
    return parseEvaluateResult(reply.data)
  }

  // 默认策略：拉整页 HTML，本地 cheerio 解析，不受页面 CSP 限制
  const tabId = BridgeClientProbe.getTabId()
  const reply = await BridgeClientProbe.send('get_page_html', tabId === null ? {} : { tabId }, params.timeoutMs)
  if (!reply.success) throw new Error(`get_page_html 失败: ${reply.error}`)
  const html = extractHtmlText(reply.data)
  if (!html) throw new Error('get_page_html 未返回可用 HTML')
  return extractFromHtml(html, selector, fields)
}

/** 从 get_page_html 的返回数据里取出 HTML 字符串，兼容多层包裹结构。 */
function extractHtmlText(data) {
  // 扩展返回可能是 { success, data: { html } } 双层包裹，递归找字符串字段。
  const candidates = []
  let raw = data
  for (let depth = 0; depth < 3; depth += 1) {
    candidates.push(raw)
    if (!raw || typeof raw !== 'object') break
    if (typeof raw.html === 'string') return raw.html
    if (typeof raw.text === 'string') return raw.text
    if (typeof raw.content === 'string') return raw.content
    const inner = raw.data
    if (inner && typeof inner === 'object') raw = inner
    else break
  }
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue
    for (const key of ['html', 'content', 'text', 'result']) {
      if (typeof c[key] === 'string') return c[key]
    }
  }
  return typeof data === 'string' ? data : null
}

// runExtract 需要复用当前管线的 bridge 连接；用模块级注入避免层层传参。
let BridgeClientProbe = { send: null, getTabId: () => null }
export function bindExtractClient(client, getTabId = () => null) {
  BridgeClientProbe = {
    send: (action, params, timeoutMs) => client.send(action, params, timeoutMs),
    getTabId,
  }
}

/**
 * 提取器 —— 按 CSS 选择器从页面里扒出 div 等元素，支持两种策略：
 *
 * html（默认，推荐）：通过 bridge 的 get_page_html 拉取整页 HTML，
 *   在 Node 本地用 cheerio 解析提取。不受页面 CSP 限制，任何站点都能用。
 *
 * evaluate：通过 bridge 的 evaluate 动作在页面内执行 JS 提取。
 *   仅适用于未启用 unsafe-eval 限制 CSP 的页面，更省流量。
 *
 * fields 规则（两种策略通用）：
 *   "$text"          → 元素自身文本（trim）
 *   "@attrName"      → 元素属性值
 *   ".sub-selector"  → 元素内首个匹配子元素的文本（trim），无匹配为 null
 */

import * as cheerio from 'cheerio'

export function buildExtractScript(selector, fields = {}) {
  const code = `(() => {
  const SEL = ${JSON.stringify(selector)};
  const FIELDS = ${JSON.stringify(fields)};
  const nodes = document.querySelectorAll(SEL);
  const items = [];
  for (const el of nodes) {
    const item = {};
    for (const [key, rule] of Object.entries(FIELDS)) {
      if (rule === '$text') {
        item[key] = (el.textContent || '').trim();
      } else if (typeof rule === 'string' && rule.startsWith('@')) {
        item[key] = el.getAttribute(rule.slice(1));
      } else if (typeof rule === 'string' && rule.includes('@')) {
        const [subSel, attr] = rule.split('@');
        const sub = el.querySelector(subSel);
        item[key] = sub ? sub.getAttribute(attr) : null;
      } else {
        const sub = el.querySelector(rule);
        item[key] = sub ? (sub.textContent || '').trim() : null;
      }
    }
    items.push(item);
  }
  return JSON.stringify({ count: items.length, items });
})()`
  return code
}

/** 本地 cheerio 提取：输入 HTML 字符串，返回 { count, items }。 */
export function extractFromHtml(html, selector, fields = {}) {
  const $ = cheerio.load(html)
  const items = $(selector).map((_, el) => {
    const $el = $(el)
    const item = {}
    for (const [key, rule] of Object.entries(fields)) {
      if (rule === '$text') {
        item[key] = $el.text().trim()
      } else if (typeof rule === 'string' && rule.startsWith('@')) {
        item[key] = $el.attr(rule.slice(1))
      } else if (typeof rule === 'string' && rule.includes('@')) {
        // 子选择器+属性：selector@attr
        const [subSel, attr] = rule.split('@')
        const sub = $el.find(subSel).first()
        item[key] = sub.length ? (sub.attr(attr) ?? null) : null
      } else {
        const sub = $el.find(rule).first()
        item[key] = sub.length ? sub.text().trim() : null
      }
    }
    return item
  }).get()
  return { count: items.length, items }
}

/** 从 evaluate 动作的返回数据里解析出提取结果，兼容多层包裹结构。 */
export function parseEvaluateResult(data) {
  let raw = data
  for (let depth = 0; depth < 3; depth += 1) {
    if (typeof raw === 'string') break
    if (!raw || typeof raw !== 'object') break
    if (typeof raw.result === 'string' || typeof raw.value === 'string' || typeof raw.text === 'string') {
      raw = raw.result ?? raw.value ?? raw.text
      break
    }
    const inner = raw.data
    if (inner && typeof inner === 'object') raw = inner
    else break
  }
  if (typeof raw !== 'string') {
    throw new Error(`evaluate 返回值不是 JSON 字符串: ${JSON.stringify(data)?.slice(0, 200)}`)
  }
  const parsed = JSON.parse(raw)
  if (!parsed || !Array.isArray(parsed.items)) {
    throw new Error('提取结果缺少 items 数组')
  }
  return parsed
}

// DOM 快照：给可交互元素打上 ref，模型后续用 ref 操作，避免手写脆弱的 CSS 选择器

const INTERACTIVE = [
  'a[href]',
  'button',
  'input',
  'select',
  'textarea',
  'summary',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="switch"]',
  '[onclick]',
  '[contenteditable="true"]'
].join(',')

// 生成注入页面执行的采集脚本，返回扁平的元素描述数组
export function snapshotScript({ maxElements = 150, includeText = true } = {}) {
  const limit = Math.max(1, maxElements)
  return [
    '(() => {',
    'const MAX = ' + limit + ';',
    'const INTERACTIVE = ' + JSON.stringify(INTERACTIVE) + ';',
    'const clean = (text) => String(text || "").replace(/\\s+/g, " ").trim();',
    'const isVisible = (el) => {',
    '  if (!el.isConnected) return false;',
    '  const rect = el.getBoundingClientRect();',
    '  if (rect.width <= 0 || rect.height <= 0) return false;',
    '  const style = getComputedStyle(el);',
    '  if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") return false;',
    '  return true;',
    '};',
    'const describe = (el, index) => {',
    '  const rect = el.getBoundingClientRect();',
    '  const tag = el.tagName.toLowerCase();',
    '  const item = {',
    '    ref: "e" + (index + 1),',
    '    tag,',
    '    role: el.getAttribute("role") || "",',
    '    type: el.getAttribute("type") || "",',
    '    text: clean(el.innerText || el.value || "").slice(0, 120),',
    '    name: el.getAttribute("name") || "",',
    '    id: el.id || "",',
    '    placeholder: el.getAttribute("placeholder") || "",',
    '    href: el.getAttribute("href") || "",',
    '    value: (tag === "input" || tag === "textarea" || tag === "select") ? String(el.value || "").slice(0, 80) : "",',
    '    checked: ("checked" in el) ? Boolean(el.checked) : null,',
    '    disabled: Boolean(el.disabled),',
    '    ariaLabel: el.getAttribute("aria-label") || "",',
    '    box: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) }',
    '  };',
    '  el.setAttribute("data-pw-ref", item.ref);',
    '  return item;',
    '};',
    'const interactive = [];',
    // 先清掉上一次快照留下的 ref：本次不再出现的元素若仍带旧 ref，
    // 会和本次同号元素一起被 locator 命中，触发 strict mode 冲突。
    'for (const stale of document.querySelectorAll("[data-pw-ref]")) stale.removeAttribute("data-pw-ref");',
    'for (const el of document.querySelectorAll(INTERACTIVE)) {',
    '  if (interactive.length >= MAX) break;',
    '  if (!isVisible(el)) continue;',
    '  interactive.push(describe(el, interactive.length));',
    '}',
    'const headings = Array.from(document.querySelectorAll("h1,h2,h3,h4"))',
    '  .filter(isVisible)',
    '  .slice(0, 40)',
    '  .map((el) => ({ tag: el.tagName.toLowerCase(), text: clean(el.innerText).slice(0, 120) }));',
    'const bodyText = ' + (includeText ? 'clean(document.body ? document.body.innerText : "").slice(0, 4000)' : '""') + ';',
    'return {',
    '  url: location.href,',
    '  title: document.title,',
    '  scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY), height: Math.round(document.body ? document.body.scrollHeight : 0) },',
    '  counts: { interactive: interactive.length, total: document.querySelectorAll("*").length },',
    '  headings,',
    '  interactive,',
    '  text: bodyText',
    '};',
    '})()'
  ].join('\n')
}

// 按 ref 定位元素
export function refSelector(ref) {
  return '[data-pw-ref="' + String(ref).replace(/"/g, '') + '"]'
}

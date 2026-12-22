import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import css from 'highlight.js/lib/languages/css'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import markdown from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
import { Marked } from 'marked'
import type {
  UiAgentDeltaEnvelope,
  UiAgentEventEnvelope,
  UiAgentStreamEnvelope,
  UiLlmSelection,
  UiModelInfo,
  UiPluginDefinition,
  UiSessionSummary,
} from '@sigma-plus/ui'
import { fileTypeStyle, folderTypeStyle, iconMarkup, CREATOR_SYSTEM_PROMPT } from '@sigma-plus/ui'

hljs.registerLanguage('bash', bash)
hljs.registerLanguage('css', css)
hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('json', json)
hljs.registerLanguage('markdown', markdown)
hljs.registerLanguage('python', python)
hljs.registerLanguage('typescript', typescript)
hljs.registerLanguage('xml', xml)
hljs.registerLanguage('yaml', yaml)

const marked = new Marked({ gfm: true, breaks: true })

/** dsh 的聊天阅读宽度：正文一栏居中，用户气泡靠右，工具/思考占用同一列。 */
const STYLE = `
.chat {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  background: var(--bg);
}
.chat-log {
  flex: 1;
  min-height: 0;
  /* 聊天区只允许纵向滚动：一旦某个节点比正文列宽，横向滚动条会和纵向滚动条挤在
     右下角同一个拐角，拖动时经常抓到错的那一条，看起来就像滚动条被锁死。
     需要横向滚动的内容（如宽表格）自己在节点内部滚。 */
  overflow-x: hidden;
  overflow-y: auto;
  /* 关闭滚动锚定：流式内容在上方增删时浏览器会自己「稳」住视口，
     和下面的自动贴底互相拉扯，表现就是滚动条卡住或回弹。 */
  overflow-anchor: none;
  /* 左侧多留一栏给轮次导航，正文列不会被它压住。 */
  padding: 24px 24px 8px 56px;
  scrollbar-gutter: stable;
}
.chat-column {
  max-width: 760px;
  width: 100%;
  min-width: 0;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  font-size: 14px;
  line-height: 24px;
  color: var(--text);
}
.chat-column > * + * { margin-top: 24px; }
.chat-turn { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.chat-turn-head:empty { display: none; }
/* 每条可见消息的时间都保留日期，避免跨天回看时无法判断消息先后。 */
.chat-timestamp {
  display: block;
  flex: none;
  color: var(--text-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 18px;
  user-select: none;
}
.chat-timestamp-right { align-self: flex-end; text-align: right; }
.chat-assistant > .chat-timestamp { margin-top: 2px; }
/* 每轮结束后的统计标签：由界面插件填充，没有插件时保持空并隐藏 */
.chat-turn-footer { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.chat-turn-footer:empty { display: none; }
.chat-turn-process { min-width: 0; }
.chat-turn-process[hidden] { display: none; }
.chat-turn-process > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 24px;
  cursor: pointer;
  list-style: none;
  user-select: none;
}
.chat-turn-process > summary::-webkit-details-marker { display: none; }
.chat-turn-process > summary:hover { color: var(--text); }
.chat-turn-process[open] > summary .chat-process-chevron { transform: rotate(90deg); }
.chat-turn-meta { margin-left: auto; flex: none; color: var(--text-muted); font-size: 12px; }
.chat-turn-steps { display: flex; flex-direction: column; gap: 4px; padding: 2px 0 2px 20px; }
.chat-turn-response { display: flex; flex-direction: column; gap: 12px; }
.chat-turn-response:empty { display: none; }
/* 回答区抬头：标志 + SIGMA，和 Trae 的助手标识一致。 */
.chat-brand {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: -6px;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.12em;
  line-height: 20px;
  user-select: none;
}
.chat-brand-logo { width: 20px; height: 20px; flex: none; object-fit: contain; }
.chat-brand:only-child { display: none; }
.chat-turn-nav {
  position: absolute;
  /* 贴在聊天区左侧的留白里；聊天日志已经为此让出空间，不会压住正文。 */
  left: 12px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 55%;
  overflow-y: auto;
  padding: 4px;
  z-index: 5;
  /* 导航条自己的滚动条不显示，避免和聊天滚动条混淆。 */
  scrollbar-width: none;
}
.chat-turn-nav::-webkit-scrollbar { width: 0; height: 0; }
.chat-turn-nav[hidden] { display: none; }
.chat-turn-nav-item {
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 24px;
  cursor: pointer;
}
.chat-turn-nav-item:hover { background: var(--surface-muted); color: var(--text); }
.chat-turn-nav-item.active { background: var(--surface-muted); color: var(--text); }
@media (max-width: 900px) {
  .chat-turn-nav { display: none; }
  /* 导航隐藏后把让出来的左留白还给正文。 */
  .chat-log { padding-left: 24px; }
}

.chat-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 90px 0 60px;
  color: var(--text-muted);
  text-align: center;
}
.chat-hero h1 { margin: 0; font-size: 20px; line-height: 28px; font-weight: 600; color: var(--text); }
.chat-hero p { margin: 0; font-size: 13px; }
.chat-hero[hidden] { display: none; }

.chat-msg { min-width: 0; }
.chat-user { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
.chat-bubble {
  max-width: min(560px, 84%);
  padding: 10px 16px;
  border-radius: 20px;
  background: var(--surface-muted);
  color: var(--text);
  font-size: 14px;
  line-height: 22px;
  white-space: pre-wrap;
  word-break: break-word;
}
.chat-assistant { color: var(--text); }

.chat-process { min-width: 0; }
.chat-process > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 24px;
  cursor: pointer;
  list-style: none;
  user-select: none;
}
.chat-process > summary::-webkit-details-marker { display: none; }
.chat-process > summary:hover { color: var(--text); }
.chat-process-chevron {
  flex: none;
  width: 14px;
  height: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: transform 120ms ease;
}
.chat-process[open] > summary .chat-process-chevron { transform: rotate(90deg); }
.chat-process-title { flex: none; }
.chat-process-preview {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-muted);
}
/* 所有展开体统一用这一层：比上方摘要小一号，和正文区分开 */
.chat-expand-body {
  padding: 4px 0 4px 20px;
  color: var(--text-muted);
  font-size: 12.5px;
  line-height: 20px;
}
.chat-expand-body .md { font-size: inherit; line-height: inherit; color: inherit; }
.chat-process.is-error > summary { color: #e8463a; }

/* ── 工具行：一行一个条目，统一用「类型标签 + 名称 + 路径」的结构 ── */
.chat-tool > summary {
  display: block;
  height: auto;
  padding: 1px 0;
}
.chat-tool > summary::-webkit-details-marker { display: none; }
.chat-tool-head {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  border-radius: 6px;
}
.chat-tool-state {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  color: var(--text-muted);
}
.chat-tool.is-error .chat-tool-file-type,
.chat-tool.is-error .chat-tool-file-name { color: #e8463a; }
.chat-tool.is-error .chat-tool-state { color: #e8463a; }
/* 运行中：一道光亮从左到右扫过，表示命令还没拿到结果 */
.chat-tool.is-running .chat-tool-head { overflow: hidden; }
.chat-tool.is-running .chat-tool-head::after {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(
    90deg,
    transparent 0%,
    color-mix(in srgb, var(--text) 9%, transparent) 45%,
    color-mix(in srgb, var(--text) 16%, transparent) 50%,
    color-mix(in srgb, var(--text) 9%, transparent) 55%,
    transparent 100%
  );
  transform: translateX(-100%);
  animation: chat-tool-sweep 1.3s ease-in-out infinite;
}
@keyframes chat-tool-sweep {
  from { transform: translateX(-100%); }
  to { transform: translateX(100%); }
}
@media (prefers-reduced-motion: reduce) {
  .chat-tool.is-running .chat-tool-head::after { animation: none; opacity: 0; }
}
.chat-tool-files {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.chat-tool-files[hidden] { display: none; }
.chat-tool-file {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 12.5px;
  line-height: 20px;
}
.chat-tool-file-type {
  flex: none;
  min-width: 34px;
  color: var(--text-muted);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: .02em;
  text-align: center;
}
.chat-tool-file-name {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
}
/* 涉及具体文件的条目可以点击，在右侧预览里打开 */
.chat-tool-file.is-link { cursor: pointer; }
.chat-tool-file.is-link:hover .chat-tool-file-name {
  text-decoration: underline dotted;
  text-underline-offset: 3px;
}
.chat-tool-file-path {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-muted);
  font-size: 11.5px;
}
.chat-tool-file-stats {
  flex: none;
  display: flex;
  gap: 6px;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
.chat-tool-add { color: #3fb950; }
.chat-tool-del { color: #f85149; }
.chat-composer-extras { display: flex; align-items: center; gap: 4px; }
.chat-tool-extra { margin-top: 8px; }
.chat-tool-extra[hidden] { display: none; }
.chat-tool-body .chat-tool-section + .chat-tool-section { margin-top: 8px; }
.chat-tool-section-label {
  margin-bottom: 4px;
  color: var(--text-muted);
  font-size: 11px;
}
.chat-tool-section.is-error .chat-tool-section-label { color: #e8463a; }

/* ── 工具分组：一条分类摘要 + 当前动作，展开后才是逐条明细 ── */
.chat-tool-group > summary {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
  height: auto;
  padding: 1px 0;
}
.chat-tool-group > summary::-webkit-details-marker { display: none; }
.chat-tool-group-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
}
.chat-tool-group-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-muted);
}
.chat-tool-group[open] .chat-tool-group-text,
.chat-tool-group:hover .chat-tool-group-text { color: var(--text); }
/* 当前正在执行的那一条：分组行下面单独一行，结束即消失 */
.chat-tool-running {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 20px;
  padding-left: 20px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 18px;
}
.chat-tool-running[hidden] { display: none; }
.chat-tool-running::before {
  content: '';
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--brand);
  animation: chat-tool-blink 1.1s ease-in-out infinite;
}
@keyframes chat-tool-blink {
  0%, 100% { opacity: .35; }
  50% { opacity: 1; }
}
.chat-tool-running-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (prefers-reduced-motion: reduce) {
  .chat-tool-running::before { animation: none; }
}
.chat-tool-group-list { display: flex; flex-direction: column; }
/* 过程旁白：模型在两次工具调用之间说的话，和工具行区分开 */
.chat-narration {
  margin: 2px 0;
  padding: 2px 0 2px 10px;
  border-left: 2px solid var(--border);
  color: var(--text);
  font-size: 13px;
  line-height: 21px;
}
.chat-narration .md { font-size: 13px; line-height: 21px; color: inherit; }
.chat-narration .md p { margin: 3px 0; }
.chat-narration .md code { font-size: 12px; }
.chat-pre {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--surface-muted);
  color: var(--text);
  font: 12.5px/1.6 ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', Menlo, monospace;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 320px;
  overflow: auto;
}
.chat-error {
  display: flex;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 10px;
  background: color-mix(in srgb, #e8463a 12%, transparent);
  color: #e8463a;
  font-size: 13px;
  line-height: 20px;
  word-break: break-word;
}

.chat-notice {
  padding: 8px 12px;
  border-radius: 10px;
  background: var(--surface-muted);
  color: var(--text-muted);
  font-size: 13px;
  line-height: 20px;
}

/* ── Markdown ── */
.md { min-width: 0; overflow-wrap: anywhere; }
.md > :first-child { margin-top: 0 !important; }
.md > :last-child { margin-bottom: 0 !important; }
.md p { margin: 14px 0; }
.md h1, .md h2, .md h3, .md h4, .md h5, .md h6 {
  margin: 26px 0 12px;
  color: var(--text);
  font-weight: 600;
  line-height: 1.35;
}
.md h1 { font-size: 21px; }
.md h2 { font-size: 18px; }
.md h3 { font-size: 16px; }
.md h4, .md h5, .md h6 { font-size: 14px; }
.md strong { font-weight: 600; }
.md em { font-style: italic; }
.md a { color: var(--brand-text); text-decoration: none; font-weight: 500; }
.md a:hover { text-decoration: underline dotted; text-underline-offset: 3px; }
.md a.md-file-link { cursor: pointer; }
.md a.md-file-link[data-path] { text-decoration-style: dotted; text-underline-offset: 3px; }
.md ul, .md ol { margin: 12px 0; padding-left: 22px; }
.md li + li { margin-top: 6px; }
.md li > p { margin: 6px 0; }
.md li::marker { color: var(--text-muted); }
.md blockquote {
  margin: 14px 0;
  padding-left: 14px;
  border-left: 2px solid var(--border);
  color: var(--text-muted);
}
.md hr { border: none; height: 1px; margin: 24px 0; background: var(--border); }
.md :not(pre) > code {
  padding: 1px 5px;
  border-radius: 6px;
  border: 0.5px solid var(--border);
  background: var(--surface-muted);
  font-family: ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', Menlo, monospace;
  font-size: 0.875em;
}
.md pre { margin: 14px 0; }
.md pre code {
  display: block;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--surface-muted);
  color: var(--text);
  font-family: ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', Menlo, monospace;
  font-size: 12.5px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-x: auto;
}
.md-code { margin: 14px 0; border-radius: 12px; overflow: hidden; background: var(--surface-muted); }
.md-code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  color: var(--text-muted);
  font-size: 11px;
  line-height: 18px;
  font-family: ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', Menlo, monospace;
}
.md-code-head > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.md-code-copy {
  border: none;
  background: none;
  padding: 0;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.md-code-copy:hover { color: var(--text); }
.md-code pre { margin: 0; }
.md-code pre code { border-radius: 0; background: transparent; padding: 14px 16px; }
/* 宽表格在自己的容器里横向滚动，不把聊天区撑宽（否则会多出一条横向滚动条）。 */
.md-table { max-width: 100%; margin: 14px 0; overflow-x: auto; }
.md-table > table { margin: 0; }
.md table { border-collapse: collapse; width: max-content; max-width: 100%; margin: 14px 0; }
.md th, .md td {
  padding: 8px 14px;
  border-bottom: 0.5px solid var(--border);
  font-size: 13px;
  text-align: left;
  max-width: 320px;
}
.md th { color: var(--text); border-bottom-color: color-mix(in srgb, var(--border) 60%, var(--text-muted)); font-weight: 600; }
.md th:first-child, .md td:first-child { padding-left: 0; }
.md th:last-child, .md td:last-child { padding-right: 0; }
.md img { max-width: 100%; height: auto; border-radius: 10px; }
/* 思考正文用正常文字色；摘要行保持弱化，作为折叠入口 */
.chat-reasoning .md { font-size: 13px; line-height: 20px; color: var(--text); }
.chat-reasoning .md p { margin: 8px 0; }
.chat-reasoning .md ul, .chat-reasoning .md ol { margin: 8px 0; }
.chat-reasoning .md pre code { font-size: 12px; padding: 10px 12px; }

/* ── 输入区 ── */
/* 需要用户作答的表单（ui-ask-user）插在消息区与输入框之间：不遮罩预览，方便边看边答 */
.chat-ask { flex: none; padding: 0 24px 6px; }
.chat-ask:empty { display: none; }
.chat-form {
  display: flex;
  flex-direction: column;
  flex: none;
  padding: 8px 24px 16px;
}
.chat-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  max-width: 760px;
  margin: 0 auto;
  padding: 12px 12px 8px;
  border: 1px solid var(--border);
  border-radius: 24px;
  background: var(--surface);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.18);
  font-size: 14px;
  line-height: 22px;
}
.chat-input {
  width: 100%;
  min-height: 44px;
  max-height: 200px;
  padding: 4px 6px;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font: inherit;
  resize: none;
  overflow-y: auto;
}
.chat-input::placeholder { color: var(--text-muted); }
.chat-bar {
  display: flex;
  align-items: center;
  align-content: flex-start;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.chat-select {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  max-width: min(240px, 100%);
  padding: 0 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  white-space: nowrap;
  cursor: pointer;
  appearance: none;
}
.chat-select:hover { background: var(--surface-muted); color: var(--text); }
.chat-select:disabled { opacity: 0.5; cursor: default; }
.chat-select-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/*
 * 运行模式与思考档位都是有限取值，标签一变长就会改变整行宽度。
 * 输入区工具行是 flex-wrap 的：Agent(37.7px) → Creator(46px) 这点宽度差，
 * 在窄窗口下正好把这一行推过折行阈值，看起来就是「切到 Creator 整行抬高一行」。
 * 两块都按各自最宽的文案预留宽度，切换时占位不变、不再折行。
 */
[data-chat-control="mode"] .chat-select-label { min-width: 3.6em; }
[data-chat-control="reasoning"] .chat-select-label { min-width: 6.6em; }

.chat-select-arrow { flex: none; width: 12px; height: 12px; }
.chat-model { position: relative; flex: none; min-width: 0; }
.chat-model-panel {
  position: absolute;
  z-index: 40;
  bottom: calc(100% + 8px);
  left: 0;
  display: flex;
  width: min(460px, calc(100vw - 48px));
  max-height: 380px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface);
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.26);
}
.chat-model-panel[hidden] { display: none; }
.chat-model-providers, .chat-model-models { min-width: 0; overflow-y: auto; padding: 8px; }
.chat-model-providers[hidden] { display: none; }
.chat-model-providers { width: 150px; flex: none; border-right: 1px solid var(--border); background: var(--surface-muted); }
.chat-model-models { flex: 1; }
.chat-model-heading { padding: 6px 8px; color: var(--text-muted); font-size: 11px; }
.chat-model-option {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.chat-model-option:hover, .chat-model-option[data-active="true"] { background: color-mix(in srgb, var(--brand) 10%, transparent); }
.chat-model-option:disabled { opacity: 0.5; cursor: default; }
.chat-model-option-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.chat-model-option-note { display: block; margin-top: 2px; color: var(--text-muted); font-size: 11px; }
.chat-model-option-check { flex: none; color: var(--brand); }
.chat-model-option-check[hidden] { display: none; }
.chat-composer-extras { display: contents; }
.chat-actions { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.chat-chip {
  height: 28px;
  padding: 0 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.chat-chip:hover { background: var(--surface-muted); color: var(--text); }
.chat-chip:disabled { opacity: 0.5; cursor: default; }
.chat-actions { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.chat-send, .chat-stop {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  padding: 0;
  border: none;
  border-radius: 50%;
  cursor: pointer;
}
.chat-send { background: var(--brand); color: #fff; }
.chat-send:hover:not(:disabled) { filter: brightness(1.08); }
.chat-send:disabled { opacity: 0.4; cursor: default; }
.chat-stop { background: var(--surface-muted); color: var(--text); border: 1px solid var(--border); }
.chat-stop:disabled { opacity: 0.4; cursor: default; }
.chat-stop-icon { width: 10px; height: 10px; border-radius: 2px; background: currentColor; }
.chat-status {
  max-width: 760px;
  width: 100%;
  margin: 0 auto;
  padding: 6px 4px 0;
  color: var(--text-muted);
  font-size: 12px;
  text-align: right;
}
.chat-running {
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 760px;
  width: 100%;
  margin: 0 auto;
  padding: 0 4px 6px;
  color: var(--text-muted);
  font-size: 13px;
}
.chat-running[hidden] { display: none; }
.chat-running::after {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--brand);
  animation: chat-pulse 1s ease-in-out infinite alternate;
}
@keyframes chat-pulse { from { opacity: 0.3; } to { opacity: 1; } }
.chat-todo {
  max-width: 760px;
  width: 100%;
  margin: 0 auto;
  padding: 0 4px 6px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 18px;
}
.chat-todo[hidden] { display: none; }
.chat-todo > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  list-style: none;
}
.chat-todo > summary::-webkit-details-marker { display: none; }
.chat-todo > summary:hover { color: var(--text); }
.chat-todo-chevron {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: transform 120ms ease;
}
.chat-todo[open] > summary .chat-todo-chevron { transform: rotate(90deg); }
.chat-todo-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chat-todo-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px 0 2px 18px;
  max-height: 200px;
  overflow-y: auto;
}
.chat-todo-item { display: flex; align-items: flex-start; gap: 8px; color: var(--text); }
.chat-todo-mark {
  flex: none;
  width: 12px;
  height: 12px;
  margin-top: 3px;
  border: 1.5px solid var(--border);
  border-radius: 50%;
  display: grid;
  place-items: center;
  color: transparent;
  font-size: 8px;
  line-height: 1;
}
.chat-todo-item[data-status="in_progress"] .chat-todo-mark { border-color: var(--brand); }
.chat-todo-item[data-status="in_progress"] .chat-todo-mark::after {
  content: '';
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--brand);
}
.chat-todo-item[data-status="completed"] .chat-todo-mark {
  border-color: #4caf50;
  background: #4caf50;
  color: #fff;
}
.chat-todo-item[data-status="completed"] .chat-todo-text {
  color: var(--text-muted);
  text-decoration: line-through;
}
.chat-todo-text { min-width: 0; word-break: break-word; }
.chat-shells {
  max-width: 760px;
  width: 100%;
  margin: 0 auto;
  padding: 0 4px 6px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 20px;
}
.chat-shells[hidden] { display: none; }
.chat-shells > summary { display: flex; align-items: center; gap: 6px; cursor: pointer; list-style: none; }
.chat-shells > summary::-webkit-details-marker { display: none; }
.chat-shell-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat-shell-list { display: flex; flex-direction: column; gap: 3px; padding-top: 4px; }
.chat-shell-item { display: flex; align-items: center; gap: 8px; min-width: 0; }
.chat-shell-dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--brand); }
.chat-shell-command { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); font: 11.5px/20px ui-monospace, SFMono-Regular, Consolas, monospace; }
.chat-shell-kill { flex: none; width: 22px; height: 22px; padding: 0; border: none; border-radius: 4px; background: transparent; color: var(--text-muted); font: inherit; font-size: 16px; cursor: pointer; }
.chat-shell-kill:hover { background: var(--surface-muted); color: #e8463a; }
.chat-shell-kill:disabled { opacity: .4; cursor: default; }
.chat-shell-error { color: #e8463a; }
.chat-jump {
  position: absolute;
  right: 28px;
  bottom: 168px;
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border: 1px solid var(--border);
  border-radius: 50%;
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.25);
  cursor: pointer;
}
.chat-jump[hidden] { display: none; }

/* ── 对话框附件（参考 dsh：图片缩略图 + 文件卡片） ── */
.chat-attach-rail { display: flex; gap: 8px; overflow-x: auto; padding: 2px 2px 4px; scrollbar-width: thin; }
.chat-attach-rail[hidden] { display: none; }
.chat-attach-thumb {
  position: relative; flex: none; width: 64px; height: 64px; padding: 0;
  border: 1px solid var(--border); border-radius: 14px; overflow: hidden;
  background: var(--surface-muted); cursor: zoom-in;
}
.chat-attach-thumb img { display: block; width: 100%; height: 100%; object-fit: cover; }
.chat-attach-file {
  position: relative; flex: none; display: flex; align-items: center; gap: 10px;
  width: 240px; height: 64px; padding: 0 12px; text-align: left;
  border: 1px solid var(--border); border-radius: 14px; background: var(--surface-muted);
}
.chat-attach-file-icon { display: flex; flex: none; align-items: center; justify-content: center; width: 28px; height: 28px; }
.chat-attach-file-body { display: flex; flex-direction: column; min-width: 0; gap: 2px; }
.chat-attach-name { font-size: 13px; font-weight: 500; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat-attach-meta { font-size: 11px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat-attach-remove {
  position: absolute; top: 4px; right: 4px; display: flex; align-items: center; justify-content: center;
  width: 18px; height: 18px; padding: 0; border: none; border-radius: 50%;
  background: rgba(0, 0, 0, 0.55); color: #fff; font: inherit; font-size: 12px; line-height: 1;
  cursor: pointer; opacity: 0; transition: opacity 0.15s;
}
.chat-attach-thumb:hover .chat-attach-remove,
.chat-attach-file:hover .chat-attach-remove,
.chat-attach-remove:focus-visible { opacity: 1; }
.chat-drop-active .chat-card { border-color: var(--brand); box-shadow: 0 0 0 3px var(--brand-soft); }
.chat-user-stack { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; max-width: min(560px, 84%); }
.chat-user-stack .chat-bubble { max-width: 100%; }
/* 用户气泡上方的图片缩略图：发送后仍然保留，表示图片已随这条消息送出。 */
.chat-user-images { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
.chat-user-image {
  width: 108px; height: 108px; flex: none; overflow: hidden;
  border: 1px solid var(--border); border-radius: 12px; background: var(--surface-muted);
}
.chat-user-image img { display: block; width: 100%; height: 100%; object-fit: cover; }
.chat-user-image.is-loading { background: linear-gradient(100deg, var(--surface-muted), var(--border), var(--surface-muted)); }
.chat-user-image.is-missing {
  display: flex; align-items: center; justify-content: center; padding: 6px;
  color: var(--text-muted); font-size: 11px; line-height: 1.4; text-align: center; word-break: break-all;
}
.chat-user-files { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
.chat-user-file {
  display: inline-flex; align-items: center; gap: 5px; max-width: 240px;
  padding: 3px 9px; border: 1px solid var(--border); border-radius: 999px;
  background: var(--surface); color: var(--text-muted); font-size: 12px; line-height: 18px;
}
.chat-user-file-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat-search-target { outline: 2px solid var(--brand); outline-offset: 4px; border-radius: 6px; }
`

/**
 * 宿主注入的消息只给模型看，不画成用户输入。
 * 正常情况靠 source.kind 判定；早期版本的后台命令回执没有写标记，
 * 只能按固定前缀兜底，否则打开旧会话仍然会被切成两轮。
 */
const LEGACY_SHELL_NOTICE = /^\s*\[(?:后台命令已结束|命令已结束)\]/u

export function hostInjectedKind(message: ChatMessage): string | undefined {
  if (message.source?.kind !== undefined) return message.source.kind
  if (message.role === 'user'
    && typeof message.content === 'string'
    && LEGACY_SHELL_NOTICE.test(message.content)) {
    return 'shell-completion'
  }
  return undefined
}

/**
 * 附件引用块：随消息发给模型，模型先用 read 读文件；
 * 聊天窗口只显示成徽标，正文仍是用户输入。
 */
/**
 * 附件引用块：随消息发给模型，模型用当前可用的工具读取。
 * 不写死 read/glob/grep：CLI Manager 只有 app_* 工具，需要走 App 的 shell 命令读取。
 */
const ATTACHMENT_PREFIX = '以下文件已附加到本轮对话，请用当前可用的读取工具读取：'
const ATTACHMENT_PREFIX_LEGACY = '以下文件已附加到本轮对话，请先用 read 工具读取：'
const FOLDER_ATTACHMENT_PREFIX = '以下文件夹已附加到本轮对话，请用当前可用的文件或命令工具浏览：'
const FOLDER_ATTACHMENT_PREFIX_LEGACY = '以下文件夹已附加到本轮对话，请先用 glob / grep 浏览：'

function buildAttachmentPrompt(files: readonly string[], folders: readonly string[], text: string): string {
  if (files.length === 0 && folders.length === 0) return text
  const blocks: string[] = []
  if (folders.length > 0) {
    blocks.push(`${FOLDER_ATTACHMENT_PREFIX}\n${folders.map((path) => `- ${path}`).join('\n')}`)
  }
  if (files.length > 0) {
    blocks.push(`${ATTACHMENT_PREFIX}\n${files.map((path) => `- ${path}`).join('\n')}`)
  }
  return `${blocks.join('\n\n')}\n\n${text}`
}

/** 读一个“前缀 + - 路径”块；不匹配或没有路径时原样返回。 */
function readPathBlock(source: string, prefix: string): { paths: string[]; rest: string } {
  if (!source.startsWith(prefix)) return { paths: [], rest: source }
  const lines = source.slice(prefix.length).replace(/^\n/u, '').split('\n')
  const paths: string[] = []
  let index = 0
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (!line.startsWith('- ')) break
    paths.push(line.slice(2))
  }
  return { paths, rest: lines.slice(index).join('\n') }
}

/** 兼容旧前缀，避免历史消息里的附件块变成正文。 */
function readPathBlockAny(source: string, prefixes: readonly string[]): { paths: string[]; rest: string } {
  for (const prefix of prefixes) {
    if (!source.startsWith(prefix)) continue
    return readPathBlock(source, prefix)
  }
  return { paths: [], rest: source }
}

function splitAttachmentPrefix(text: string): { files: string[]; folders: string[]; body: string } {
  const folderBlock = readPathBlockAny(text, [FOLDER_ATTACHMENT_PREFIX, FOLDER_ATTACHMENT_PREFIX_LEGACY])
  const fileBlock = readPathBlockAny(
    folderBlock.rest.replace(/^\n/u, ''),
    [ATTACHMENT_PREFIX, ATTACHMENT_PREFIX_LEGACY],
  )
  if (folderBlock.paths.length === 0 && fileBlock.paths.length === 0) {
    return { files: [], folders: [], body: text }
  }
  return {
    files: fileBlock.paths,
    folders: folderBlock.paths,
    body: fileBlock.rest.replace(/^\n/u, '').trimStart(),
  }
}

interface ChatBlock {
  type?: string
  text?: string
  id?: string
  name?: string
  arguments?: string
}

/** 会话里的图片：日志只留 ref，界面按 ref 向宿主取字节。 */
interface ChatImage {
  mediaType?: string
  /** 会话媒体目录里的文件名。 */
  ref?: string
  /** 只在内存里出现的 base64（刚粘贴、还没落盘时）。 */
  data?: string
  name?: string
}

export interface ChatMessage {
  /** 对应消息事件的 ISO 时间；仅供界面展示，不属于模型消息。 */
  timestamp?: string
  role?: string
  content?: string | ChatBlock[]
  isError?: boolean
  source?: { kind?: string }
  images?: readonly ChatImage[]
  name?: string
  toolCallId?: string
  /** 宿主补充的工具结果 details（会话回放时带上，用于还原文件改动统计）。 */
  data?: unknown
}

function textOf(content: string | ChatBlock[] | undefined): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
}

function blocksOf(content: string | ChatBlock[] | undefined): ChatBlock[] {
  return Array.isArray(content) ? content : []
}

const padTimePart = (value: number): string => String(value).padStart(2, '0')

/** 聊天正文始终显示日期与时分；同年不重复年份，跨年保留年份。 */
export function formatChatTimestamp(timestamp: string | undefined, now = new Date()): string {
  if (!timestamp) return ''
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  const day = `${padTimePart(date.getMonth() + 1)}-${padTimePart(date.getDate())}`
  const time = `${padTimePart(date.getHours())}:${padTimePart(date.getMinutes())}`
  const year = date.getFullYear() === now.getFullYear() ? '' : `${date.getFullYear()}-`
  return `${year}${day} ${time}`
}

/** 模型选择器里的计费倍率；0 是免费，也必须显示。 */
export function formatModelMultiplier(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return ''
  return `×${Number(value.toFixed(4))}`
}

function fullChatTimestamp(timestamp: string): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  const day = `${date.getFullYear()}-${padTimePart(date.getMonth() + 1)}-${padTimePart(date.getDate())}`
  const time = `${padTimePart(date.getHours())}:${padTimePart(date.getMinutes())}:${padTimePart(date.getSeconds())}`
  return `${day} ${time}`
}

/** 时间标签挂在每条可见消息旁，不写入 Markdown 或模型消息正文。 */
function appendChatTimestamp(container: HTMLElement, timestamp: string | undefined, align: 'left' | 'right'): void {
  const label = formatChatTimestamp(timestamp)
  if (!label || !timestamp) return
  const time = document.createElement('time')
  time.className = `chat-timestamp chat-timestamp-${align}`
  time.dateTime = timestamp
  time.textContent = label
  time.title = fullChatTimestamp(timestamp)
  time.setAttribute('aria-label', `发送时间：${fullChatTimestamp(timestamp)}`)
  container.append(time)
}


function compact(text: string, max = 72): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function prettyArguments(raw: string | undefined): string {
  if (!raw) return '{}'
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return raw
  }
}

/** 工具行按类型给图标与文案；没登记的工具走通用图标。 */
type ToolKind = 'read' | 'edit' | 'write' | 'shell' | 'search' | 'todo' | 'skill' | 'compaction' | 'generic'

const TOOL_KINDS: Record<string, ToolKind> = {
  read: 'read',
  edit: 'edit',
  write: 'write',
  shell: 'shell',
  shell_wait: 'shell',
  shell_kill: 'shell',
  glob: 'search',
  grep: 'search',
  todo_write: 'todo',
  skill: 'skill',
  // 上下文压缩不是真工具，但复用它同一套过程行（进行中 → 已结束）。
  compact_context: 'compaction',
}

/** 动作标签来自工具类别，不依赖文件名猜测；结果回填后也不会被文件类型覆盖。 */
const TOOL_ACTIONS: Record<ToolKind, string> = {
  read: 'READ',
  edit: 'EDIT',
  write: 'WRITE',
  shell: 'CMD',
  search: 'GLOB',
  todo: 'TODO',
  skill: 'SKILL',
  compaction: 'COMPACT',
  generic: 'TOOL',
}

/** 分组摘要与「正在…」文案里的动词，按类别给，不针对具体工具名。 */
const TOOL_VERBS: Record<ToolKind, string> = {
  read: '读取',
  edit: '编辑',
  write: '写入',
  shell: '执行',
  search: '搜索',
  todo: '更新待办',
  skill: '加载技能',
  compaction: '压缩上下文',
  generic: '调用',
}

const CHECK_ICON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
  + ' stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'
const CROSS_ICON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
  + ' stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M7 7l10 10M17 7 7 17"/></svg>'

function toolKindOf(name: string): ToolKind {
  return TOOL_KINDS[name] ?? 'generic'
}

function parseArguments(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

function basenameOf(path: string): string {
  const parts = path.split(/[\\/]/u).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

function languageOf(className: string): string {
  const match = /language-([\w-]+)/u.exec(className)
  return match?.[1] ?? ''
}

/** 代码块补上语言标签、复制按钮与语法高亮；内容始终来自已净化的 DOM。 */
function enhanceCode(container: HTMLElement): void {
  for (const pre of [...container.querySelectorAll('pre')]) {
    if (pre.parentElement?.classList.contains('md-code')) continue
    const code = pre.querySelector('code')
    if (!code) continue
    const language = languageOf(code.className)
    if (language && hljs.getLanguage(language)) {
      try {
        code.innerHTML = hljs.highlight(code.textContent ?? '', {
          language,
          ignoreIllegals: true,
        }).value
        code.classList.add('hljs')
      } catch {
        // 高亮失败时保留纯文本，不影响消息显示。
      }
    }
    const wrapper = document.createElement('div')
    wrapper.className = 'md-code'
    const head = document.createElement('div')
    head.className = 'md-code-head'
    const label = document.createElement('span')
    label.textContent = language || 'text'
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'md-code-copy'
    copy.textContent = '复制'
    copy.addEventListener('click', () => {
      const text = code.textContent ?? ''
      void (async () => {
        try {
          await navigator.clipboard.writeText(text)
          copy.textContent = '已复制'
          window.setTimeout(() => {
            copy.textContent = '复制'
          }, 1200)
        } catch {
          copy.textContent = '复制失败'
        }
      })()
    })
    head.append(label, copy)
    pre.replaceWith(wrapper)
    wrapper.append(head, pre)
  }
}

const FORBID_TAGS = ['style', 'iframe', 'object', 'embed', 'form']

/** 在 DOMPurify 默认允许的协议之外加上 file:，本地文件链接才能存活到点击阶段。 */
const ALLOWED_LINK_PROTOCOLS = /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|file):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/iu

function decodeHref(href: string): string {
  try {
    return decodeURIComponent(href)
  } catch {
    try {
      return decodeURI(href)
    } catch {
      return href
    }
  }
}

/** Windows 盘符路径（C:\x 或 /C:/x）转成 file:/// URL；其它链接原样返回。 */
function fileUrlOf(href: string): string | undefined {
  const value = decodeHref(href)
  if (/^file:/iu.test(value)) return value
  if (!/^[a-zA-Z]:[\\/]/u.test(value) && !/^\/[a-zA-Z]:[\\/]/u.test(value)) return undefined
  const normalized = value.replace(/\\/gu, '/').replace(/^\//u, '')
  return `file:///${encodeURI(normalized)}`
}

/**
 * DOMPurify 会把 C:\... 当成非法协议直接删掉 href，所以先把它规范成 file:// URL 再清洗。
 * 模板内容不会加载图片或执行脚本，随后仍会经过 DOMPurify。
 */
function normalizeLocalLinks(html: string): string {
  const template = document.createElement('template')
  template.innerHTML = html
  for (const anchor of template.content.querySelectorAll('a[href]')) {
    const href = anchor.getAttribute('href') ?? ''
    const converted = fileUrlOf(href)
    if (converted) anchor.setAttribute('href', converted)
  }
  return template.innerHTML
}

/**
 * 点击链接时的目标解析：file:// 或盘符绝对路径 → 本机文件；其它无协议的写法按工作区相对路径处理。
 * 返回 undefined 表示不是文件链接（外链、锚点等）。
 */
function localPathOf(href: string): string | undefined {
  const value = decodeHref(href)
  if (/^file:/iu.test(value)) {
    const rest = value.replace(/^file:\/+/iu, '')
    if (/^[a-zA-Z]:\//u.test(rest)) return rest
    if (rest.startsWith('/')) return rest
    return `//${rest}`
  }
  if (/^[a-zA-Z]:[\\/]/u.test(value)) return value
  if (/^\/[a-zA-Z]:[\\/]/u.test(value)) return value.slice(1)
  if (/^[a-zA-Z][a-zA-Z+.-]*:/u.test(value)) return undefined
  return value
}

/** 当前工作区根路径：文件链接的相对路径靠它补全成绝对路径（悬停提示用）。 */
let workspaceRoot: string | null = null

/** 把链接目标解析成绝对路径；相对路径以当前工作区根目录为根，外链/锚点返回 undefined。 */
function absolutePathOf(href: string): string | undefined {
  const raw = localPathOf(href)
  if (!raw) return undefined
  // 已是绝对路径：Windows 盘符、UNC、类 Unix 绝对路径
  if (/^[a-zA-Z]:[\\/]/u.test(raw) || raw.startsWith('\\\\') || raw.startsWith('//') || raw.startsWith('/')) return raw
  if (!workspaceRoot) return raw
  const root = workspaceRoot.replace(/[\\/]+$/u, '')
  const rel = raw.replace(/^\.[\\/]/u, '').replace(/^[\\/]+/u, '')
  const sep = root.includes('\\') ? '\\' : '/'
  return `${root}${sep}${rel.replace(/[\\/]+/gu, sep)}`
}

/** 给正文里的文件链接补上绝对路径的悬停提示（title 走系统 tooltip，不受容器裁剪影响）。 */
function annotateFileLinks(container: HTMLElement): void {
  for (const anchor of container.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = anchor.getAttribute('href') ?? ''
    if (href === '' || href.startsWith('#')) continue
    const abs = absolutePathOf(href)
    if (!abs) continue
    const shown = /^[a-zA-Z]:\//u.test(abs) ? abs.replace(/\//gu, '\\') : abs
    anchor.classList.add('md-file-link')
    anchor.setAttribute('data-path', shown)
    anchor.title = shown
  }
}

/** 宽表格套一层自己的横向滚动容器：既不改表格布局，也不让聊天区出现横向滚动条。 */
function wrapTables(container: HTMLElement): void {
  for (const table of [...container.querySelectorAll('table')]) {
    if (table.parentElement?.classList.contains('md-table')) continue
    const wrap = document.createElement('div')
    wrap.className = 'md-table'
    table.replaceWith(wrap)
    wrap.append(table)
  }
}

function renderMarkdown(container: HTMLElement, source: string): void {
  let html: string
  try {
    html = marked.parse(source) as string
  } catch {
    container.textContent = source
    return
  }
  container.innerHTML = DOMPurify.sanitize(normalizeLocalLinks(html), {
    FORBID_TAGS,
    FORBID_ATTR: ['style'],
    ALLOWED_URI_REGEXP: ALLOWED_LINK_PROTOCOLS,
  })
  wrapTables(container)
  enhanceCode(container)
  annotateFileLinks(container)
}

/** 本次应用运行里是否已经尝试过恢复上次的会话；切布局重挂面板时不重复打开。 */
let lastSessionRestored = false

const plugin: UiPluginDefinition = {
  id: 'ui-chat',
  name: '聊天',
  contributions: [{
    id: 'chat.main',
    slot: 'chat',
    order: 10,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      const bridge = context.bridge

      const element = <K extends keyof HTMLElementTagNameMap>(
        tag: K,
        className: string,
      ): HTMLElementTagNameMap[K] => {
        const node = document.createElement(tag)
        node.className = className
        return node
      }
      const chevron = (): HTMLElement => {
        const icon = element('span', 'chat-process-chevron')
        icon.innerHTML = '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M3 2L7 5L3 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
        return icon
      }

      const root = element('div', 'chat')
      const log = element('div', 'chat-log')
      const column = element('div', 'chat-column')
      log.append(column)
      const rail = element('nav', 'chat-turn-nav')
      rail.hidden = true

      const hero = element('div', 'chat-hero')
      const heroTitle = element('h1', '')
      heroTitle.textContent = '开始新的对话'
      const heroHint = element('p', '')
      heroHint.textContent = '输入任务，Enter 发送 · Shift+Enter 换行'
      hero.append(heroTitle, heroHint)
      column.append(hero)

      const jump = element('button', 'chat-jump')
      jump.type = 'button'
      jump.title = '回到底部'
      jump.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7 2.5V11M7 11L3.5 7.5M7 11L10.5 7.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
      jump.hidden = true

      const form = element('form', 'chat-form')
      const running = element('div', 'chat-running')
      running.textContent = '正在生成'
      running.hidden = true
      // 输入框上方的任务摘要：点击展开后能看到完整待办清单。
      const todoLine = document.createElement('details')
      todoLine.className = 'chat-todo'
      todoLine.hidden = true
      todoLine.dataset.chatTodo = 'true'
      const todoSummary = element('summary', '')
      const todoChevron = element('span', 'chat-todo-chevron')
      todoChevron.innerHTML = '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M3 2L7 5L3 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
      const todoTitle = element('span', 'chat-todo-title')
      todoSummary.append(todoChevron, todoTitle)
      const todoList = element('div', 'chat-todo-list')
      todoLine.append(todoSummary, todoList)
      // 当前会话存活的终端进程；无存活进程时整块隐藏。
      const shellLine = document.createElement('details')
      shellLine.className = 'chat-shells'
      shellLine.hidden = true
      const shellSummary = element('summary', '')
      const shellTitle = element('span', 'chat-shell-title')
      shellSummary.append(shellTitle)
      const shellList = element('div', 'chat-shell-list')
      shellLine.append(shellSummary, shellList)
      const card = element('div', 'chat-card')
      const attachRail = element('div', 'chat-attach-rail')
      attachRail.hidden = true
      const input = element('textarea', 'chat-input')
      input.placeholder = '描述你的任务…'
      input.rows = 1
      const bar = element('div', 'chat-bar')
      const selectControl = (id: string, title: string): {
        root: HTMLDivElement
        button: HTMLButtonElement
        label: HTMLSpanElement
      } => {
        const root = element('div', 'chat-model')
        const button = element('button', 'chat-select')
        button.type = 'button'
        button.dataset.chatControl = id
        button.title = title
        const label = element('span', 'chat-select-label')
        const arrow = element('span', 'chat-select-arrow')
        arrow.innerHTML = '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>'
        button.append(label, arrow)
        root.append(button)
        return { root, button, label }
      }
      /** 厂商与模型共用按钮：面板里先选厂商，再选该厂商的模型。 */
      const modelControl = selectControl('model', '选择厂商与模型')
      const modelPanel = element('div', 'chat-model-panel')
      modelPanel.hidden = true
      const providerList = element('div', 'chat-model-providers')
      const modelList = element('div', 'chat-model-models')
      modelPanel.append(providerList, modelList)
      modelControl.root.append(modelPanel)
      const providerSelect = { value: '', hidden: false }
      const modelSelect = { value: '', disabled: false }
      const modelTrigger = modelControl.button
      const modeControl = selectControl('mode', '运行模式')
      const modeSelect = { value: 'agent' }
      /** 把当前模式广播给其它面板（应用面板据此让 builder 会话跟着选中的 App 走）。 */
      const notifyMode = (): void => {
        context.events.emit('chat/mode', { mode: modeSelect.value })
      }
      const modeTrigger = modeControl.button
      /** 运行模式：Agent 用默认工具集，Creator 开放插件管理与文件写权限 */
      modeControl.label.textContent = 'Agent'
      const modeMenu = element('div', 'chat-model-panel')
      modeMenu.hidden = true
      modeMenu.style.width = '180px'
      const modeList = element('div', 'chat-model-models')
      modeMenu.append(modeList)
      modeControl.root.append(modeMenu)
      const reasoningControl = selectControl('reasoning', '思考档位')
      const reasoningSelect = { value: '', hidden: true }
      const reasoningTrigger = reasoningControl.button
      reasoningControl.root.hidden = true
      const reasoningMenu = element('div', 'chat-model-panel')
      reasoningMenu.hidden = true
      reasoningMenu.style.width = '170px'
      const reasoningList = element('div', 'chat-model-models')
      reasoningMenu.append(reasoningList)
      reasoningControl.root.append(reasoningMenu)
      const newSession = element('button', 'chat-chip')
      newSession.type = 'button'
      newSession.textContent = '新对话'
      newSession.title = '清空当前会话，下一条消息将新建会话'
      const actions = element('div', 'chat-actions')
      const stop = element('button', 'chat-stop')
      stop.type = 'button'
      stop.title = '停止'
      stop.innerHTML = '<span class="chat-stop-icon"></span>'
      const send = element('button', 'chat-send')
      send.type = 'submit'
      send.title = '发送'
      send.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 13V3M8 3L3.5 7.5M8 3L12.5 7.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'
      actions.append(stop, send)
      // 输入区扩展位：语音输入等插件把自己的按钮挂在这里。
      const composerExtras = element('div', 'chat-composer-extras')
      bar.append(modelControl.root, modeControl.root, reasoningControl.root, newSession, composerExtras, actions)
      card.append(attachRail, input, bar)
      const status = element('div', 'chat-status')
      form.append(running, todoLine, shellLine, card, status)

      root.append(log, rail, form, jump)
      mount.append(root)

      // 给「询问用户」等插件一个聊天区内的稳定挂载点：表单出现在输入框上方，不挡预览。
      const askHost = element('div', 'chat-ask')
      root.insertBefore(askHost, form)
      context.events.emit('chat/ready', { element: askHost })

      /**
       * 会话级运行登记：不同会话可以同时跑，界面同一时刻只绑定其中一个。
       * 记录只存运行事实与流式缓冲，DOM 由当前绑定的 run 独占。
       */
      interface ChatRun {
        runId: string
        /** 新会话在第一条事件到达前为 null。 */
        sessionId: string | null
        /** 由事件观察到的运行（远程发起 / 界面重载前开始），没有本机 Promise 回调。 */
        observed: boolean
        /** 已收到 turn/end，等待收尾。 */
        finished: boolean
        streamingText: string
        streamingReasoning: string
      }
      const chatRuns = new Map<string, ChatRun>()
      /** 当前画面绑定的 run；null 表示这一屏没有在跑的运行。 */
      let runId: string | null = null
      let runningState = false
      let observedRun = false
      let observedFinished = false
      let sessionId: string | null = null
      /** 刚被「停止」按钮打断的 run：它的迟到结果可以补回会话 id，其它 run 不行。 */
      let stoppedRunId: string | null = null
      let openRevision = 0
      let searchHighlightTimer: ReturnType<typeof setTimeout> | undefined
      /** 历史回放的消息/文本块索引与聊天 DOM 对应，搜索定位不依赖可见序号猜位置。 */
      const replayedMessages = new Map<number, Map<number, HTMLElement>>()
      let following = true
      /** turn/end 事件先于 runAgent 结果到达时，先暂存下来，收尾时再合并。 */
      let pendingUsage: TurnUsage | undefined
      let pendingReason: string | undefined

      /** 按会话找运行；新会话（id 为 null）不参与反查，避免把空白画面接到后台 run 上。 */
      const runForSession = (id: string | null): ChatRun | undefined => {
        if (id === null) return undefined
        for (const run of chatRuns.values()) {
          if (run.sessionId === id) return run
        }
        return undefined
      }

      /** 登记或补全一条运行记录；已有记录优先，避免快照覆盖已收到的增量。 */
      const ensureChatRun = (
        id: string,
        session: string | null,
        snapshot?: { streamingText?: string; streamingReasoning?: string; observed?: boolean },
      ): ChatRun => {
        const existing = chatRuns.get(id)
        if (existing) {
          if (existing.sessionId === null && session !== null) existing.sessionId = session
          return existing
        }
        const created: ChatRun = {
          runId: id,
          sessionId: session,
          observed: snapshot?.observed === true,
          finished: false,
          streamingText: snapshot?.streamingText ?? '',
          streamingReasoning: snapshot?.streamingReasoning ?? '',
        }
        chatRuns.set(id, created)
        return created
      }

      // ── 附件：图片走 image parts，其它文件按路径引用交给 read 工具 ──
      interface ChatAttachment {
        id: string
        kind: 'image' | 'file' | 'folder'
        name: string
        /** 磁盘路径（工作区相对或附加目录绝对）；粘贴的截图没有路径 */
        path?: string
        mediaType?: string
        /** base64，不含 data: 前缀 */
        data?: string
      }

      const SIGMA_PATH_TYPE = 'application/x-sigma-path'
      const MAX_ATTACHMENTS = 8
      const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
      const IMAGE_MEDIA_BY_EXT: Record<string, string> = {
        png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
      }
      let attachments: ChatAttachment[] = []
      let attachSeq = 0

      const fileName = (path: string): string => path.split(/[\\/]/u).filter(Boolean).pop() ?? path
      const extensionOf = (name: string): string => {
        const index = name.lastIndexOf('.')
        return index < 0 || index === name.length - 1 ? '' : name.slice(index + 1).toLowerCase()
      }

      const renderAttachments = (): void => {
        attachRail.replaceChildren()
        attachRail.hidden = attachments.length === 0
        for (const attachment of attachments) {
          const remove = document.createElement('button')
          remove.type = 'button'
          remove.className = 'chat-attach-remove'
          remove.textContent = '×'
          remove.title = '移除'
          remove.addEventListener('click', (event) => {
            event.preventDefault()
            attachments = attachments.filter((item) => item.id !== attachment.id)
            renderAttachments()
          })
          if (attachment.kind === 'image' && attachment.data) {
            const thumb = document.createElement('button')
            thumb.type = 'button'
            thumb.className = 'chat-attach-thumb'
            thumb.title = attachment.name
            const img = document.createElement('img')
            img.src = `data:${attachment.mediaType ?? 'image/png'};base64,${attachment.data}`
            img.alt = attachment.name
            thumb.append(img, remove)
            attachRail.append(thumb)
            continue
          }
          const item = document.createElement('div')
          item.className = 'chat-attach-file'
          item.title = attachment.path ?? attachment.name
          const style = attachment.kind === 'folder'
            ? folderTypeStyle(false)
            : fileTypeStyle(attachment.name)
          const icon = document.createElement('span')
          icon.className = 'chat-attach-file-icon'
          icon.style.color = style.color
          icon.innerHTML = iconMarkup(style)
          const body = document.createElement('span')
          body.className = 'chat-attach-file-body'
          const nameEl = document.createElement('span')
          nameEl.className = 'chat-attach-name'
          nameEl.textContent = attachment.name
          const meta = document.createElement('span')
          meta.className = 'chat-attach-meta'
          meta.textContent = attachment.kind === 'folder'
            ? '文件夹 · 路径引用'
            : [extensionOf(attachment.name).toUpperCase(), '路径引用'].filter(Boolean).join(' · ')
          body.append(nameEl, meta)
          item.append(icon, body, remove)
          attachRail.append(item)
        }
      }

      const pushAttachment = (attachment: ChatAttachment): void => {
        if (attachment.path !== undefined && attachments.some((item) => item.path === attachment.path)) {
          status.textContent = '该文件已在附件里'
          return
        }
        if (attachments.length >= MAX_ATTACHMENTS) {
          status.textContent = `最多附加 ${MAX_ATTACHMENTS} 个文件`
          return
        }
        attachments.push(attachment)
        renderAttachments()
        status.textContent = ''
      }

      /** 文件夹只记路径，由模型用 glob / grep 浏览，不展开成大量文件附件。 */
      const addFolderFromPath = (path: string, nameHint?: string): void => {
        pushAttachment({
          id: `att-${++attachSeq}`,
          kind: 'folder',
          name: nameHint ?? fileName(path),
          path,
        })
      }

      /** 按路径添加附件：图片读出 base64 一起发；其它文件只记路径。 */
      const addAttachmentFromPath = async (
        path: string,
        nameHint?: string,
        isDirectory?: boolean,
      ): Promise<void> => {
        if (isDirectory === true) {
          addFolderFromPath(path, nameHint)
          return
        }
        // 外部调用只给路径时，用 listDir 判断是不是文件夹；读失败按文件处理。
        if (isDirectory === undefined && bridge?.listDir) {
          try {
            await bridge.listDir(path)
            addFolderFromPath(path, nameHint)
            return
          } catch {
            // 不是文件夹或无权读取：继续按文件处理。
          }
        }
        const name = nameHint ?? fileName(path)
        const mediaType = IMAGE_MEDIA_BY_EXT[extensionOf(name)]
        if (mediaType && bridge?.readFileAsBase64) {
          try {
            const { base64 } = await bridge.readFileAsBase64(path)
            pushAttachment({ id: `att-${++attachSeq}`, kind: 'image', name, path, mediaType, data: base64 })
            return
          } catch {
            // 读取失败（太大 / 二进制 / 越界）：退化成路径引用
          }
        }
        pushAttachment({ id: `att-${++attachSeq}`, kind: 'file', name, path })
      }

      const readAsDataUrl = (file: File): Promise<string> => new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
        reader.onerror = () => reject(reader.error ?? new Error('读取失败'))
        reader.readAsDataURL(file)
      })

      /** 粘贴 / 拖入的图片文件（没有磁盘路径，用内存里的字节）。 */
      const addImageFile = async (file: File): Promise<void> => {
        if (!IMAGE_MEDIA_TYPES.has(file.type)) {
          status.textContent = `不支持的图片类型：${file.type || '未知'}`
          return
        }
        try {
          const dataUrl = await readAsDataUrl(file)
          const data = dataUrl.slice(dataUrl.indexOf(',') + 1)
          pushAttachment({
            id: `att-${++attachSeq}`,
            kind: 'image',
            name: file.name || `粘贴的截图-${Date.now()}.png`,
            mediaType: file.type,
            data,
          })
        } catch {
          status.textContent = '读取剪贴板图片失败'
        }
      }

      const clearAttachments = (): void => {
        if (attachments.length === 0) return
        attachments = []
        renderAttachments()
      }

      const onPaste = (event: ClipboardEvent): void => {
        const items = event.clipboardData?.items
        if (!items) return
        const files: File[] = []
        for (const item of items) {
          if (item.kind !== 'file') continue
          const file = item.getAsFile()
          if (file) files.push(file)
        }
        if (files.length === 0) return
        event.preventDefault()
        for (const file of files) void addImageFile(file)
      }

      const canAcceptDrag = (event: DragEvent): boolean => {
        // 内部拖拽优先用事件总线里的路径兜底：某些环境读不到自定义 MIME 的 dataTransfer。
        if (draggedPath !== null) return true
        const types = event.dataTransfer?.types
        return types !== undefined && (types.includes('Files') || types.includes(SIGMA_PATH_TYPE))
      }

      let dragDepth = 0
      /** 文件树拖拽时广播的路径；drop 时作为 dataTransfer 的兜底。 */
      let draggedPath: string | null = null
      let draggedDir = false
      const offDragStart = context.events.on<{ path?: string; isDirectory?: boolean }>('file-drag/start', (payload) => {
        draggedPath = typeof payload?.path === 'string' ? payload.path : null
        draggedDir = payload?.isDirectory === true
      })
      const offDragEnd = context.events.on('file-drag/end', () => {
        draggedPath = null
        draggedDir = false
      })

      const onDragEnter = (event: DragEvent): void => {
        if (!canAcceptDrag(event)) return
        event.preventDefault()
        dragDepth += 1
        root.classList.add('chat-drop-active')
      }
      const onDragOver = (event: DragEvent): void => {
        if (!canAcceptDrag(event)) return
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      }
      const onDragLeave = (event: DragEvent): void => {
        if (!canAcceptDrag(event)) return
        dragDepth = Math.max(0, dragDepth - 1)
        if (dragDepth === 0) root.classList.remove('chat-drop-active')
      }
      const onDrop = (event: DragEvent): void => {
        if (!canAcceptDrag(event)) return
        event.preventDefault()
        dragDepth = 0
        root.classList.remove('chat-drop-active')
        const transfer = event.dataTransfer
        if (!transfer) return
        const internalPath = transfer.getData(SIGMA_PATH_TYPE) || draggedPath
        const internalIsDir = draggedDir
        draggedPath = null
        draggedDir = false
        if (internalPath) {
          void addAttachmentFromPath(internalPath, undefined, internalIsDir)
          return
        }
        for (const file of [...transfer.files]) {
          if (IMAGE_MEDIA_TYPES.has(file.type)) {
            void addImageFile(file)
            continue
          }
          const path = bridge?.getPathForFile?.(file)
          if (path) void addAttachmentFromPath(path, file.name)
          else status.textContent = '无法获取文件路径，请从文件树拖入'
        }
      }

      input.addEventListener('paste', onPaste)
      // 拖拽落点覆盖整个对话区（不只是输入框），和 dsh 的行为一致。
      root.addEventListener('dragenter', onDragEnter)
      root.addEventListener('dragover', onDragOver)
      root.addEventListener('dragleave', onDragLeave)
      root.addEventListener('drop', onDrop)

      // ── 滚动 ──
      /** 贴底容差只留给亚像素与取整误差；留大容差会让"往上滚一点"仍算跟随。 */
      const BOTTOM_EPSILON = 8
      const distanceToBottom = (): number => log.scrollHeight - log.scrollTop - log.clientHeight
      const atBottom = (): boolean => distanceToBottom() <= BOTTOM_EPSILON
      const updateJump = (): void => {
        jump.hidden = following
      }
      const scrollToBottom = (force = false): void => {
        if (!force && !following) return
        log.scrollTop = log.scrollHeight
        // 内容可能在本帧之后才长高（图片解码、折叠体展开、插件往 footer 里塞标签），
        // 下一帧还没贴底就再贴一次，避免「点了到底却停在半路」。
        if (!atBottom()) {
          requestAnimationFrame(() => {
            if (following) log.scrollTop = log.scrollHeight
          })
        }
      }
      const onScroll = (): void => {
        // 离开底部就停止自动跟随。原来的 80px 容差会让用户往上滚一点后仍算「跟随」，
        // 下一段流式内容又把人拉回底部，表现就是滚动条被锁住、往上滚马上弹回去。
        following = atBottom()
        updateJump()
        updateActiveTurn()
      }
      log.addEventListener('scroll', onScroll)
      // 用户一有「往上滚 / 拖滚动条 / 点空白处」的意图就先停掉跟随，
      // 不能等 scroll 事件：流式内容每 60ms 会写一次 scrollTop，抢在事件之前就会把
      // 用户刚拖出去的滚动条拽回底部，看起来就是滚动条被锁死。
      const pauseFollowing = (): void => {
        if (!following) return
        following = false
        updateJump()
      }
      log.addEventListener('wheel', (event) => {
        if (event.deltaY < 0) pauseFollowing()
      }, { passive: true })
      log.addEventListener('pointerdown', (event) => {
        // 只处理落在滚动容器本身上的按下（滚动条、空白区），不打扰内部按钮。
        if (event.target === log) pauseFollowing()
      })
      // 轮次导航条浮在聊天区左侧留白上，滚轮事件到不了聊天列表；直接转发给 log，
      // 否则鼠标停在数字上时滚轮完全没反应。
      const onRailWheel = (event: WheelEvent): void => {
        if (event.deltaY === 0) return
        if (event.deltaY < 0) pauseFollowing()
        log.scrollTop += event.deltaY
        event.preventDefault()
      }
      rail.addEventListener('wheel', onRailWheel, { passive: false })
      jump.addEventListener('click', () => {
        following = true
        updateJump()
        scrollToBottom(true)
      })

      // ── 按轮次组织：每轮 = 用户输入 + 过程（思考/工具）+ 回复 + 统计占位 ──
      interface TurnUsage {
        inputTokens?: number
        outputTokens?: number
        cacheReadTokens?: number
        cacheWriteTokens?: number
        reasoningTokens?: number
      }

      interface TurnModel {
        id: string
        provider: string
        contextWindow?: number
      }

      /** 本轮被工具改动的文件；由工具结果里的 changes 汇总而来。 */
      interface TurnChange {
        path: string
        full: string
        /** 行数统计：二进制文件（docx / 音视频）或外部修改没有准确数字时缺省。 */
        added?: number
        removed?: number
        created: boolean
      }

      interface TurnView {
        element: HTMLElement
        head: HTMLElement
        details: HTMLDetailsElement
        steps: HTMLElement
        response: HTMLElement
        /** 每轮结束后的统计标签容器；由 ui-turn-stats 之类的插件填充。 */
        footer: HTMLElement
        meta: HTMLElement
        nav: HTMLButtonElement
        calls: number
        startedAt: number
        endedAt: number | null
        usage?: TurnUsage
        model?: TurnModel
        /** 本轮改动的文件：key 为绝对路径（没有时退回展示路径）。 */
        changes: Map<string, TurnChange>
        footerSent: boolean
      }
      const turns: TurnView[] = []
      let currentTurn: TurnView | null = null

      const hideHero = (): void => {
        if (!hero.hidden) hero.hidden = true
      }

      const scrollToTurn = (turn: TurnView): void => {
        const offset = turn.element.getBoundingClientRect().top - log.getBoundingClientRect().top
        log.scrollTo({ top: Math.max(0, log.scrollTop + offset - 16), behavior: 'smooth' })
        following = false
        updateJump()
      }

      const createTurn = (): TurnView => {
        const section = element('section', 'chat-turn')
        const head = element('div', 'chat-turn-head')

        const details = document.createElement('details')
        details.className = 'chat-turn-process'
        details.open = true
        details.hidden = true
        const summary = document.createElement('summary')
        const title = element('span', 'chat-turn-process-title')
        title.textContent = '过程'
        const meta = element('span', 'chat-turn-meta')
        meta.textContent = '0 次调用'
        summary.append(chevron(), title, meta)
        const steps = element('div', 'chat-turn-steps chat-expand-body')
        details.append(summary, steps)

        const response = element('div', 'chat-turn-response')
        const footer = element('div', 'chat-turn-footer')
        section.append(head, details, response, footer)
        column.append(section)

        const nav = element('button', 'chat-turn-nav-item')
        nav.type = 'button'
        nav.textContent = String(turns.length + 1)
        nav.title = `第 ${turns.length + 1} 轮`

        const turn: TurnView = {
          element: section,
          head,
          details,
          steps,
          response,
          footer,
          meta,
          nav,
          calls: 0,
          startedAt: Date.now(),
          endedAt: null,
          changes: new Map(),
          footerSent: false,
        }
        nav.addEventListener('click', () => scrollToTurn(turn))
        turns.push(turn)
        rail.append(nav)
        rail.hidden = turns.length < 2
        hideHero()
        return turn
      }

      const ensureTurn = (): TurnView => {
        if (!currentTurn) currentTurn = createTurn()
        return currentTurn
      }

      let lastActiveTurn = -1
      const updateActiveTurn = (): void => {
        if (turns.length === 0) {
          lastActiveTurn = -1
          return
        }
        const logTop = log.getBoundingClientRect().top
        let active = 0
        turns.forEach((turn, index) => {
          if (turn.element.getBoundingClientRect().top - logTop <= 120) active = index
        })
        if (active === lastActiveTurn) return
        lastActiveTurn = active
        turns.forEach((turn, index) => turn.nav.classList.toggle('active', index === active))
        // 导航条自身可能因为轮次太多而溢出（滚动条是隐藏的），保证当前轮次始终可见。
        turns[active]?.nav.scrollIntoView({ block: 'nearest' })
      }

      /** 一轮结束：收起过程，摘要里留下模型调用次数与耗时。 */
      const endTurn = (): void => {
        const turn = currentTurn
        if (!turn) return
        // 还没拿到结果的工具（中断/异常）别一直扫光：结束动画并标明状态。
        for (const row of toolRowList) {
          if (!row.settled) settleToolRow(row, '这次工具调用没有返回结果（本轮已结束）。', true)
        }
        if (turn.endedAt === null) turn.endedAt = Date.now()
        const seconds = Math.max(0, Math.round((turn.endedAt - turn.startedAt) / 1000))
        turn.meta.textContent = `${turn.calls} 次调用${seconds > 0 ? ` · ${seconds}s` : ''}`
        turn.details.open = false
        currentTurn = null
        resetToolGroup()
        updateActiveTurn()
        emitTurnStats(turn)
      }

      /** 把本轮统计交给界面插件渲染（ui-turn-stats 负责标签与上下文环）。 */
      const emitTurnStats = (turn: TurnView): void => {
        if (turn.footerSent) return
        // 历史回放没有实时 usage / 模型信息，跳过以免出现无意义的耗时标签。
        if (!turn.usage && !turn.model && turn.changes.size === 0) return
        turn.footerSent = true
        context.events.emit('chat/turn/finished', {
          element: turn.footer,
          calls: turn.calls,
          durationMs: Math.max(0, (turn.endedAt ?? Date.now()) - turn.startedAt),
          ...(turn.usage ? { usage: turn.usage } : {}),
          ...(turn.model ? { model: turn.model } : {}),
          ...(turn.changes.size > 0 ? { changes: [...turn.changes.values()] } : {}),
        })
      }

      /**
       * 工具结果里的 changes 描述「这次写盘改了哪个文件、增删多少行」。
       * 同类写文件工具都可以给出这个字段，聊天区不关心它是 write 还是 edit。
       */
      const parseChange = (item: unknown): TurnChange | undefined => {
        if (item === null || typeof item !== 'object') return undefined
        const entry = item as Record<string, unknown>
        const full = typeof entry.full === 'string' ? entry.full : ''
        const path = typeof entry.path === 'string' && entry.path !== '' ? entry.path : full
        if (path === '' && full === '') return undefined
        const number = (value: unknown): number | undefined => (
          typeof value === 'number' && Number.isFinite(value) ? value : undefined
        )
        return {
          path,
          full: full || path,
          added: number(entry.added),
          removed: number(entry.removed),
          created: entry.created === true,
        }
      }

      const changesOf = (payload: unknown): unknown[] => {
        const changes = (payload as { changes?: unknown } | undefined)?.changes
        return Array.isArray(changes) ? changes : []
      }

      const sumCount = (left: number | undefined, right: number | undefined): number | undefined => (
        left === undefined ? right : right === undefined ? left : left + right
      )

      /** 工具自己上报的改动：同一文件多次写盘要累加。 */
      const collectChanges = (turn: TurnView, payload: unknown): void => {
        for (const item of changesOf(payload)) {
          const parsed = parseChange(item)
          if (!parsed) continue
          const key = parsed.full
          const previous = turn.changes.get(key)
          turn.changes.set(key, {
            path: previous?.path ?? parsed.path,
            full: key,
            added: sumCount(previous?.added, parsed.added),
            removed: sumCount(previous?.removed, parsed.removed),
            created: previous?.created === true || parsed.created,
          })
        }
      }

      /**
       * 工作区监听兜底发现的变化（脚本/命令直接写盘）：工具已经精确报过的文件只补「新建」标记，
       * 不重复累加行数；没报过的文件按监听结果补进来。
       */
      const mergeDetectedChanges = (turn: TurnView, payload: unknown): void => {
        for (const item of changesOf(payload)) {
          const parsed = parseChange(item)
          if (!parsed) continue
          const key = parsed.full
          const previous = turn.changes.get(key)
          if (previous) {
            turn.changes.set(key, { ...previous, created: previous.created || parsed.created })
            continue
          }
          turn.changes.set(key, parsed)
        }
      }

      /**
       * 每收到一条 assistant 消息就是一次模型调用。
       * 这个次数直接对应 agent-loop 的 maxIterations，比工具步数更有参考价值。
       */
      const bumpCalls = (turn: TurnView = ensureTurn()): void => {
        turn.calls += 1
        turn.meta.textContent = `${turn.calls} 次调用`
      }

      const appendProcess = (node: HTMLElement): void => {
        const turn = ensureTurn()
        hideHero()
        if (turn.details.hidden) {
          turn.details.hidden = false
          turn.details.open = true
        }
        turn.steps.append(node)
      }

      const appendResponse = (className: string): HTMLElement => {
        const turn = ensureTurn()
        hideHero()
        const row = element('div', className)
        turn.response.append(row)
        resetToolGroup()
        return row
      }

      /**
       * 用户气泡顶部的图片缩略图：发送后仍显示，表示图片确实已经进了这一轮。
       * 日志里只有 ref，字节由宿主按会话取回；取不到就退化成文件名标签。
       */
      const appendUserImages = (stack: HTMLElement, images: readonly ChatImage[]): void => {
        if (images.length === 0) return
        const strip = element('div', 'chat-user-images')
        stack.append(strip)
        for (const image of images) {
          const thumb = element('div', 'chat-user-image')
          const label = image.name ?? '图片'
          thumb.title = label
          strip.append(thumb)

          if (image.data !== undefined) {
            const img = document.createElement('img')
            img.src = `data:${image.mediaType ?? 'image/png'};base64,${image.data}`
            img.alt = label
            thumb.append(img)
            continue
          }
          const ref = image.ref
          const targetSession = sessionId
          const readMedia = bridge?.readSessionMedia
          if (ref === undefined || readMedia === undefined || targetSession === null) {
            appendImageFallback(thumb, label)
            continue
          }
          // 缩略图占位：取回字节后替换成 <img>，避免闪烁成空白。
          thumb.classList.add('is-loading')
          void readMedia(targetSession, ref)
            .then((media) => {
              if (!media) {
                thumb.classList.remove('is-loading')
                appendImageFallback(thumb, label)
                return
              }
              const img = document.createElement('img')
              img.src = `data:${media.mediaType};base64,${media.base64}`
              img.alt = label
              thumb.classList.remove('is-loading')
              thumb.replaceChildren(img)
            })
            .catch(() => {
              thumb.classList.remove('is-loading')
              appendImageFallback(thumb, label)
            })
        }
      }

      /** 取不到字节时的降级：显示成一张"图片"标签，至少说明它发出去了。 */
      const appendImageFallback = (thumb: HTMLElement, label: string): void => {
        thumb.classList.add('is-missing')
        thumb.textContent = compact(label, 24)
        thumb.title = label
      }

      const appendUser = (text: string, images: readonly ChatImage[] = [], timestamp?: string): HTMLElement => {
        endTurn()
        const turn = ensureTurn()
        turn.head.replaceChildren()
        const { files, folders, body } = splitAttachmentPrefix(text)
        const row = element('div', 'chat-msg user chat-user')
        const stack = element('div', 'chat-user-stack')
        appendUserImages(stack, images)
        if (files.length > 0 || folders.length > 0) {
          const chips = element('div', 'chat-user-files')
          const appendChip = (path: string, isFolder: boolean): void => {
            const chip = element('span', 'chat-user-file')
            chip.title = path
            const style = isFolder ? folderTypeStyle(false) : fileTypeStyle(path)
            const icon = element('span', '')
            icon.style.color = style.color
            icon.innerHTML = iconMarkup(style, 12)
            const name = element('span', 'chat-user-file-name')
            name.textContent = path.split(/[\\/]/u).filter(Boolean).pop() ?? path
            chip.append(icon, name)
            chips.append(chip)
          }
          for (const path of folders) appendChip(path, true)
          for (const path of files) appendChip(path, false)
          stack.append(chips)
        }
        const bubble = element('div', 'chat-bubble')
        bubble.textContent = body
        stack.append(bubble)
        row.append(stack)
        appendChatTimestamp(row, timestamp, 'right')
        turn.head.append(row)
        turn.details.open = true
        hideHero()
        updateActiveTurn()
        scrollToBottom()
        return row
      }

      /** 每轮回答顶部只放一次品牌抬头，流式与历史回放都会走到这里。 */
      const ensureBrand = (container: HTMLElement): void => {
        if (container.querySelector(':scope > .chat-brand')) return
        const brand = element('div', 'chat-brand')
        const logo = document.createElement('img')
        logo.className = 'chat-brand-logo'
        logo.src = '/assets/sigma-icon.png'
        logo.alt = ''
        logo.draggable = false
        const name = element('span', 'chat-brand-name')
        name.textContent = 'SIGMA'
        brand.append(logo, name)
        container.prepend(brand)
      }

      const appendAssistant = (text: string, timestamp?: string): HTMLElement => {
        const turn = ensureTurn()
        hideHero()
        ensureBrand(turn.response)
        const row = element('div', 'chat-msg assistant chat-assistant')
        const body = element('div', 'md')
        appendChatTimestamp(row, timestamp, 'left')
        row.append(body)
        turn.response.append(row)
        if (text) renderMarkdown(body, text)
        return body
      }

      /**
       * 过程旁白：模型在两次工具调用之间说的话。
       * 放进「过程」里，样式比工具行更轻，方便用户跟进进展。
       */
      const appendNarration = (text: string): HTMLElement => {
        const row = element('div', 'chat-msg chat-process chat-narration')
        const body = element('div', 'md')
        row.append(body)
        if (text) renderMarkdown(body, text)
        appendProcess(row)
        // 旁白把过程切成两段：后面的工具调用另起一组。
        resetToolGroup()
        return body
      }

      /** 已经流式渲染在回答区的那段文字，确认后面还有工具调用时降级为过程旁白。 */
      const demoteToNarration = (body: HTMLElement): void => {
        const row = body.parentElement
        if (!row) return
        row.className = 'chat-msg chat-process chat-narration'
        appendProcess(row)
        resetToolGroup()
      }

      const createReasoning = (): {
        details: HTMLDetailsElement
        body: HTMLElement
        preview: HTMLElement
        group: ToolGroupView
      } => {
        const details = document.createElement('details')
        details.className = 'chat-msg chat-process chat-reasoning'
        const summary = document.createElement('summary')
        const title = element('span', 'chat-process-title')
        title.textContent = '思考'
        const preview = element('span', 'chat-process-preview')
        summary.append(chevron(), title, preview)
        const body = element('div', 'chat-expand-body md')
        details.append(summary, body)
        // 思考并进当前分组：摘要里出现「思考」，正文跟着工具明细一起折叠。
        const group = ensureToolGroup()
        group.reasoning += 1
        group.list.append(details)
        refreshToolGroup(group)
        return { details, body, preview, group }
      }

      const appendReasoning = (text: string): void => {
        const target = createReasoning()
        target.preview.textContent = compact(text)
        renderMarkdown(target.body, text)
        scrollToBottom()
      }

      /** 一条工具行：调用时创建，结果到达后就地更新，不再分成两行。 */
      interface ToolRowView {
        details: HTMLDetailsElement
        rows: HTMLElement
        state: HTMLElement
        body: HTMLElement
        name: string
        kind: ToolKind
        /** 运行文案用的短名称：文件名 / 命令 / 搜索词 / 技能名。 */
        label: string
        /** 文件类工具的真实路径，用于摘要里按文件去重。 */
        path?: string
        settled: boolean
        isError: boolean
        changes: TurnChange[]
        group?: ToolGroupView
      }
      /** 一组连续的工具调用：摘要行 + 当前动作 + 逐条明细。 */
      interface ToolGroupView {
        summaryText: HTMLElement
        runningLine: HTMLElement
        runningText: HTMLElement
        list: HTMLElement
        rows: ToolRowView[]
        /** 并入本组的思考段数：摘要里显示「思考」，正文藏在展开体里。 */
        reasoning: number
        /** 本组还有思考在流式输出：摘要行下显示「正在思考…」。 */
        reasoningStreaming: boolean
      }
      /** 工具条目：所有工具统一成「动作标签 + 名称 + 路径」，和文件改动列表同一种结构。 */
      interface ToolEntry {
        /** 动作标签：READ / EDIT / WRITE / GLOB / GREP / CMD …，不是文件类型。 */
        type: string
        name: string
        detail?: string
        /** 有真实文件路径时，点击条目会在预览面板里打开它。 */
        path?: string
        /** 改动过的文件点击后看 diff，而不是打开文件本身。 */
        diff?: boolean
      }
      const toolRows = new Map<string, ToolRowView>()
      const toolRowList: ToolRowView[] = []
      /** 当前正在累积的分组；遇到旁白、报错或换轮就断开。 */
      let activeToolGroup: ToolGroupView | null = null
      /** 正在流式输出思考的那个分组：结束时要就地刷新它，不能只刷当前分组。 */
      let reasoningGroup: ToolGroupView | null = null

      const toolSection = (labelText: string, content: string, isError = false): HTMLElement => {
        const section = element('div', 'chat-tool-section')
        if (isError) section.classList.add('is-error')
        const label = element('div', 'chat-tool-section-label')
        label.textContent = labelText
        const pre = element('pre', 'chat-pre')
        pre.textContent = content
        section.append(label, pre)
        return section
      }

      const appendToolEntry = (container: HTMLElement, entry: ToolEntry): HTMLElement => {
        const line = element('div', 'chat-tool-file')
        const type = element('span', 'chat-tool-file-type')
        type.textContent = entry.type
        const name = element('span', 'chat-tool-file-name')
        name.textContent = entry.name
        line.append(type, name)
        if (entry.detail) {
          const detail = element('span', 'chat-tool-file-path')
          detail.textContent = entry.detail
          line.append(detail)
        }
        if (entry.path) {
          line.classList.add('is-link')
          line.title = entry.diff ? `查看 ${entry.path} 的改动` : `在预览中打开 ${entry.path}`
          line.addEventListener('click', (event) => {
            // 条目在 <summary> 里：拦下冒泡，避免点链接时把工具行收起/展开。
            event.preventDefault()
            event.stopPropagation()
            context.events.emit(entry.diff ? 'preview/diff' : 'file/open', {
              path: entry.path,
              ...(sessionId ? { sessionId } : {}),
            })
          })
        }
        container.append(line)
        return line
      }

      /** 调用参数 → 条目；拿不到路径或命令时退回工具名，保证总有可读的一行。 */
      const toolEntries = (name: string, args: Record<string, unknown>): ToolEntry[] => {
        const kind = toolKindOf(name)
        if (kind === 'compaction') {
          const before = typeof args.beforeTokens === 'number' ? args.beforeTokens : undefined
          const after = typeof args.afterTokens === 'number' ? args.afterTokens : undefined
          const detail = before !== undefined && after !== undefined
            ? `${formatCompactTokens(before)} → ${formatCompactTokens(after)} tokens`
            : undefined
          return [{ type: TOOL_ACTIONS.compaction, name: '上下文', ...(detail ? { detail } : {}) }]
        }
        const filePath = typeof args.file_path === 'string'
          ? args.file_path
          : (kind === 'search' && typeof args.path === 'string' ? args.path : '')
        if (filePath && (kind === 'read' || kind === 'edit' || kind === 'write')) {
          // 动作不能被文件类型替代：同样一个 .md，必须看得出是读取还是修改。
          return [{
            type: TOOL_ACTIONS[kind],
            name: basenameOf(filePath),
            detail: filePath,
            path: filePath,
            ...(kind === 'read' ? {} : { diff: true }),
          }]
        }
        if (kind === 'shell') {
          const command = typeof args.command === 'string' ? args.command : ''
          return [{ type: 'CMD', name: compact(command, 90) || name }]
        }
        if (kind === 'search') {
          const pattern = typeof args.pattern === 'string' ? args.pattern : ''
          return [{
            type: name === 'glob' ? 'GLOB' : 'GREP',
            name: compact(pattern, 60) || name,
            ...(filePath ? { detail: filePath } : {}),
          }]
        }
        if (kind === 'todo') {
          const todos = Array.isArray(args.todos) ? args.todos.length : undefined
          return [{ type: 'TODO', name: todos === undefined ? '更新待办' : `${todos} 项待办` }]
        }
        if (kind === 'skill') {
          return [{ type: 'SKILL', name: typeof args.name === 'string' ? args.name : '加载技能' }]
        }
        return [{ type: 'TOOL', name: name || '工具' }]
      }

      /** 「思考 · 写入 1 个文件 · 编辑 2 个文件 · 读取 5 个文件 · 搜索 3 次」：文件类按路径去重，其余按次数。 */
      const summariseToolRows = (rows: readonly ToolRowView[], reasoning: number): string => {
        const done = rows.filter((row) => row.settled)
        const files = new Map<ToolKind, Set<string>>()
        const calls = new Map<ToolKind, number>()
        for (const row of done) {
          if (row.kind === 'read' || row.kind === 'edit' || row.kind === 'write') {
            const set = files.get(row.kind) ?? new Set<string>()
            set.add(row.path ?? row.label)
            files.set(row.kind, set)
            continue
          }
          calls.set(row.kind, (calls.get(row.kind) ?? 0) + 1)
        }
        const parts: string[] = []
        if (reasoning > 0) parts.push(reasoning === 1 ? '思考' : `思考 ${reasoning} 段`)
        for (const kind of ['write', 'edit', 'read'] as const) {
          const count = files.get(kind)?.size ?? 0
          if (count > 0) parts.push(`${TOOL_VERBS[kind]} ${count} 个文件`)
        }
        for (const kind of ['search', 'shell', 'skill', 'todo', 'generic'] as const) {
          const count = calls.get(kind) ?? 0
          if (count === 0) continue
          if (kind === 'shell') parts.push(`执行 ${count} 条命令`)
          else if (kind === 'search') parts.push(`搜索 ${count} 次`)
          else if (kind === 'skill') parts.push(`加载 ${count} 个技能`)
          else if (kind === 'todo') parts.push(`更新待办 ${count} 次`)
          else parts.push(`调用 ${count} 个工具`)
        }
        const failed = done.filter((row) => row.isError).length
        if (failed > 0) parts.push(`失败 ${failed} 次`)
        return parts.join(' · ')
      }

      const refreshToolGroup = (group: ToolGroupView): void => {
        group.summaryText.textContent = summariseToolRows(group.rows, group.reasoning) || '处理中…'
        const running = [...group.rows].reverse().find((row) => !row.settled)
        const thinking = group.reasoningStreaming
        group.runningLine.hidden = running === undefined && !thinking
        group.runningText.textContent = running === undefined
          ? (thinking ? '正在思考…' : '')
          : `正在${TOOL_VERBS[running.kind]} ${compact(running.label, 60)}`
      }

      const createToolGroup = (): ToolGroupView => {
        const details = document.createElement('details')
        details.className = 'chat-msg chat-process chat-tool-group'
        const summary = document.createElement('summary')
        const head = element('div', 'chat-tool-group-head')
        const summaryText = element('span', 'chat-tool-group-text')
        summaryText.textContent = '处理中…'
        head.append(summaryText, chevron())
        const runningLine = element('div', 'chat-tool-running')
        runningLine.hidden = true
        const runningText = element('span', 'chat-tool-running-text')
        runningLine.append(runningText)
        summary.append(head, runningLine)
        const list = element('div', 'chat-expand-body chat-tool-group-list')
        details.append(summary, list)
        appendProcess(details)
        return { summaryText, runningLine, runningText, list, rows: [], reasoning: 0, reasoningStreaming: false }
      }

      const ensureToolGroup = (): ToolGroupView => {
        if (activeToolGroup === null) activeToolGroup = createToolGroup()
        return activeToolGroup
      }

      /** 把工具行挂进当前分组：明细藏进折叠体，摘要行与当前动作留在外面。 */
      const registerToolRow = (row: ToolRowView): void => {
        const group = ensureToolGroup()
        row.group = group
        group.rows.push(row)
        group.list.append(row.details)
        refreshToolGroup(group)
      }

      /** 旁白、思考、报错或换轮之后，下一次工具调用重新开一组。 */
      const resetToolGroup = (): void => {
        activeToolGroup = null
      }

      const createToolRow = (
        name: string,
        rawArguments: string | undefined,
        running: boolean,
        callId?: string,
      ): ToolRowView => {
        const details = document.createElement('details')
        details.className = running ? 'chat-msg chat-process chat-tool is-running' : 'chat-msg chat-process chat-tool'
        const summary = document.createElement('summary')
        const head = element('div', 'chat-tool-head')
        const rows = element('div', 'chat-tool-files')
        const entries = toolEntries(name, parseArguments(rawArguments))
        for (const entry of entries) appendToolEntry(rows, entry)
        const state = element('span', 'chat-tool-state')
        head.append(rows, state, chevron())
        summary.append(head)

        const body = element('div', 'chat-expand-body chat-tool-body')
        if (rawArguments !== undefined) body.append(toolSection('参数', prettyArguments(rawArguments)))
        // 工具行内部的扩展位：其它插件（例如 ui-subagent）把子流程画在这里。
        const extra = element('div', 'chat-tool-extra')
        extra.hidden = true
        body.append(extra)
        details.append(summary, body)

        if (callId) {
          context.events.emit('chat/tool/row', {
            callId,
            name,
            container: extra,
            details,
          })
        }

        const kind = toolKindOf(name)
        const primary = entries[0]
        return {
          details,
          rows,
          state,
          body,
          name,
          kind,
          label: primary?.name ?? name,
          ...(primary?.path === undefined ? {} : { path: primary.path }),
          settled: false,
          isError: false,
          changes: [],
        }
      }

      /** 已编辑/已写入的文件：沿用同一条目结构，额外带增删行数。 */
      const renderToolFiles = (row: ToolRowView): void => {
        if (row.changes.length === 0) return
        row.rows.replaceChildren()
        for (const change of row.changes) {
          const name = basenameOf(change.path)
          const line = appendToolEntry(row.rows, {
            type: TOOL_ACTIONS[toolKindOf(row.name)],
            name,
            detail: change.path,
            path: change.full,
            diff: true,
          })
          if (change.added !== undefined || change.removed !== undefined) {
            const stats = element('span', 'chat-tool-file-stats')
            if (change.added !== undefined) {
              const added = element('span', 'chat-tool-add')
              added.textContent = `+${change.added}`
              stats.append(added)
            }
            if (change.removed !== undefined) {
              const removed = element('span', 'chat-tool-del')
              removed.textContent = `-${change.removed}`
              stats.append(removed)
            }
            line.append(stats)
          }
        }
      }

      /** 把工具结果里的 changes 挂到对应的工具行上（同一文件多次改动累加）。 */
      const attachToolChanges = (row: ToolRowView, payload: unknown): void => {
        for (const item of changesOf(payload)) {
          const parsed = parseChange(item)
          if (!parsed) continue
          const existing = row.changes.find((change) => change.full === parsed.full)
          if (!existing) {
            row.changes.push({ ...parsed })
            continue
          }
          existing.added = sumCount(existing.added, parsed.added)
          existing.removed = sumCount(existing.removed, parsed.removed)
          existing.created = existing.created || parsed.created
        }
        renderToolFiles(row)
      }

      const settleToolRow = (row: ToolRowView, content: string, isError: boolean): void => {
        row.settled = true
        row.isError = isError
        row.details.classList.remove('is-running')
        row.details.classList.toggle('is-error', isError)
        row.state.innerHTML = isError ? CROSS_ICON : CHECK_ICON
        const section = toolSection('结果', content || '（无输出）', isError)
        section.classList.add('chat-tool-result-section')
        const previous = row.body.querySelector('.chat-tool-result-section')
        if (previous) previous.replaceWith(section)
        else row.body.append(section)
        if (row.group) refreshToolGroup(row.group)
      }

      const appendToolCall = (name: string, rawArguments: string | undefined, callId?: string): void => {
        const row = createToolRow(name, rawArguments, true, callId)
        toolRowList.push(row)
        if (callId) toolRows.set(callId, row)
        registerToolRow(row)
        scrollToBottom()
      }

      const appendToolResult = (
        name: string,
        content: string,
        isError: boolean,
        callId?: string,
        details?: unknown,
      ): void => {
        let row = callId ? toolRows.get(callId) : undefined
        if (!row) {
          // 没有 call id 的旧日志：按工具名找最近一条还没结果的调用，尽量合并。
          for (let index = toolRowList.length - 1; index >= 0; index -= 1) {
            const candidate = toolRowList[index]
            if (candidate && !candidate.settled && (name === '' || candidate.name === name)) {
              row = candidate
              break
            }
          }
        }
        if (!row) {
          // 连调用记录都没有：补一条已结束的工具行，避免结果丢失。
          row = createToolRow(name || '工具', undefined, false, callId)
          toolRowList.push(row)
          if (callId) toolRows.set(callId, row)
          registerToolRow(row)
        }
        settleToolRow(row, content, isError)
        if (details !== undefined) attachToolChanges(row, details)
        if (callId) {
          // 工具行内部的扩展内容由订阅方自行决定是否渲染（例如子代理的嵌套过程）。
          context.events.emit('chat/tool/result', {
            callId,
            name,
            data: details,
            isError,
          })
        }
        scrollToBottom()
      }

      // ── 压缩过程行：和工具调用同一种可展开结构（进行中 → 已结束） ──
      // loop 的每一步都会发 compaction/start（它事先不知道这一步要不要压缩），
      // 但只有真压缩了或压缩失败才值得在界面上留一行：起点先记成「待定」，
      // 到 compaction/end 确认之后再落成一行，没压缩就整段丢弃。
      let compactionStart: { estimatedTokens?: number; contextWindow?: number } | null = null

      const createCompactionRow = (
        estimatedTokens?: number,
        contextWindow?: number,
      ): ToolRowView => {
        const details = document.createElement('details')
        details.className = 'chat-msg chat-process chat-tool is-running'
        details.dataset.kind = 'compaction'
        const summary = document.createElement('summary')
        const head = element('div', 'chat-tool-head')
        const rows = element('div', 'chat-tool-files')
        const usage = estimatedTokens !== undefined
          ? `${formatCompactTokens(estimatedTokens)}${contextWindow ? ` / ${formatCompactTokens(contextWindow)}` : ''} tokens`
          : ''
        const entry = appendToolEntry(rows, {
          type: TOOL_ACTIONS.compaction,
          name: '上下文',
          ...(usage ? { detail: usage } : {}),
        })
        entry.title = '上下文压缩'
        const state = element('span', 'chat-tool-state')
        head.append(rows, state, chevron())
        summary.append(head)

        const body = element('div', 'chat-expand-body chat-tool-body')
        details.append(summary, body)
        appendProcess(details)
        scrollToBottom()

        return {
          details,
          rows,
          state,
          body,
          name: 'compact_context',
          kind: 'compaction',
          label: '上下文',
          settled: false,
          isError: false,
          changes: [],
        }
      }

      const beginCompaction = (data: {
        estimatedTokens?: number
        contextWindow?: number
      } | undefined): void => {
        compactionStart = {
          ...(data?.estimatedTokens === undefined ? {} : { estimatedTokens: data.estimatedTokens }),
          ...(data?.contextWindow === undefined ? {} : { contextWindow: data.contextWindow }),
        }
      }

      /** 压缩结束：真压缩或压缩失败才落成一行；没压缩就什么都不显示。 */
      const settleCompactionRow = (data: {
        compacted?: boolean
        dropped?: number
        keepCount?: number
        estimatedTokens?: number
        durationMs?: number
        failed?: boolean
      } | undefined): void => {
        const start = compactionStart
        compactionStart = null
        const failed = data?.failed === true
        // 没压缩也没失败：这一步不值得留痕，直接丢弃起点。
        if (data?.compacted !== true && !failed) return

        const row = createCompactionRow(start?.estimatedTokens, start?.contextWindow)
        row.settled = true
        row.details.classList.remove('is-running')
        if (failed) {
          row.isError = true
          row.details.classList.add('is-error')
          row.state.innerHTML = CROSS_ICON
        } else {
          row.state.innerHTML = CHECK_ICON
        }

        const lines: string[] = []
        if (data?.compacted === true) {
          lines.push(`折叠 ${data.dropped ?? 0} 条，保留 ${data.keepCount ?? 0} 条`)
        } else {
          lines.push('压缩失败，本轮未折叠历史')
        }
        if (data?.estimatedTokens !== undefined) {
          lines.push(`压缩后估算 ${formatCompactTokens(data.estimatedTokens)} tokens`)
        }
        if (data?.durationMs !== undefined) {
          lines.push(data.durationMs < 1000
            ? `${Math.max(1, Math.round(data.durationMs))}ms`
            : `${(data.durationMs / 1000).toFixed(1)}s`)
        }
        row.body.append(toolSection('压缩', lines.join('\n'), failed))
        scrollToBottom()
      }

      const appendError = (message: string): void => {
        const row = appendResponse('chat-msg chat-error')
        row.textContent = message
        scrollToBottom()
      }

      /** 手动 /compact 的结果行：与自动压缩同一种形态，只是没有 start/end 事件。 */
      const showManualCompactionResult = (result: {
        ok?: boolean
        dropped?: number
        keepCount?: number
        beforeTokens?: number
        afterTokens?: number
        reason?: string
      } | undefined): void => {
        if (result?.ok === false) return
        const row = createCompactionRow(result?.beforeTokens)
        row.settled = true
        row.details.classList.remove('is-running')
        row.state.innerHTML = CHECK_ICON
        const lines = [`折叠 ${result?.dropped ?? 0} 条，保留 ${result?.keepCount ?? 0} 条`]
        if (result?.afterTokens !== undefined) {
          lines.push(`压缩后估算 ${formatCompactTokens(result.afterTokens)} tokens`)
        }
        lines.push('手动 /compact 触发')
        row.body.append(toolSection('压缩', lines.join('\n'), false))
        scrollToBottom()
      }

      const appendNotice = (message: string): void => {
        const row = appendResponse('chat-msg chat-notice')
        row.textContent = message
        scrollToBottom()
      }

      // ── 流式：文本与思考各一个占位块，最终 message 事件覆盖成完整 Markdown ──
      let streamTextBody: HTMLElement | null = null
      let streamTextRaw = ''
      let streamReasoning: {
        body: HTMLElement
        preview: HTMLElement
        group: ToolGroupView
      } | null = null
      let streamReasoningRaw = ''

      const pendingRender = new WeakMap<HTMLElement, number>()
      const pendingText = new WeakMap<HTMLElement, string>()
      const streamMarkdown = (target: HTMLElement, text: string): void => {
        pendingText.set(target, text)
        if (pendingRender.has(target)) return
        const timer = window.setTimeout(() => {
          pendingRender.delete(target)
          renderMarkdown(target, pendingText.get(target) ?? text)
          scrollToBottom()
        }, 60)
        pendingRender.set(target, timer)
      }
      const flushMarkdown = (element_: HTMLElement, text: string): void => {
        const timer = pendingRender.get(element_)
        if (timer !== undefined) {
          window.clearTimeout(timer)
          pendingRender.delete(element_)
        }
        renderMarkdown(element_, text)
      }

      const resetStream = (): void => {
        streamTextBody = null
        streamTextRaw = ''
        streamReasoning = null
        streamReasoningRaw = ''
        // 思考的「进行中」是分组自己的状态：这里必须关掉当初开启它的那个分组，
        // 否则「正在思考…」会永远挂在那一段上（旧 bug 就是只刷了当前分组）。
        const group = reasoningGroup
        reasoningGroup = null
        if (group) {
          group.reasoningStreaming = false
          refreshToolGroup(group)
        }
      }

      /** 清空对话并把空状态放回去，历史回放和新会话共用。 */
      const clearConversation = (): void => {
        column.replaceChildren(hero)
        hero.hidden = false
        turns.length = 0
        currentTurn = null
        toolRows.clear()
        toolRowList.length = 0
        compactionStart = null
        resetToolGroup()
        rail.replaceChildren()
        rail.hidden = true
        lastActiveTurn = -1
        resetStream()
        replayedMessages.clear()
        if (searchHighlightTimer !== undefined) clearTimeout(searchHighlightTimer)
        following = true
        updateJump()
      }

      const ensureStreamText = (): HTMLElement => {
        if (!streamTextBody) streamTextBody = appendAssistant('', new Date().toISOString())
        return streamTextBody
      }

      const ensureStreamReasoning = (): { body: HTMLElement; preview: HTMLElement } => {
        if (!streamReasoning) {
          // 上一段思考的「进行中」还没收尾（例如中途换了分组）：先把它关掉，
          // 否则那个分组上的「正在思考…」会永久挂住。
          const previous = reasoningGroup
          reasoningGroup = null
          if (previous) {
            previous.reasoningStreaming = false
            refreshToolGroup(previous)
          }
          streamReasoning = createReasoning()
          // 记住是哪个分组在「思考」：结束时要就地把它改回去，
          // 而不是只刷新当时刚好活跃的那个分组（它可能已经被旁白/下一轮换掉了）。
          reasoningGroup = streamReasoning.group
          streamReasoning.group.reasoningStreaming = true
          refreshToolGroup(streamReasoning.group)
        }
        return streamReasoning
      }

      /** 一条消息的统一渲染：实时事件与会话回放共用。 */
      const applyMessage = (message: ChatMessage, messageIndex?: number): void => {
        const register = (element: HTMLElement, blockIndex: number): void => {
          if (messageIndex === undefined) return
          const blocks = replayedMessages.get(messageIndex) ?? new Map<number, HTMLElement>()
          blocks.set(blockIndex, element)
          replayedMessages.set(messageIndex, blocks)
        }
        // 宿主注入的消息（回合预算、技能目录、后台命令回执…）只给模型看，一律不画。
        // 绝不能落到 appendUser：它第一句就是 endTurn()，会把正在进行的这一轮当场截断，
        // 过程分组、调用次数、脚注都被切开——看起来就像任务中途自己结束又重新开始。
        // 压缩摘要例外：它在对话流里留下一行「已压缩上下文」，展开能看 checkpoint 正文。
        if (hostInjectedKind(message) === 'compaction') {
          const summary = typeof message.content === 'string'
            ? message.content.replace(/^\[对话摘要\][^\n]*\n?/u, '').trim()
            : textOf(message.content)
          const row = createCompactionRow()
          row.settled = true
          row.details.classList.remove('is-running')
          row.state.innerHTML = CHECK_ICON
          if (summary) {
            const body = toolSection('对话摘要', summary, false)
            row.body.append(body)
          }
          return
        }
        if (hostInjectedKind(message) !== undefined) return
        if (message.role === 'user') {
          register(appendUser(
            typeof message.content === 'string' ? message.content : textOf(message.content),
            message.images ?? [],
            message.timestamp,
          ), 0)
          return
        }
        if (message.role === 'assistant') {
          bumpCalls()
          if (typeof message.content === 'string') {
            if (streamTextBody) {
              flushMarkdown(streamTextBody, message.content)
              streamTextBody = null
            } else if (message.content.trim()) {
              register(appendAssistant(message.content, message.timestamp), 0)
            }
            resetStream()
            return
          }
          const blocks = blocksOf(message.content)
          for (let index = 0; index < blocks.length; index += 1) {
            const block = blocks[index]
            if (block === undefined) continue
            if (block.type === 'reasoning' && typeof block.text === 'string' && block.text) {
              if (streamReasoning) {
                flushMarkdown(streamReasoning.body, block.text)
                streamReasoning.preview.textContent = compact(block.text)
                streamReasoning = null
              } else {
                appendReasoning(block.text)
              }
              continue
            }
            if (block.type === 'text' && typeof block.text === 'string' && block.text) {
              // 后面还会调工具的说明是「过程旁白」，进过程区；最后一段才是结论。
              const hasToolAfter = blocks.slice(index + 1).some((item) => item.type === 'toolCall')
              const streamed = streamTextBody
              if (streamed) {
                flushMarkdown(streamed, block.text)
                streamTextBody = null
                if (hasToolAfter) demoteToNarration(streamed)
              } else if (hasToolAfter) {
                register(appendNarration(block.text), index)
              } else {
                register(appendAssistant(block.text, message.timestamp), index)
              }
              continue
            }
            if (block.type === 'toolCall') {
              appendToolCall(block.name ?? '未知工具', block.arguments, block.id)
            }
          }
          resetStream()
          scrollToBottom()
          return
        }
        if (message.role === 'tool') {
          appendToolResult(
            message.name ?? '',
            typeof message.content === 'string' ? message.content : textOf(message.content),
            message.isError === true,
            message.toolCallId,
            message.data,
          )
        }
      }

      // ── 模型选择：先选厂商，再选该厂商下的模型 ──
      let models: UiModelInfo[] = []
      /** 各模型上次选择的思考档位：provider/model → effort，切换模型时原样恢复。 */
      let reasoningMemory: Record<string, string> = {}
      /** 各厂商上次选中的模型；切到别的厂商再切回来时回到原来的模型。 */
      const lastModelOfProvider = new Map<string, string>()
      const valueOf = (provider: string, id: string): string => JSON.stringify([provider, id])
      const optionValue = (model: UiModelInfo): string => valueOf(model.provider, model.id)
      const reasoningKey = (provider: string, id: string): string => `${provider}/${id}`
      const selectedModel = (): UiModelInfo | undefined => (
        models.find((model) => optionValue(model) === modelSelect.value)
      )

      /** 厂商顺序按模型清单里第一次出现的顺序，和配置里的路由顺序一致。 */
      const providers = (): string[] => {
        const list: string[] = []
        for (const model of models) {
          if (!list.includes(model.provider)) list.push(model.provider)
        }
        return list
      }
      const modelsOf = (provider: string): UiModelInfo[] => (
        models.filter((model) => model.provider === provider)
      )
      /** 厂商显示名来自模型信息；插件没声明时退回 provider id。 */
      const providerLabel = (provider: string): string => (
        models.find((model) => model.provider === provider)?.providerName?.trim() || provider
      )
      const currentProvider = (): string => providerSelect.value || providers()[0] || ''

      /** 同一个模型面板中的厂商列表；preferred 不在清单里时退回第一个厂商。 */
      const renderProviderOptions = (preferred?: string): void => {
        const list = providers()
        const wanted = preferred && list.includes(preferred) ? preferred : list[0] ?? ''
        providerSelect.value = wanted
        providerSelect.hidden = list.length <= 1
        providerList.replaceChildren()
        if (!providerSelect.hidden) {
          const heading = element('div', 'chat-model-heading')
          heading.textContent = '厂商'
          providerList.append(heading)
        }
        providerList.hidden = providerSelect.hidden
        for (const provider of list) {
          const option = element('button', 'chat-model-option')
          option.type = 'button'
          option.title = providerLabel(provider)
          const text = element('span', 'chat-model-option-text')
          text.textContent = providerLabel(provider)
          const check = element('span', 'chat-model-option-check')
          check.textContent = '✓'
          option.append(text, check)
          option.dataset.active = String(provider === providerSelect.value)
          check.hidden = provider !== providerSelect.value
          option.addEventListener('click', () => {
            // 点击只切厂商；模型确认选择后才关闭面板，勾选仍留在当前厂商。
            providerSelect.value = provider
            renderModelOptions()
            syncReasoning()
            persistSelection()
            sync()
            for (const child of providerList.querySelectorAll<HTMLButtonElement>('.chat-model-option')) {
              const selected = child.title === provider
              child.dataset.active = String(selected)
              const marker = child.querySelector<HTMLElement>('.chat-model-option-check')
              if (marker) marker.hidden = !selected
            }
          })
          providerList.append(option)
        }
      }

      /** 按当前厂商重建模型列表；preferred 属于该厂商时优先选中。 */
      const renderModelOptions = (preferred?: string): void => {
        const provider = currentProvider()
        const list = modelsOf(provider)
        const known = (value: string | undefined): boolean => (
          value !== undefined && list.some((model) => optionValue(model) === value)
        )
        modelList.replaceChildren()
        const heading = element('div', 'chat-model-heading')
        heading.textContent = '模型'
        modelList.append(heading)
        for (const model of list) {
          const option = element('button', 'chat-model-option')
          option.type = 'button'
          option.title = model.id
          option.addEventListener('click', () => {
            modelSelect.value = optionValue(model)
            lastModelOfProvider.set(model.provider, optionValue(model))
            modelPanel.hidden = true
            syncReasoning()
            persistSelection()
            sync()
          })
          const text = element('span', 'chat-model-option-text')
          text.textContent = model.name ?? model.id
          const multiplier = formatModelMultiplier(model.displayMultiplier)
          const hints = [
            multiplier ? `倍率 ${multiplier}` : '',
            model.contextWindow ? `窗口 ${model.contextWindow}` : '',
            model.maxOutputTokens ? `输出上限 ${model.maxOutputTokens}` : '',
          ].filter(Boolean)
          if (hints.length > 0) {
            const note = element('span', 'chat-model-option-note')
            note.textContent = hints.join(' · ')
            text.append(note)
          }
          option.append(text)
          modelList.append(option)
        }
        const remembered = lastModelOfProvider.get(provider)
        const wanted = known(preferred) ? preferred : known(remembered) ? remembered : list[0] ? optionValue(list[0]) : ''
        if (wanted) modelSelect.value = wanted
        const model = selectedModel()
        if (model) lastModelOfProvider.set(model.provider, optionValue(model))
        modelSelect.disabled = runningState || list.length === 0
      }

      const persistSelection = (): void => {
        const model = selectedModel()
        if (!model) return
        void bridge?.setLlmSelection?.({
          provider: model.provider,
          model: model.id,
          ...(reasoningSelect.hidden ? {} : { reasoning: reasoningSelect.value }),
        })
      }

      const syncReasoning = (): void => {
        const model = selectedModel()
        const efforts = model?.reasoningEfforts ?? []
        if (efforts.length === 0) {
          reasoningSelect.hidden = true
          reasoningControl.root.hidden = true
          reasoningMenu.hidden = true
          return
        }
        reasoningSelect.hidden = false
        reasoningControl.root.hidden = false
        reasoningList.replaceChildren()
        for (const effort of ['', ...efforts]) {
          const option = element('button', 'chat-model-option')
          option.type = 'button'
          const text = element('span', 'chat-model-option-text')
          text.textContent = effort ? `思考: ${effort}` : '思考: 默认'
          option.append(text)
          option.addEventListener('click', () => {
            reasoningSelect.value = effort
            if (model) {
              reasoningMemory[reasoningKey(model.provider, model.id)] = effort
              void bridge?.setReasoningEffort?.(model.provider, model.id, effort)
            }
            reasoningMenu.hidden = true
            persistSelection()
            sync()
          })
          reasoningList.append(option)
        }
        // 优先用该模型自己记住的档位（空串代表用户显式选了「默认」），其次模型默认。
        const key = model ? reasoningKey(model.provider, model.id) : ''
        const remembered = key !== '' && Object.prototype.hasOwnProperty.call(reasoningMemory, key)
          ? reasoningMemory[key]
          : undefined
        const preferred = remembered !== undefined ? remembered : model?.defaultReasoning
        reasoningSelect.value = preferred && efforts.includes(preferred) ? preferred : ''
      }

      const loadModels = async (): Promise<void> => {
        if (!bridge?.listModels) return
        const previous = modelSelect.value
        const previousProvider = providerSelect.value
        let saved: UiLlmSelection | null = null
        try {
          saved = (await bridge.getLlmSelection?.()) ?? null
        } catch {
          saved = null
        }
        try {
          models = await bridge.listModels()
        } catch {
          models = []
        }
        try {
          reasoningMemory = (await bridge.reasoningEfforts?.()) ?? reasoningMemory
        } catch {
          // 宿主不支持记忆时沿用内存值。
        }
        const known = new Set(models.map((model) => optionValue(model)))
        // 优先沿用本次运行的选择，其次宿主上次保存的选择。
        const preferred = [previous, saved ? valueOf(saved.provider, saved.model) : '']
          .find((value) => value !== '' && known.has(value)) ?? ''
        const preferredProvider = previousProvider !== '' && providers().includes(previousProvider)
          ? previousProvider
          : (preferred !== '' ? (JSON.parse(preferred) as [string, string])[0] : '')
        renderProviderOptions(preferredProvider)
        renderModelOptions(preferred !== '' ? preferred : undefined)
        syncReasoning()
        // 旧版本只保存了单一 reasoning：首次迁移到按模型记忆里。
        if (previous === '' && saved?.reasoning && !reasoningSelect.hidden) {
          const model = selectedModel()
          const key = model ? reasoningKey(model.provider, model.id) : ''
          const exists = selectedModel()?.reasoningEfforts?.includes(saved.reasoning) === true
          if (model && exists && !Object.prototype.hasOwnProperty.call(reasoningMemory, key)) {
            reasoningMemory[key] = saved.reasoning
            reasoningSelect.value = saved.reasoning
            void bridge?.setReasoningEffort?.(model.provider, model.id, saved.reasoning)
          }
        }
        sync()
        // 首次启动或原选择已不可用时，把界面实际选中的模型写回全局，保证桌面 / 手机 / 定时任务一致。
        const savedValid = saved !== null && known.has(valueOf(saved.provider, saved.model))
        if (previous === '' && (saved === null || !savedValid)) persistSelection()
      }

      /** 其他端（手机/平板）修改了全局模型选择：直接同步界面，不再回写。 */
      const applyHostSelection = (selection: UiLlmSelection | null | undefined): void => {
        if (!selection) return
        const wanted = valueOf(selection.provider, selection.model)
        if (!models.some((model) => optionValue(model) === wanted)) {
          void loadModels()
          return
        }
        const current = selectedModel()
        const currentReasoning = reasoningSelect.hidden ? '' : reasoningSelect.value
        if (current && optionValue(current) === wanted && currentReasoning === (selection.reasoning ?? '')) return
        renderProviderOptions(selection.provider)
        renderModelOptions(wanted)
        const model = selectedModel()
        if (model) reasoningMemory[reasoningKey(model.provider, model.id)] = selection.reasoning ?? ''
        syncReasoning()
        sync()
      }

      const closeSelectMenus = (): void => {
        modelPanel.hidden = true
        modeMenu.hidden = true
        reasoningMenu.hidden = true
      }
      modelTrigger.addEventListener('click', () => {
        const open = modelPanel.hidden
        closeSelectMenus()
        modelPanel.hidden = !open
      })
      modeTrigger.addEventListener('click', () => {
        const open = modeMenu.hidden
        closeSelectMenus()
        modeMenu.hidden = !open
      })
      reasoningTrigger.addEventListener('click', () => {
        const open = reasoningMenu.hidden
        closeSelectMenus()
        reasoningMenu.hidden = !open
      })
      for (const [value, title] of [['agent', 'Agent'], ['creator', 'Creator'], ['cli-manager', 'CLI Manager']] as const) {
        const option = element('button', 'chat-model-option')
        option.type = 'button'
        const text = element('span', 'chat-model-option-text')
        text.textContent = title
        option.append(text)
        option.addEventListener('click', () => {
          const previous = modeSelect.value
          modeSelect.value = value
          notifyMode()
          closeSelectMenus()
          if (value === 'cli-manager') {
            sync()
            // CLI Manager 是独立 builder 会话，由 ui-apps 插件负责创建并切过去。
            context.events.emit('builder/open', {})
            status.textContent = '正在打开 CLI Manager…'
            return
          }
          // 从 CLI Manager 切回普通模式：必须离开 builder 会话，
          // 否则标签是 Agent/Creator，画面和后续发送却仍在 builder 线程里。
          // 即使 builder 会话还在读取中（sessionId 尚为空），也取消这次打开。
          if (previous === 'cli-manager' || sessionId?.startsWith('builder-')) {
            leaveBuilderConversation(true)
          }
          sync()
        })
        modeList.append(option)
      }
      const onDocumentPointerDown = (event: PointerEvent): void => {
        const target = event.target
        if (target instanceof Node && !modelControl.root.contains(target)
          && !modeControl.root.contains(target) && !reasoningControl.root.contains(target)) {
          closeSelectMenus()
        }
      }
      const onDocumentKeyDown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') closeSelectMenus()
      }
      document.addEventListener('pointerdown', onDocumentPointerDown)
      document.addEventListener('keydown', onDocumentKeyDown)
      input.addEventListener('focus', closeSelectMenus)
      const offModels = context.events.on('llm/models-changed', () => {
        void loadModels()
      })
      const offSelection = bridge?.onLlmSelectionChanged?.((selection) => {
        applyHostSelection(selection)
      })

      // ── 会话 ──
      const openSession = async (
        id: string,
        target?: { messageIndex: number; textBlockIndex: number },
        quiet = false,
      ): Promise<void> => {
        if (!bridge?.readSession) return
        const revision = ++openRevision
        if (!quiet) status.textContent = '读取会话…'
        clearAttachments()
        try {
          const detail = await bridge.readSession(id)
          if (revision !== openRevision) return
          // 换会话只解绑画面，原来在跑的任务留在后台继续。
          detachView()
          clearConversation()
          // 先记下会话 id：回放用户消息时要用它按 ref 取回图片字节。
          sessionId = id
          // 模式标签跟着会话类型走：builder 会话就是 CLI Manager，
          // 普通会话不应该继续显示 CLI Manager（重启恢复时也走这里）。
          if (id.startsWith('builder-')) {
            if (modeSelect.value !== 'cli-manager') {
              modeSelect.value = 'cli-manager'
              notifyMode()
              sync()
            }
          } else if (modeSelect.value === 'cli-manager') {
            modeSelect.value = 'agent'
            notifyMode()
            sync()
          }
          for (const [messageIndex, message] of detail.messages.entries()) applyMessage(message, messageIndex)
          // 历史里的最后一轮同样按“已完成”收起过程。
          endTurn()
          // 会话恢复不能只回放历史：把该会话仍在跑的 run 重新绑回画面。
          // 本地发起的 run 优先用已有记录，避免快照覆盖刚收到的增量。
          if (bridge?.activeRuns) {
            const active = (await bridge.activeRuns()).find((run) => run.sessionId === id)
            const record = active
              ? ensureChatRun(active.runId, id, {
                  ...(active.streamingText ? { streamingText: active.streamingText } : {}),
                  ...(active.streamingReasoning ? { streamingReasoning: active.streamingReasoning } : {}),
                  observed: true,
                })
              : runForSession(id)
            if (record && revision === openRevision) {
              if (record.sessionId === null) record.sessionId = id
              attachRun(record.runId, true)
            }
          }
          // 这一屏没有在跑的 run 时必须重算一次按钮状态：detachView 只解绑，
          // 不让输入框停在「当前会话运行中」的禁用状态。
          sync()
          // 后台跑失败后切回来：把最后一条失败原因补在对话尾部，避免只看到列表灰点。
          if (detail.lastError && !runningState) {
            appendError(`上次运行失败：${detail.lastError.message}`)
          }
          void refreshTodo()
          void refreshShells()
          let targetFound = true
          if (target) {
            const targetElement = replayedMessages.get(target.messageIndex)?.get(target.textBlockIndex)
            if (targetElement) {
              const row = targetElement.closest<HTMLElement>('.chat-msg') ?? targetElement
              let parent = row.parentElement
              while (parent && parent !== log) {
                if (parent instanceof HTMLDetailsElement) parent.open = true
                parent = parent.parentElement
              }
              row.dataset.messageIndex = String(target.messageIndex)
              row.dataset.textBlockIndex = String(target.textBlockIndex)
              row.classList.add('chat-search-target')
              row.scrollIntoView({ block: 'center' })
              following = false
              searchHighlightTimer = setTimeout(() => row.classList.remove('chat-search-target'), 2400)
            } else {
              targetFound = false
            }
          }
          if (!target) {
            following = true
            scrollToBottom(true)
          }
          updateJump()
          context.events.emit('session/opened', { id })
          // 记住这次打开的会话：重启（含热重启）后回到这里，而不是停在空白新会话。
          void bridge?.setLastSessionId?.(id)
          if (!targetFound) status.textContent = '会话已打开，但这条记录已更新，无法定位原文'
          else if (!quiet && !runningState) {
            if (detail.cwd && detail.isCurrentWorkspace === false) {
              status.textContent = `正在查看其他工作区会话；续聊仍在 ${detail.cwd} 中执行，当前工作区未切换`
            } else status.textContent = `已打开会话 ${id.slice(0, 8)}，继续输入即可接着聊`
          }
        } catch (error) {
          if (revision !== openRevision) return
          status.textContent = `读取会话失败: ${error instanceof Error ? error.message : String(error)}`
        }
      }

      /** 离开 builder 会话：清空当前画面，回到普通新对话。 */
      const leaveBuilderConversation = (force = false): void => {
        if (!force && !sessionId?.startsWith('builder-')) return
        openRevision += 1
        detachView()
        sessionId = null
        stoppedRunId = null
        resetTodo()
        clearAttachments()
        clearConversation()
        void bridge?.setLastSessionId?.(null)
        context.events.emit('session/opened', {})
        sync()
        status.textContent = '已退出 CLI Manager，开始新对话'
      }

      /** 重启后回到上次打开的会话（与手机端一致）；只会尝试一次，失败就安静跳过。 */
      async function restoreLastSession(): Promise<void> {
        if (lastSessionRestored) return
        lastSessionRestored = true
        let last: string | null | undefined
        try {
          last = await bridge?.getLastSessionId?.()
        } catch {
          return
        }
        if (typeof last !== 'string' || !last.trim() || sessionId !== null || runningState) return
        // CLI Manager 总览会话已废弃：不再把它当作启动默认会话。
        if (last === 'builder-main') {
          void bridge?.setLastSessionId?.(null)
          context.events.emit('session/opened', {})
          return
        }
        let list: UiSessionSummary[] = []
        try {
          list = (await bridge?.listSessions?.()) ?? []
        } catch {
          return
        }
        if (!list.some((item) => item.id === last)) {
          // 会话已删除或属于别的工作区：清掉记录，别每次启动都白试一次。
          void bridge?.setLastSessionId?.(null)
          context.events.emit('session/opened', {})
          return
        }
        await openSession(last, undefined, true)
      }

      const offOpen = context.events.on('session/open', (payload) => {
        const data = payload as { id?: string; messageIndex?: number; textBlockIndex?: number } | undefined
        if (typeof data?.id !== 'string') return
        // 模式标签由 openSession 按会话 id 同步，这里只管打开。
        const target = typeof data.messageIndex === 'number' && typeof data.textBlockIndex === 'number'
          ? { messageIndex: data.messageIndex, textBlockIndex: data.textBlockIndex }
          : undefined
        void openSession(data.id, target)
      })

      // 会话被删除：如果正开着它就回到空白状态，别继续显示已不存在的内容。
      const offRemoved = context.events.on<{ id?: string }>('session/removed', (payload) => {
        const id = payload?.id
        if (typeof id !== 'string' || id !== sessionId) return
        finish()
        sessionId = null
        resetTodo()
        clearAttachments()
        clearConversation()
        void bridge?.setLastSessionId?.(null)
        context.events.emit('session/opened', {})
        status.textContent = '会话已删除'
      })

      // 系统通知点击：直接打开通知对应的会话，不再让用户自己去列表里找。
      const offOpenSession = bridge?.onOpenSession?.((id) => {
        if (typeof id !== 'string' || !id) return
        void openSession(id, undefined, true)
      })

      // 浮层插件（吉祥物）晚于聊天渲染：收到 probe 时把当前绑定回报一次。
      const offRunProbe = context.events.on('chat/run/probe', () => emitRunBinding())

      // 迟到的提问回答由宿主播成新回合：完成后重读当前会话。
      const offSessionUpdated = bridge?.onSessionUpdated?.((payload) => {
        const id = (payload as { id?: unknown } | undefined)?.id
        if (typeof id !== 'string' || id !== sessionId) return
        if (runningState && !observedRun) return
        if (observedRun && observedFinished) {
          // 共享运行已经结束：补读最后一轮，避免 RPC 顺序导致停止按钮或正文不同步。
          finish()
        } else if (runningState) return
        void openSession(id)
      })

      const offWorkspace = context.events.on('workspace/changed', (payload) => {
        const changed = payload as { path?: string; root?: string } | undefined
        const nextRoot = changed?.path ?? changed?.root
        if (typeof nextRoot === 'string' && nextRoot) workspaceRoot = nextRoot
        openRevision += 1
        if (runId) void bridge?.cancelAgent?.(runId)
        finish()
        sessionId = null
        resetTodo()
        clearAttachments()
        clearConversation()
        void bridge?.setLastSessionId?.(null)
        context.events.emit('session/opened', {})
        status.textContent = nextRoot ? `已切换目标文件夹：${nextRoot}` : '已切换目标文件夹'
      })

      // 文件树右键「添加到对话」：把文件挂到下一个待发送消息上。
      const offAttach = context.events.on<{ path?: string; name?: string; isDirectory?: boolean }>(
        'chat/attach',
        (payload) => {
          if (!payload?.path) return
          void addAttachmentFromPath(payload.path, payload.name, payload.isDirectory === true)
          input.focus()
        },
      )

      newSession.addEventListener('click', () => {
        // 当前会话在跑也可以开新对话：那条 run 转后台，不中断。
        detachView()
        // 新建会话意味着离开 CLI Manager 的 builder 线程，模式同步回 Agent。
        if (modeSelect.value === 'cli-manager') {
          modeSelect.value = 'agent'
          notifyMode()
        }
        sessionId = null
        resetTodo()
        clearAttachments()
        clearConversation()
        void bridge?.setLastSessionId?.(null)
        context.events.emit('session/opened', {})
        sync()
        status.textContent = '新会话'
      })

      // ── 任务摘要：输入框上方显示当前会话的进度，展开后是完整待办清单 ──
      interface TodoSnapshot {
        todos: Array<{ content: string; status: 'pending' | 'in_progress' | 'completed' }>
        counts: { pending: number; inProgress: number; completed: number }
      }
      let todoBusy = false
      let todoSignature = ''

      function resetTodo(): void {
        todoLine.hidden = true
        todoLine.open = false
        todoTitle.textContent = ''
        todoList.replaceChildren()
        todoSignature = ''
        resetShells()
      }

      const renderTodoList = (todos: TodoSnapshot['todos']): void => {
        const signature = JSON.stringify(todos)
        if (signature === todoSignature) return
        todoSignature = signature
        todoList.replaceChildren()
        for (const todo of todos) {
          const item = element('div', 'chat-todo-item')
          item.dataset.status = todo.status
          const mark = element('span', 'chat-todo-mark')
          mark.textContent = todo.status === 'completed' ? '✓' : ''
          const text = element('span', 'chat-todo-text')
          text.textContent = todo.content
          item.append(mark, text)
          todoList.append(item)
        }
      }

      const renderTodo = (snapshot: TodoSnapshot | null, id: string): void => {
        if (sessionId !== id) return
        const todos = snapshot?.todos ?? []
        if (todos.length === 0) {
          resetTodo()
          return
        }
        const done = snapshot?.counts.completed ?? 0
        const active = todos.find((todo) => todo.status === 'in_progress')
          ?? todos.find((todo) => todo.status === 'pending')
        todoTitle.textContent = `任务 ${done}/${todos.length} 完成`
          + (active ? ` · ${active.status === 'in_progress' ? '进行中' : '下一步'}：${active.content}` : '')
        renderTodoList(todos)
        todoLine.hidden = false
      }

      const refreshTodo = async (): Promise<void> => {
        const id = sessionId
        if (id === null || todoBusy || !bridge) return
        todoBusy = true
        try {
          const snapshot = await bridge.invokePlugin('tool-todo', 'snapshot', { sessionId: id })
          renderTodo(snapshot as TodoSnapshot, id)
        } catch {
          // 没装 todo 插件时静默隐藏，不打扰对话。
          renderTodo(null, id)
        } finally {
          todoBusy = false
        }
      }
      const todoTimer = setInterval(() => {
        // 窗口最小化/隐藏时不做无意义轮询
        if (document.hidden) return
        void refreshTodo()
      }, 1200)

      // ── 当前会话里模型留在后台跑的终端：列表与终止都按 sessionId 限制 ──
      interface ShellProcess {
        id: string
        sessionId?: string
        command: string
        cwd: string
        origin?: 'agent' | 'user'
        status: 'running' | 'done' | 'failed'
        background?: boolean
      }
      let shellBusy = false
      let shellSignature = ''
      let shellRefreshTimer: ReturnType<typeof setTimeout> | undefined
      const killingShells = new Set<string>()

      const renderShells = (processes: readonly ShellProcess[]): void => {
        const signature = JSON.stringify(processes.map((process) => [process.id, process.command]))
        // 轮询只取状态；进程没有增删时不能反复改 DOM 或 details.open，
        // 否则一个常驻终端也会每秒触发布局跳动。
        if (signature === shellSignature) return
        const previousCount = shellList.childElementCount
        const wasVisible = !shellLine.hidden
        shellSignature = signature
        shellLine.hidden = processes.length === 0
        if (!wasVisible || previousCount === 0) {
          shellLine.open = processes.length > 0 && processes.length <= 2
        } else if (previousCount <= 2 && processes.length > 2) {
          shellLine.open = false
        }
        shellTitle.textContent = `后台终端 ${processes.length} 个`
        shellList.replaceChildren()
        for (const process of processes) {
          const item = element('div', 'chat-shell-item')
          const dot = element('span', 'chat-shell-dot')
          const command = element('span', 'chat-shell-command')
          command.textContent = process.command
          command.title = `${process.command}\n${process.cwd}`
          const kill = element('button', 'chat-shell-kill')
          kill.type = 'button'
          kill.textContent = '×'
          kill.title = `终止 ${process.command}`
          kill.addEventListener('click', () => {
            if (!bridge || !sessionId || killingShells.has(process.id)) return
            killingShells.add(process.id)
            kill.disabled = true
            void bridge.invokePlugin('terminal', 'kill', { id: process.id, sessionId })
              .then((result) => {
                const outcome = result as { ok?: boolean; content?: string }
                if (outcome.ok === false) status.textContent = outcome.content ?? '终止终端失败'
                void refreshShells()
              })
              .catch((error: unknown) => {
                status.textContent = `终止终端失败: ${error instanceof Error ? error.message : String(error)}`
              })
              .finally(() => {
                killingShells.delete(process.id)
                kill.disabled = false
              })
          })
          item.append(dot, command, kill)
          shellList.append(item)
        }
      }

      function resetShells(): void {
        shellLine.hidden = true
        shellLine.open = false
        shellList.replaceChildren()
        shellSignature = ''
      }

      const refreshShells = async (): Promise<void> => {
        const id = sessionId
        if (id === null || shellBusy || !bridge) return
        shellBusy = true
        try {
          const sessions = await bridge.invokePlugin('terminal', 'list') as ShellProcess[]
          if (sessionId !== id) return
          // 只展示模型交回控制权后仍在后台跑的终端；普通前台命令由工具卡片呈现。
          renderShells(sessions.filter((process) => (
            process.sessionId === id
            && process.status === 'running'
            && process.origin === 'agent'
            && process.background === true
          )))
        } catch {
          if (sessionId === id) resetShells()
        } finally {
          shellBusy = false
        }
      }
      // 内核推送状态变化后才刷新；同一拍的 start/end 合并成一次，避免反复重绘。
      const scheduleShellRefresh = (): void => {
        if (shellRefreshTimer !== undefined) return
        shellRefreshTimer = setTimeout(() => {
          shellRefreshTimer = undefined
          void refreshShells()
        }, 80)
      }
      const offTerminal = bridge?.onTerminalChanged?.((payload) => {
        if (payload.session.sessionId !== sessionId) return
        scheduleShellRefresh()
      })
      // 内核重建会清空终端记录，收不到结束事件，这里主动对齐一次。
      const offKernel = bridge?.onKernelChange?.(() => {
        scheduleShellRefresh()
      })

      const sync = (): void => {
        // 别的会话在跑不影响这一屏的输入；只在状态里提示还有几条在后台。
        const others = [...chatRuns.values()].filter((run) => run.runId !== runId).length
        send.disabled = runningState || !bridge?.runAgent
        stop.disabled = !runningState
        input.disabled = runningState || !bridge?.runAgent
        modelSelect.disabled = runningState || models.length === 0
        modelTrigger.disabled = modelSelect.disabled
        modeTrigger.disabled = runningState
        reasoningTrigger.disabled = runningState || reasoningSelect.hidden
        if (runningState) closeSelectMenus()
        const model = selectedModel()
        const multiplier = formatModelMultiplier(model?.displayMultiplier)
        modelControl.label.textContent = `${model?.name ?? model?.id ?? '模型'}${multiplier ? ` ${multiplier}` : ''}`
        modelTrigger.title = model
          ? `${providerLabel(model.provider)} / ${model.id}${multiplier ? ` · 倍率 ${multiplier}` : ''}`
          : '选择厂商与模型'
        modeControl.label.textContent = modeSelect.value === 'creator'
          ? 'Creator'
          : modeSelect.value === 'cli-manager' ? 'CLI Manager' : 'Agent'
        modeControl.label.title = '运行模式'
        reasoningControl.label.textContent = reasoningSelect.value
          ? `思考: ${reasoningSelect.value}`
          : '思考: 默认'
        const othersNote = others > 0 ? ` · 另有 ${others} 个会话在运行` : ''
        status.textContent = bridge?.runAgent
          ? (runningState ? `本会话运行中${othersNote}` : `就绪${othersNote}`)
          : '浏览器预览模式：未连接内核'
      }

      /** 把画面从当前 run 上解绑：运行继续，后台事件只更新记录。 */
      const detachView = (): void => {
        runId = null
        runningState = false
        observedRun = false
        observedFinished = false
        running.hidden = true
        resetStream()
        pendingUsage = undefined
        pendingReason = undefined
        emitRunBinding('detached')
      }

      const finish = (): void => {
        if (runId !== null) chatRuns.delete(runId)
        runId = null
        runningState = false
        observedRun = false
        observedFinished = false
        running.hidden = true
        endTurn()
        resetStream()
        sync()
        pendingUsage = undefined
        pendingReason = undefined
        emitRunBinding('finished')
      }

      /**
       * 统一的收尾入口：结果与事件谁先到都可以，缺的字段互相补齐。
       * usage 必须在 endTurn 之前挂到本轮，统计标签才能拿到 token 与上下文占用。
       */
      const completeRun = (reason?: string, usage?: TurnUsage): void => {
        if (!runningState) return
        const finalUsage = usage ?? pendingUsage
        const finalReason = reason ?? pendingReason
        if (currentTurn) {
          if (finalUsage) currentTurn.usage = finalUsage
          if (finalReason === 'max-iterations') {
            appendNotice('已达到最大循环轮数，任务可能还没有完成。可以继续发送指令接着做。')
          } else if (finalReason === 'aborted') {
            appendNotice('已停止。')
          }
        }
        finish()
      }

      // ── 流式与事件 ──
      /** 广播当前画面绑定的运行：吉祥物等插件据此只跟当前会话，不跟后台任务。 */
      const emitRunBinding = (reason: 'attached' | 'detached' | 'finished' = runningState ? 'attached' : 'detached'): void => {
        context.events.emit('chat/run/bound', {
          runId: runningState ? runId : null,
          active: runningState,
          sessionId: runningState ? sessionId : null,
          reason,
        })
      }

      /** 任一端发起都走同一套运行绑定；观察者由 turn/end 收尾，而非等本机 RPC。 */
      const attachRun = (id: string, observed: boolean): void => {
        if (runningState && runId === id) return
        // 切到另一条 run 时只解绑旧画面，绝不动它的运行。
        if (runId !== null && runId !== id) detachView()
        const record = chatRuns.get(id)
        runId = id
        runningState = true
        observedRun = observed
        observedFinished = record?.finished === true
        running.hidden = false
        following = true
        if (record) {
          // 切回仍在跑的会话时用本地缓冲恢复流式正文，比重新读会话更及时。
          streamTextRaw = record.streamingText
          streamReasoningRaw = record.streamingReasoning
          if (streamTextRaw) flushMarkdown(ensureStreamText(), streamTextRaw)
          if (streamReasoningRaw) {
            const target = ensureStreamReasoning()
            flushMarkdown(target.body, streamReasoningRaw)
            target.preview.textContent = compact(streamReasoningRaw)
          }
        }
        sync()
        emitRunBinding('attached')
      }

      /**
       * 其它来源（手机、桌面宿主/管家、定时任务、界面重载前）发起的运行：只登记，不抢当前画面。
       * 只有它恰好属于正开着的会话时，才绑回来继续显示流，用户也能点停止拿回控制。
       */
      const offRemoteState = bridge?.onAgentState?.((payload) => {
        if (payload.origin !== 'remote') {
          // 桌面本机界面发起的运行已经由本界面登记；AgentBridge 会用自己的内部 runId 再广播一份镜像。
          // 只要还存在本机发起的运行记录（含后台运行、新会话启动窗口），就忽略桌面状态，避免重复登记。
          for (const run of chatRuns.values()) {
            if (!run.observed) return
          }
          // 外部运行（管家/定时任务等）必定属于某个已有会话；没有 sessionId 的桌面状态是新会话本地运行的镜像。
          if (!payload.sessionId) return
        }
        if (!payload.active) {
          if (payload.runId === runId) {
            if (observedRun) finish()
          } else {
            chatRuns.delete(payload.runId)
            sync()
          }
          return
        }
        const record = ensureChatRun(payload.runId, payload.sessionId ?? null, { observed: true })
        if (payload.sessionId && record.sessionId === null) record.sessionId = payload.sessionId
        if (payload.sessionId && sessionId !== null && payload.sessionId === sessionId && !runningState) {
          attachRun(payload.runId, true)
        } else {
          sync()
        }
      })

      const offDelta = bridge?.onAgentDelta?.((payload: UiAgentDeltaEnvelope) => {
        const record = chatRuns.get(payload.runId)
        if (!record) return
        if (payload.delta.kind === 'text') {
          record.streamingText += payload.delta.text
          if (payload.runId !== runId) return
          const body = ensureStreamText()
          streamTextRaw += payload.delta.text
          streamMarkdown(body, streamTextRaw)
        } else {
          record.streamingReasoning += payload.delta.text
          if (payload.runId !== runId) return
          const target = ensureStreamReasoning()
          streamReasoningRaw += payload.delta.text
          streamMarkdown(target.body, streamReasoningRaw)
          target.preview.textContent = compact(streamReasoningRaw)
        }
        scrollToBottom()
      })

      // 工具内部子流程的实时事件：转给界面上的扩展插件（例如 ui-subagent）。
      const offStream = bridge?.onAgentStream?.((payload: UiAgentStreamEnvelope) => {
        if (payload.runId !== runId) return
        context.events.emit('chat/agent/stream', payload)
      })

      const offEvents = bridge?.onAgentEvent?.((payload: UiAgentEventEnvelope) => {
        const record = chatRuns.get(payload.runId)
        if (!record) return
        // 新会话的第一条消息就要能取回图片：信封里的 sessionId 比 runAgent 返回值先到。
        if (record.sessionId === null && typeof payload.sessionId === 'string' && payload.sessionId !== '') {
          record.sessionId = payload.sessionId
          if (sessionId === null && payload.runId === runId) {
            sessionId = payload.sessionId
            // 新会话一建立就登记为「当前画面」：宿主的未读判断和会话级弹窗都依赖它。
            void bridge?.setLastSessionId?.(payload.sessionId)
            context.events.emit('session/opened', { id: payload.sessionId })
          }
        }
        const event = payload.event
        // 助手消息落盘后流式缓冲就该清零（与远程运行快照同一口径），
        // 否则切回该会话时会把已经写进历史的步骤再画一遍。
        if (event.type === 'message') {
          const role = (event.data as { message?: { role?: unknown } } | undefined)?.message?.role
          if (role === 'assistant') {
            record.streamingText = ''
            record.streamingReasoning = ''
          }
        }
        if (payload.runId !== runId) {
          // 后台运行：只记录收尾，不动当前画面。
          if (event.type === 'turn/end') {
            record.finished = true
            chatRuns.delete(payload.runId)
            sync()
          }
          return
        }
        if (observedRun && observedFinished) return
        if (observedRun && event.type === 'turn/end') observedFinished = true

        if (event.type === 'turn/start') {
          // 轮次由用户消息建立；这里记录本轮使用的模型与窗口，供统计标签使用。
          const data = event.data as {
            model?: string
            provider?: string
            contextWindow?: number
          } | undefined
          if (currentTurn && typeof data?.model === 'string' && typeof data.provider === 'string') {
            currentTurn.model = {
              id: data.model,
              provider: data.provider,
              ...(typeof data.contextWindow === 'number' ? { contextWindow: data.contextWindow } : {}),
            }
          }
          return
        }

        if (event.type === 'message') {
          const message = (event.data as { message?: ChatMessage } | undefined)?.message
          if (message) applyMessage(message)
          return
        }

        if (event.type === 'error') {
          const message = (event.data as { message?: string } | undefined)?.message ?? '未知错误'
          appendError(message)
          return
        }

        if (event.type === 'compaction/start') {
          // 压缩是「过程」而不是工具：同一种可展开行；但先记成待定，
          // 等 compaction/end 确认真的压了才显示（每一步都会发 start）。
          const data = event.data as { estimatedTokens?: number; contextWindow?: number } | undefined
          beginCompaction(data)
          return
        }

        if (event.type === 'compaction/end') {
          const data = event.data as {
            compacted?: boolean
            dropped?: number
            keepCount?: number
            estimatedTokens?: number
            durationMs?: number
            failed?: boolean
          } | undefined
          settleCompactionRow(data)
          return
        }

        if (event.type === 'tool/result') {
          // 工具结果的 details 只有事件里有（会话回放只保留消息），因此在本轮内就地汇总。
          const data = event.data as { callId?: unknown; ok?: boolean; data?: unknown } | undefined
          const callId = typeof data?.callId === 'string' ? data.callId : ''
          const row = callId ? toolRows.get(callId) : undefined
          if (row && data?.data !== undefined) attachToolChanges(row, data.data)
          if (data?.ok !== false && currentTurn) collectChanges(currentTurn, data?.data)
          return
        }

        if (observedRun && observedFinished) {
          // 远程 run 没有本机 Promise 回调；turn/end 已保留 usage，立即收尾。
          finish()
          return
        }
        if (event.type === 'turn/end') {
          // 事件与 IPC 回复的到达顺序不保证：这里只记录，真正收尾交给 runAgent 的结果。
          // 否则会先按「无 usage」结束本轮，统计标签就拿不到 token 与上下文占用。
          const data = event.data as { reason?: string; usage?: TurnUsage } | undefined
          pendingReason = data?.reason ?? pendingReason
          if (data?.usage) {
            pendingUsage = data.usage
            if (currentTurn) currentTurn.usage = data.usage
          }
        }
      })

      // ── 输入 ──
      /** 把外部（语音输入等）识别的文本追加到输入框。 */
      const insertComposerText = (text: string): void => {
        const value = text.trim()
        if (!value) return
        const current = input.value
        const separator = current.length > 0 && !/\s$/u.test(current) ? ' ' : ''
        input.value = `${current}${separator}${value}`
        autoSize()
        input.focus()
        scrollToBottom()
      }

      const emitComposerReady = (): void => {
        context.events.emit('chat/composer/ready', {
          container: composerExtras,
          // 输入框本体：需要贴着输入区摆放的插件（如吉祥物）用它做参照。
          input,
          insertText: insertComposerText,
          getText: () => input.value,
          setText: (text: string) => {
            input.value = text
            autoSize()
          },
          setPlaceholder: (text: string | null) => {
            input.placeholder = text ?? '描述你的任务…'
          },
          focus: () => input.focus(),
          /** 输入区附件：复用拖拽/粘贴的图片与路径引用处理，按钮插件不拼 prompt。 */
          addFiles: (files: Array<File | string>) => {
            for (const item of files) {
              if (typeof item === 'string') {
                void addAttachmentFromPath(item)
              } else if (IMAGE_MEDIA_TYPES.has(item.type)) {
                void addImageFile(item)
              } else {
                const path = bridge?.getPathForFile?.(item)
                if (path) void addAttachmentFromPath(path, item.name)
                else status.textContent = '当前宿主无法读取这个文件，请从本地文件选择器添加'
              }
            }
          },
        })
      }
      // 后挂载的插件可以先发 probe，再拿到同一个输入区句柄。
      const offComposerProbe = context.events.on('chat/composer/probe', emitComposerReady)

      const autoSize = (): void => {
        input.style.height = 'auto'
        input.style.height = `${Math.min(input.scrollHeight, 200)}px`
      }
      input.addEventListener('input', autoSize)

      /** /compact 状态行里的 token 计数：1.2k 这种短格式。 */
      const formatCompactTokens = (value: number): string => {
        if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
        if (value >= 1000) return `${(value / 1000).toFixed(1)}k`
        return String(Math.round(value))
      }

      /**
       * /compact：让 context-compaction 插件压缩当前会话，然后重读会话视图。
       * 压缩结果是一条 compaction 事件，回放时与自动压缩走同一条重建路径。
       */
      const runCompactCommand = async (): Promise<void> => {
        if (!sessionId) {
          status.textContent = '/compact 需要先有一个已开始的会话'
          return
        }
        if (!bridge?.invokePlugin) {
          status.textContent = '当前宿主不支持插件调用，无法压缩'
          return
        }
        const target = sessionId
        status.textContent = '正在压缩上下文…'
        try {
          const result = await bridge.invokePlugin('context-compaction', 'compact', { sessionId: target }) as {
            ok?: boolean
            reason?: string
            dropped?: number
            keepCount?: number
            beforeTokens?: number
            afterTokens?: number
          } | undefined
          if (sessionId !== target) return
          if (result?.ok === false) {
            status.textContent = `压缩未执行：${result.reason ?? '未知原因'}`
            return
          }
          await openSession(target, undefined, true)
          // 手动压缩也留一条和自动压缩同形态的过程行：重读会话后画面已清空，
          // 这条行就是这次 /compact 在对话流里的可见记录。
          showManualCompactionResult(result)
          const before = result?.beforeTokens
          const after = result?.afterTokens
          const detail = typeof before === 'number' && typeof after === 'number'
            ? `（${formatCompactTokens(before)} → ${formatCompactTokens(after)} tokens）`
            : ''
          status.textContent = `已压缩上下文：折叠 ${result?.dropped ?? 0} 条，保留 ${result?.keepCount ?? 0} 条${detail}`
        } catch (error) {
          status.textContent = `/compact 失败: ${error instanceof Error ? error.message : String(error)}`
        }
      }

      form.addEventListener('submit', (event) => {
        event.preventDefault()
        if (runningState || !bridge?.runAgent) return
        const prompt = input.value.trim()
        if (!prompt) return

        // /compact：不发给模型，直接让 context-compaction 插件把当前会话压成 checkpoint。
        if (/^\/compact(\s|$)/u.test(prompt)) {
          input.value = ''
          autoSize()
          void runCompactCommand()
          return
        }

        // 附件：图片随请求发 image parts；文件与文件夹以路径清单交给模型浏览。
        const filePaths = attachments
          .filter((item) => item.kind !== 'folder')
          .map((item) => item.path)
          .filter((path): path is string => typeof path === 'string' && path.length > 0)
        const folderPaths = attachments
          .filter((item) => item.kind === 'folder')
          .map((item) => item.path)
          .filter((path): path is string => typeof path === 'string' && path.length > 0)
        const images = attachments
          .filter((item) => item.kind === 'image' && item.data !== undefined && item.mediaType !== undefined)
          .map((item) => ({
            mediaType: item.mediaType as string,
            data: item.data as string,
            ...(item.name ? { name: item.name } : {}),
          }))
        const outgoing = buildAttachmentPrompt(filePaths, folderPaths, prompt)
        const previousAttachments = [...attachments]
        clearAttachments()

        // 每次发送登记一条会话级运行；记录与画面分开，切走只解绑画面。
        const currentRun = crypto.randomUUID()
        const record = ensureChatRun(currentRun, sessionId, { observed: false })
        runId = currentRun
        runningState = true
        observedRun = false
        observedFinished = false
        pendingUsage = undefined
        pendingReason = undefined
        input.value = ''
        autoSize()
        resetStream()
        following = true
        updateJump()
        running.hidden = false
        sync()

        const model = selectedModel()
        const reasoning = reasoningSelect.hidden ? '' : reasoningSelect.value
        const creator = modeSelect.value === 'creator'
        // Creator 模式：开放插件管理与全部工具，并告诉模型可以自我扩展
        const options = {
          ...(model ? { provider: model.provider, model: model.id } : {}),
          ...(reasoning ? { reasoning } : {}),
          ...(sessionId ? { sessionId } : {}),
          ...(images.length > 0 ? { images } : {}),
          ...(creator ? { system: CREATOR_SYSTEM_PROMPT } : {}),
        }
        void bridge.runAgent(currentRun, outgoing, options)
          .then((result) => {
            const data = result as {
              sessionId?: unknown
              usage?: TurnUsage
              stopReason?: unknown
              fileChanges?: unknown
            } | undefined
            const id = data?.sessionId
            if (typeof id === 'string') {
              record.sessionId = id
              // 会话 id 回填只作用于仍绑在画面上的这一轮，后台 run 不抢当前会话。
              if (runId === currentRun) {
                sessionId = id
                context.events.emit('session/opened', { id })
                void bridge?.setLastSessionId?.(id)
                void refreshTodo()
              } else if (sessionId === null && stoppedRunId === currentRun) {
                // 中途点了停止：画面已经解绑（runId 归 null），但这一轮确实写进了该会话。
                // 不回填的话下一条消息会另起新会话，之前的上下文就断了。
                // 只认刚被停掉的那条 run，避免它迟到的结果污染用户新开的会话。
                sessionId = id
                void bridge?.setLastSessionId?.(id)
              }
            }
            // 已经切到别的会话：本轮继续在后台跑，收尾交给事件，不动当前画面。
            if (runId !== currentRun) return
            // 脚本/命令直接写出的文件由宿主的工作区监听补齐（工具上报过的不会重复计数）。
            if (currentTurn) mergeDetectedChanges(currentTurn, { changes: data?.fileChanges })
            completeRun(
              typeof data?.stopReason === 'string' ? data.stopReason : undefined,
              data?.usage,
            )
          })
          .catch((error: unknown) => {
            if (runId !== currentRun) {
              // 后台失败：错误已写进会话日志，打开该会话时能看到原因。
              record.finished = true
              chatRuns.delete(currentRun)
              sync()
              return
            }
            // 请求被拒绝时这一轮没有跑起来（最常见是目标会话正被管家/其它端运行）：
            // 把用户刚输入的文本与附件放回输入框，避免白打一段字。
            if (!input.value.trim()) input.value = prompt
            autoSize()
            if (attachments.length === 0 && previousAttachments.length > 0) {
              attachments = previousAttachments
              renderAttachments()
            }
            appendError(`请求失败: ${error instanceof Error ? error.message : String(error)}`)
            finish()
            // 如果会话确实已有别的运行（例如管家正在操作），把画面绑到那条运行上：
            // 这样用户能实时看到进度并随时点停止拿回控制。
            const failedSession = sessionId
            if (failedSession) {
              void bridge?.activeRuns?.().then((runs) => {
                if (sessionId !== failedSession || runningState) return
                const active = runs.find((item) => item.sessionId === failedSession && item.runId !== currentRun)
                if (!active) return
                const activeRecord = ensureChatRun(active.runId, failedSession, {
                  observed: true,
                  ...(active.streamingText ? { streamingText: active.streamingText } : {}),
                  ...(active.streamingReasoning ? { streamingReasoning: active.streamingReasoning } : {}),
                })
                if (activeRecord.sessionId === null) activeRecord.sessionId = failedSession
                attachRun(active.runId, true)
              }).catch(() => undefined)
            }
          })
      })

      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
        event.preventDefault()
        form.requestSubmit()
      })

      stop.addEventListener('click', () => {
        const currentRun = runId
        if (!currentRun) return
        stoppedRunId = currentRun
        const stopped = chatRuns.get(currentRun)
        // 停止会立刻解绑画面，之后就没有人来回填 sessionId 了；这里先记下已有值。
        if (sessionId === null && stopped?.sessionId) {
          sessionId = stopped.sessionId
          void bridge?.setLastSessionId?.(stopped.sessionId)
          context.events.emit('session/opened', { id: stopped.sessionId })
        }
        void bridge?.cancelAgent?.(currentRun)
        appendNotice('已停止。')
        finish()
      })

      // 链接分三类：外链交给系统默认浏览器（绝不在应用里跳转）；本机文件交给预览区；页内锚点保持默认。
      const onLinkClick = (event: MouseEvent): void => {
        const anchor = (event.target as Element | null)?.closest('a')
        if (!(anchor instanceof HTMLAnchorElement)) return
        const href = anchor.getAttribute('href') ?? ''
        if (href === '' || href.startsWith('#')) return
        event.preventDefault()

        const external = href.startsWith('//') ? `https:${href}` : href
        if (/^https?:\/\//iu.test(external)) {
          void bridge?.openExternal?.(external).catch(() => {
            status.textContent = '无法打开链接'
          })
          return
        }

        const path = localPathOf(href)
        if (path) {
          context.events.emit('file/open', { path, name: basenameOf(path) })
          return
        }
        status.textContent = `无法打开链接: ${compact(href, 60)}`
      }
      column.addEventListener('click', onLinkClick)

      // 文件链接的绝对路径悬停提示依赖当前工作区根路径；异步取一次，回来后补标已渲染的链接。
      const annotateRenderedLinks = (): void => {
        if (!workspaceRoot) return
        for (const md of column.querySelectorAll('.md')) annotateFileLinks(md as HTMLElement)
      }
      const syncWorkspaceRoot = async (): Promise<void> => {
        try {
          const info = await bridge?.workspace?.get?.()
          if (info?.path) workspaceRoot = info.path
        } catch {
          // 取不到就退回原样显示
        }
        annotateRenderedLinks()
      }
      void syncWorkspaceRoot()

      sync()
      void loadModels()
      void restoreLastSession()
      emitComposerReady()

      return () => {
        context.events.emit('chat/composer/closed', {})
        offComposerProbe()
        clearInterval(todoTimer)
        if (shellRefreshTimer !== undefined) clearTimeout(shellRefreshTimer)
        offTerminal?.()
        offKernel?.()
        offEvents?.()
        offDelta?.()
        offStream?.()
        offRemoteState?.()
        offModels()
        offSelection?.()
        offOpen()
        offRemoved()
        offOpenSession?.()
        offRunProbe()
        offSessionUpdated?.()
        offWorkspace()
        offAttach()
        offDragStart()
        offDragEnd()
        input.removeEventListener('paste', onPaste)
        root.removeEventListener('dragenter', onDragEnter)
        root.removeEventListener('dragover', onDragOver)
        root.removeEventListener('dragleave', onDragLeave)
        root.removeEventListener('drop', onDrop)
        log.removeEventListener('scroll', onScroll)
        rail.removeEventListener('wheel', onRailWheel)
        column.removeEventListener('click', onLinkClick)
        document.removeEventListener('pointerdown', onDocumentPointerDown)
        document.removeEventListener('keydown', onDocumentKeyDown)
        input.removeEventListener('focus', closeSelectMenus)
        // 面板卸载不等于用户要停止任务：任务运行在主进程，设置抽屉等界面重渲染
        // 会先卸载再挂载面板，这里不能顺手取消 run。只有停止按钮或切换工作目录才取消。
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin

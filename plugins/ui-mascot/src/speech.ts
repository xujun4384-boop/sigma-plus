/**
 * 吉祥物气泡 —— 把宿主事件流翻译成「agent 现在在做什么」。
 *
 * 文案来源全部是事件里的结构化数据，不做工具名硬编码：
 *  · 工具名称 → 工具插件自己声明的 description（bridge.listTools），取第一句；
 *  · 参数     → 第一个单行字符串参数（通常就是路径 / 命令 / 搜索词）作为细节；
 *  · 工具自己上报的 progress 消息优先展示（MCP、Python 工具会带）；
 *  · 错误、轮次结束直接用事件里的 message / reason。
 *
 * 气泡挂在 dock 里，跟吉祥物一起被拖动；贴近父容器边缘时自动翻转方向，
 * 避免跑到窗口外面。
 */

export const SPEECH_CSS = `
.sm-bubble {
  position: absolute;
  right: 0;
  bottom: calc(100% + 10px);
  z-index: 1;
  width: max-content;
  max-width: 240px;
  padding: 7px 11px;
  border-radius: 12px;
  background: var(--surface, #202124);
  border: 1px solid var(--border, #3A3D42);
  color: var(--text, #E8EAED);
  font-size: 12px;
  line-height: 1.55;
  letter-spacing: .2px;
  text-align: left;
  white-space: normal;
  word-break: break-word;
  box-shadow: 0 8px 24px rgba(0, 0, 0, .35);
  opacity: 0;
  transform: translateY(4px);
  transition: opacity .16s ease, transform .16s ease;
}
/* dock 里 .sm-dock * 打开了 pointer-events，气泡必须显式关掉才不会挡住拖动。 */
.sm-dock .sm-bubble { pointer-events: none; }
.sm-bubble[data-visible="true"] { opacity: 1; transform: none; }
.sm-bubble[data-flip-x="true"] { right: auto; left: 0; }
.sm-bubble[data-flip-y="true"] {
  bottom: auto;
  top: calc(100% + 10px);
  transform: translateY(-4px);
}
.sm-bubble[data-flip-y="true"][data-visible="true"] { transform: none; }
.sm-bubble::after {
  content: '';
  position: absolute;
  right: 14px;
  bottom: -5px;
  width: 9px;
  height: 9px;
  background: inherit;
  border-right: 1px solid var(--border, #3A3D42);
  border-bottom: 1px solid var(--border, #3A3D42);
  transform: rotate(45deg);
}
.sm-bubble[data-flip-x="true"]::after { right: auto; left: 14px; }
.sm-bubble[data-flip-y="true"]::after {
  bottom: auto;
  top: -5px;
  border-right: 0;
  border-bottom: 0;
  border-left: 1px solid var(--border, #3A3D42);
  border-top: 1px solid var(--border, #3A3D42);
}
`

/** 单行化 + 超长截断：气泡只留一句话，避免挡住聊天区。 */
export function trimSpeech(text: string, maxChars = 52): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  if (flat.length <= maxChars) return flat
  return `${flat.slice(0, Math.max(1, maxChars - 1))}…`
}

/** 取描述的第一句：工具 description 是写给模型的长段落，气泡只要开头那半句。 */
export function firstSentence(text: string): string {
  const line = text.split('\n').map((part) => part.trim()).find(Boolean) ?? ''
  if (!line) return ''
  return (line.split(/[。；;]/u)[0] ?? line).trim()
}

/**
 * 取最有信息量的参数：第一个「单行、不太长」的字符串参数。
 *
 * 不按参数名匹配，所以对任何工具（包括 MCP 动态工具）都成立：
 * 路径、命令、搜索词通常都是单行短字符串；文件正文这类多行长文本会被跳过。
 */
export function firstStringArgument(args: Record<string, unknown>, maxChars = 30): string {
  for (const value of Object.values(args)) {
    if (typeof value !== 'string') continue
    const text = value.trim()
    if (!text || text.includes('\n') || text.length > 200) continue
    return trimSpeech(text, maxChars)
  }
  return ''
}

/** 工具调用 → 气泡正文：「读取文件 · src/index.ts」。 */
export function describeToolActivity(
  name: string,
  description: string | undefined,
  args: Record<string, unknown>,
): string {
  const head = description?.trim() || name.trim() || '工具'
  const detail = firstStringArgument(args)
  return detail ? `${head} · ${detail}` : head
}

export interface MascotSpeechOptions {
  /** 气泡挂在谁身上：跟吉祥物一起移动。 */
  host: HTMLElement
  /** 坐标系容器：用来判断是否贴边、要不要翻转方向。 */
  parent: HTMLElement
  /** 气泡最大字符数，默认 52。 */
  maxChars?: number
}

export interface MascotSpeech {
  /** 显示（持续到下一次调用或 hide）。 */
  say(text: string): void
  /** 显示一段时间后自动隐藏（完成 / 报错这类一次性提示）。 */
  flash(text: string, holdMs: number): void
  hide(): void
  /** 吉祥物被拖动或窗口变化后重新判断朝向。 */
  refreshPlacement(): void
  destroy(): void
}

export function createMascotSpeech(options: MascotSpeechOptions): MascotSpeech {
  const { host, parent } = options
  const maxChars = options.maxChars ?? 52

  if (!document.getElementById('sm-speech-style')) {
    const style = document.createElement('style')
    style.id = 'sm-speech-style'
    style.textContent = SPEECH_CSS
    document.head.append(style)
  }

  const bubble = document.createElement('div')
  bubble.className = 'sm-bubble'
  bubble.dataset.visible = 'false'
  bubble.setAttribute('role', 'status')
  bubble.setAttribute('aria-live', 'polite')
  host.append(bubble)

  let hideTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (): void => {
    if (hideTimer !== null) {
      clearTimeout(hideTimer)
      hideTimer = null
    }
  }

  const refreshPlacement = (): void => {
    const hostRect = host.getBoundingClientRect()
    const parentRect = parent.getBoundingClientRect()
    if (hostRect.width === 0 || parentRect.width === 0) return
    // 空间不够就往另一侧展开：靠近左边就向右长，靠近顶部就往下长。
    const bubbleWidth = bubble.offsetWidth || 220
    bubble.dataset.flipX = String(hostRect.left - parentRect.left < bubbleWidth + 16)
    bubble.dataset.flipY = String(hostRect.top - parentRect.top < 88)
  }

  const show = (text: string): void => {
    const line = trimSpeech(text, maxChars)
    if (!line) {
      api.hide()
      return
    }
    // 流式增量会高频调用 say：文案没变就不重排，避免每个 token 都触发一次布局查询。
    if (bubble.dataset.visible === 'true' && bubble.textContent === line) return
    bubble.textContent = line
    refreshPlacement()
    bubble.dataset.visible = 'true'
  }

  const api: MascotSpeech = {
    say(text: string) {
      clearTimer()
      show(text)
    },
    flash(text: string, holdMs: number) {
      clearTimer()
      show(text)
      hideTimer = setTimeout(() => {
        hideTimer = null
        bubble.dataset.visible = 'false'
      }, holdMs)
    },
    hide() {
      clearTimer()
      bubble.dataset.visible = 'false'
    },
    refreshPlacement,
    destroy() {
      clearTimer()
      window.removeEventListener('resize', refreshPlacement)
      document.removeEventListener('pointerup', refreshPlacement)
      bubble.remove()
    },
  }

  window.addEventListener('resize', refreshPlacement)
  // 松手落位后重新判断朝向：拖到顶部/左边时气泡要换边。
  document.addEventListener('pointerup', refreshPlacement)

  return api
}

export default createMascotSpeech

import type { UiPluginDefinition } from '@sigma-plus/ui'

/**
 * 预览区欢迎页：没有打开任何文件时显示 SIGMA PLUS 动画（参照 Sigma 副本的空状态）。
 * - 只在默认布局生效；紧凑布局渲染空内容。
 * - 是否显示由 ui-preview 的 preview/state 事件驱动；插件本身可在插件列表里启停。
 */
const STYLE = `
/* 欢迎页用绝对定位覆盖预览栏，需要预览栏作为定位基准。 */
[data-ui-slot="preview"] { position: relative; }
.pvw {
  position: absolute;
  inset: 0;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: var(--bg);
  container-type: inline-size;
  -webkit-font-smoothing: antialiased;
}
.pvw[hidden] { display: none; }
/* 透视网格缓慢漂移：动画只改 transform，交给合成器，避免每帧重绘背景 */
.pvw-grid {
  position: absolute;
  inset: -50%;
  pointer-events: none;
  background-image:
    linear-gradient(rgba(154, 160, 166, 0.07) 1px, transparent 1px),
    linear-gradient(90deg, rgba(154, 160, 166, 0.07) 1px, transparent 1px);
  background-size: 48px 48px;
  transform-origin: center top;
  will-change: transform;
  animation: pvw-grid-drift 7s linear infinite;
}
@keyframes pvw-grid-drift {
  from { transform: perspective(300px) rotateX(60deg) translate3d(0, -10%, 0); }
  /* 位移正好一个格子，循环回到起点时视觉完全衔接 */
  to { transform: perspective(300px) rotateX(60deg) translate3d(48px, calc(-10% + 48px), 0); }
}
/* 顶部扫描线 */
.pvw-scan {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  pointer-events: none;
  background: linear-gradient(90deg, transparent, rgba(154, 160, 166, 0.25), transparent);
  will-change: transform, opacity;
  animation: pvw-scan 3.2s cubic-bezier(0.45, 0, 0.55, 1) infinite;
}
@keyframes pvw-scan {
  0%, 100% { transform: translate3d(0, 0, 0); opacity: 0; }
  50% { transform: translate3d(0, 200px, 0); opacity: 1; }
}
.pvw-content {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  width: min(620px, 94%);
  min-height: 320px;
}
.pvw-title {
  display: flex;
  align-items: baseline;
  justify-content: center;
  gap: 18px;
  color: var(--text-muted);
  font-family: 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: clamp(24px, 10cqw, 46px);
  font-weight: 300;
  letter-spacing: 10px;
  line-height: 1.1;
  user-select: none;
}
.pvw-word { display: inline-flex; align-items: baseline; }
.pvw-letter {
  display: inline-block;
  will-change: transform, opacity, color;
  transition:
    color 300ms cubic-bezier(0.4, 0, 0.2, 1),
    text-shadow 300ms cubic-bezier(0.4, 0, 0.2, 1);
  animation: pvw-letter-glow 2.6s ease-in-out infinite;
  animation-delay: calc(var(--i) * 0.12s);
}
.pvw-letter.active {
  color: var(--text);
  text-shadow:
    0 0 12px color-mix(in srgb, var(--text) 35%, transparent),
    0 0 32px color-mix(in srgb, var(--text) 12%, transparent);
}
@keyframes pvw-letter-glow {
  0%, 100% { opacity: 0.62; transform: translate3d(0, 0, 0); }
  50% { opacity: 1; transform: translate3d(0, -2px, 0); }
}
.pvw-tagline {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
  max-width: 100%;
}
.pvw-en, .pvw-zh {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: linear-gradient(
    90deg,
    var(--text-muted) 0%,
    var(--text-muted) 42%,
    color-mix(in srgb, var(--text) 85%, transparent) 50%,
    var(--text-muted) 58%,
    var(--text-muted) 100%
  );
  background-size: 250% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
  will-change: background-position;
  animation: pvw-shine 2.6s ease-in-out infinite;
}
.pvw-en {
  width: 100%;
  font-size: clamp(9px, 2.2cqw, 12px);
  letter-spacing: 2.2px;
  font-weight: 400;
  line-height: 1.7;
  text-align: center;
  /* 窄预览栏里允许折行，比截断更像完整的标语 */
  white-space: normal;
}
.pvw-zh { font-size: clamp(12px, 2.8cqw, 14px); letter-spacing: 3px; font-weight: 300; animation-delay: 0.2s; }
@keyframes pvw-shine {
  0% { background-position: 100% 0; }
  50% { background-position: 0 0; }
  100% { background-position: 100% 0; }
}
.pvw-dots { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
.pvw-dots i {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--text-muted);
  will-change: transform, opacity;
  animation: pvw-dot 1.6s ease-in-out infinite;
}
.pvw-dots i:nth-child(2) { animation-delay: 0.22s; }
.pvw-dots i:nth-child(3) { animation-delay: 0.44s; }
@keyframes pvw-dot {
  0%, 100% { opacity: 0.2; transform: scale(0.8); }
  50% { opacity: 0.9; transform: scale(1.25); }
}
@media (prefers-reduced-motion: reduce) {
  .pvw-grid, .pvw-scan, .pvw-letter, .pvw-en, .pvw-zh, .pvw-dots i {
    animation: none;
    transition: none;
  }
}
`

const WORDS = ['SIGMA', 'PLUS']

const plugin: UiPluginDefinition = {
  id: 'ui-preview-welcome',
  name: '预览欢迎页',
  contributions: [{
    id: 'preview-welcome.main',
    slot: 'preview',
    order: 20,
    chrome: 'none',
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      const declaredLayout = context.ui.getActiveLayoutId()

      // 只有默认布局显示欢迎页；紧凑布局直接渲染空内容。
      if (declaredLayout !== null && declaredLayout !== 'layout-default') {
        return () => {
          removeStyle()
          mount.replaceChildren()
        }
      }

      let disposed = false
      const root = document.createElement('div')
      root.className = 'pvw'
      root.setAttribute('aria-label', 'SIGMA PLUS')
      const grid = document.createElement('div')
      grid.className = 'pvw-grid'
      grid.setAttribute('aria-hidden', 'true')
      const scan = document.createElement('div')
      scan.className = 'pvw-scan'
      scan.setAttribute('aria-hidden', 'true')

      const content = document.createElement('div')
      content.className = 'pvw-content'
      const title = document.createElement('div')
      title.className = 'pvw-title'
      const letters: HTMLElement[] = []
      for (const word of WORDS) {
        const wordEl = document.createElement('span')
        wordEl.className = 'pvw-word'
        for (const char of word) {
          const span = document.createElement('span')
          span.className = letters.length === 0 ? 'pvw-letter active' : 'pvw-letter'
          span.style.setProperty('--i', String(letters.length))
          span.textContent = char
          wordEl.append(span)
          letters.push(span)
        }
        title.append(wordEl)
      }

      const tagline = document.createElement('div')
      tagline.className = 'pvw-tagline'
      const en = document.createElement('span')
      en.className = 'pvw-en'
      en.textContent = 'SELF-ITERATING INTELLIGENT GENERAL MULTI-MODAL AGENT'
      const zh = document.createElement('span')
      zh.className = 'pvw-zh'
      zh.textContent = '万物皆可插件'
      tagline.append(en, zh)

      const dots = document.createElement('div')
      dots.className = 'pvw-dots'
      for (let index = 0; index < 3; index += 1) dots.append(document.createElement('i'))

      content.append(title, tagline, dots)
      root.append(grid, scan, content)
      mount.append(root)

      // 当前是否有文件：有就收起欢迎页，全部关掉后再显示。
      const setEmpty = (empty: boolean): void => {
        root.hidden = !empty
      }
      const offState = context.events.on<{ empty?: boolean }>('preview/state', (payload) => {
        setEmpty(payload?.empty !== false)
      })
      setEmpty(true)
      context.events.emit('preview/state/query', {})

      // SIGMA PLUS 的字母依次高亮；节奏与 CSS 过渡对齐，避免跳变。
      let active = 0
      const timer = window.setInterval(() => {
        // 欢迎页被隐藏或窗口不可见时不再动画，避免空闲时持续重绘
        if (disposed || root.hidden || document.hidden) return
        letters[active]?.classList.remove('active')
        active = (active + 1) % letters.length
        letters[active]?.classList.add('active')
      }, 380)

      // 渲染时挂载点还没接入 DOM：下一拍确认真实布局（activeLayoutId 为空时渲染器会回退到第一个布局）。
      queueMicrotask(() => {
        if (disposed) return
        const layoutId = mount.closest<HTMLElement>('.ui-layout')?.dataset.layoutId
        if (layoutId !== undefined && layoutId !== 'layout-default') {
          window.clearInterval(timer)
          root.remove()
        }
      })

      return () => {
        disposed = true
        window.clearInterval(timer)
        offState()
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin

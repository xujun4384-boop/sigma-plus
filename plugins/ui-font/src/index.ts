import type { UiPluginDefinition } from '@sigma-plus/ui'

const MIN_SCALE = 0.8
const MAX_SCALE = 1.6

function readScale(config: Readonly<Record<string, unknown>>): number {
  const value = Number(config.scale)
  if (!Number.isFinite(value)) return 1
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value))
}

const STYLE = `
:root[data-ui-scaled] { zoom: var(--ui-font-zoom, 1); }
`

/**
 * 全局界面缩放：插件配置里的 scale 通过根元素上的 CSS 变量生效。
 * 只缩放界面尺寸，不动会话内容与代码文本本身。
 */
const plugin: UiPluginDefinition = {
  id: 'ui-font',
  name: '字体大小',
  contributions: [{
    id: 'font.scale',
    slot: 'topbar',
    order: 100,
    chrome: 'none',
    render(_mount, context) {
      const removeStyle = context.addStyle(STYLE)
      const root = document.documentElement
      const apply = (): void => {
        const scale = readScale(context.getPluginConfig('ui-font'))
        if (scale === 1) {
          root.removeAttribute('data-ui-scaled')
          root.style.removeProperty('--ui-font-zoom')
          return
        }
        root.style.setProperty('--ui-font-zoom', String(scale))
        root.setAttribute('data-ui-scaled', 'true')
      }
      apply()
      return () => {
        root.removeAttribute('data-ui-scaled')
        root.style.removeProperty('--ui-font-zoom')
        removeStyle()
      }
    },
  }],
}

export default plugin

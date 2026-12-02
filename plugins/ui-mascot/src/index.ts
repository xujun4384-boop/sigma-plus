import type { UiPluginDefinition } from '@sigma-plus/ui'
import { createMascot, MASCOT_CSS, STATE_META, type MASCOT_STATES } from './mascot.ts'
import { bindMascotToBridge, createMascotStateMachine } from './state.ts'
import { createDraggableDock } from './dock.ts'

/** 位置在宿主里的存档键。 */
const LAYOUT_ID = 'ui-mascot'

/** 取状态的中文名；未知状态回落到待机。 */
function labelOf(state: string): string {
  const meta = STATE_META as Record<string, { label: string; desc: string } | undefined>
  return meta[state]?.label ?? meta.idle?.label ?? '待机'
}

/**
 * 桌面吉祥物：随任务状态变换表情的浮动机器人。
 *
 * 状态来源：宿主事件流（turn/start、tool/start、delta.kind、turn/end、error），
 * 由 state.ts 推导成表情；不让 LLM 额外输出状态——事件更及时也更可靠。
 *
 * 摆放：默认落在输入区右上方（通过 chat/composer/ready 事件拿到输入区容器），
 * 之后可拖到窗口任意位置，位置写入宿主布局状态，跨会话保留。
 */
const plugin: UiPluginDefinition = {
  id: 'ui-mascot',
  name: '吉祥物',
  contributions: [{
    id: 'mascot.overlay',
    slot: 'overlay',
    order: 10,
    // overlay：渲染到浮层根节点，能跨栏位自由拖动。
    chrome: 'overlay',
    render(mount, context) {
      const removeStyle = context.addStyle(MASCOT_CSS)

      const host = document.createElement('div')
      mount.append(host)

      const mascot = createMascot(host, { state: 'idle' })

      const machine = createMascotStateMachine({
        onChange(next) {
          mascot.setState(next)
          dock.setLabel(labelOf(next))
        },
      })

      const dock = createDraggableDock({
        parent: mount,
        mascot,
        stateLabel: labelOf('idle'),
        persist: (_key, value) => {
          void context.ui.setLayoutState(LAYOUT_ID, { mascot: value })
        },
      })

      // 恢复上次摆放位置。
      void context.ui.getLayoutState(LAYOUT_ID).then((state) => {
        const saved = state?.mascot
        if (saved && typeof saved === 'object') dock.restore(saved)
      })

      // ── 定位到输入区 ──
      // 输入区属于聊天插件，两边用事件总线对接，不直接查对方的 DOM。
      //
      // 握手顺序有个坑：渲染器先渲染浮层（吉祥物），再渲染插槽（聊天），
      // 所以吉祥物发 probe 的那一刻，聊天插件还没注册 probe 监听。
      // 解决办法是等一帧再问：此时所有插件都已渲染完，谁监听都能收到。
      // 参照元素优先取输入框本体：吉祥物要落在输入框右上角，
      // 而不是输入区工具条那一行。
      const applyComposer = (payload: unknown): void => {
        const data = payload as { input?: unknown; container?: unknown } | undefined
        const candidate = data?.input instanceof HTMLElement ? data.input
          : data?.container instanceof HTMLElement ? data.container
          : undefined
        if (!candidate) return
        dock.setReference(candidate)
      }
      const offReady = context.events.on('chat/composer/ready', (payload) => {
        applyComposer(payload)
      })
      const probeTimer = window.setTimeout(() => {
        context.events.emit('chat/composer/probe', {})
      }, 0)

      // ── 接宿主事件流 ──
      const off = bindMascotToBridge(context.bridge, machine)

      return () => {
        window.clearTimeout(probeTimer)
        off()
        offReady()
        machine.destroy()
        dock.destroy()
        mascot.destroy()
        removeStyle()
      }
    },
  }],
}

export default plugin

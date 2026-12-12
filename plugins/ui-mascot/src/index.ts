import type { UiPluginDefinition } from '@sigma-plus/ui'
import { createMascot, MASCOT_CSS, STATE_META } from './mascot.ts'
import { bindMascotToBridge, createMascotStateMachine, type MascotActivitySink } from './state.ts'
import { createDraggableDock } from './dock.ts'
import { createMascotSpeech, describeToolActivity, firstSentence } from './speech.ts'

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
 * 气泡：同一份事件流再翻译成一句话（见 speech.ts），说明 agent 此刻在做什么。
 * 文案素材全部来自事件本身（工具 description、参数、progress、错误信息），
 * 不按工具名硬编码台词。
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

      // ── 气泡 ──
      // 气泡挂在 dock 里，跟着吉祥物一起被拖动；靠近窗口边缘会自动翻转方向。
      const speech = createMascotSpeech({ host: dock.dock, parent: mount })

      // 工具说明：工具插件自己声明的 description 比工具名更接近人话。
      // 工具清单在运行中可能变化（例如新装的 MCP），拿不到时补拉一次。
      const toolDescriptions = new Map<string, string>()
      let toolsLoading = false
      let toolsLoadedAt = 0
      const loadTools = (): void => {
        if (toolsLoading) return
        const pending = context.bridge?.listTools?.()
        if (!pending || typeof pending.then !== 'function') return
        toolsLoading = true
        void pending.then((tools) => {
          for (const tool of tools ?? []) {
            const summary = firstSentence(tool?.description ?? '')
            if (tool?.name && summary) toolDescriptions.set(tool.name, summary)
          }
        }).catch(() => {
          // 拿不到工具清单就退回工具名，不影响气泡工作。
        }).finally(() => {
          toolsLoading = false
          toolsLoadedAt = Date.now()
        })
      }
      loadTools()

      const describeTool = (name: string, args: Record<string, unknown>): string => {
        const summary = toolDescriptions.get(name)
        if (!summary && Date.now() - toolsLoadedAt > 5_000) loadTools()
        return describeToolActivity(name, summary, args)
      }

      /** 事件 → 气泡文案。只负责说话，表情仍由状态机管。 */
      const activity: MascotActivitySink = {
        turnStart() {
          // 启动时内核可能还没注册完工具，每轮开始补一次清单。
          if (toolDescriptions.size === 0) loadTools()
          speech.say('收到，开始处理…')
        },
        reasoning() {
          speech.say('正在思考…')
        },
        text() {
          speech.say('正在整理回复…')
        },
        toolStart(name, args) {
          speech.say(`${describeTool(name, args)}…`)
        },
        toolProgress(_name, message) {
          // 工具自己上报的进度最准确（MCP、Python 等），直接采用。
          speech.say(message)
        },
        toolResult(_name, ok) {
          speech.say(ok ? '正在思考下一步…' : '这步没成功，继续处理…')
        },
        error(message) {
          speech.flash(`出错了：${message}`, 5_000)
        },
        turnEnd(reason) {
          // 出错时 error 事件已经提示过，这里不覆盖。
          if (reason === 'error') return
          const text = reason === 'aborted'
            ? '已中断'
            : reason === 'max-iterations'
              ? '先做到这里，等你的下一步'
              : '完成'
          speech.flash(text, 2_600)
        },
        waiting(title) {
          speech.say(`等你确认 · ${title}`)
        },
        resumed() {
          speech.say('继续处理…')
        },
      }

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

      // ── 跟随当前会话 ──
      // 聊天区广播它当前绑定的 run；切会话时吉祥物重置本轮状态，只反映画面上的那一条。
      let boundRunId: string | null = null
      const applyRunBinding = (payload: unknown): void => {
        const data = payload as { runId?: unknown; active?: unknown; reason?: unknown } | undefined
        const next = typeof data?.runId === 'string' && data.runId ? data.runId : null
        const reason = typeof data?.reason === 'string' ? data.reason : ''
        if (next === boundRunId) return
        boundRunId = next
        if (next) {
          // 切到另一条运行：先收起上个会话的气泡，再清掉工具/流式标志。
          speech.hide()
          machine.reset()
          if (data?.active === true) machine.onTurnStart()
          return
        }
        // 本轮自然结束：保留成功/告警表情，让原有的短暂庆祝走完。
        if (reason === 'finished') return
        speech.hide()
        machine.reset()
      }
      const offRunBinding = context.events.on('chat/run/bound', applyRunBinding)
      const bindingProbeTimer = window.setTimeout(() => {
        context.events.emit('chat/run/probe', {})
      }, 0)

      // ── 接宿主事件流 ──
      // scope 只放行当前绑定 run 的事件：后台会话照常运行，但不驱动表情和气泡。
      const off = bindMascotToBridge(context.bridge, machine, activity, { runId: () => boundRunId })

      return () => {
        window.clearTimeout(probeTimer)
        window.clearTimeout(bindingProbeTimer)
        offRunBinding()
        off()
        offReady()
        machine.destroy()
        speech.destroy()
        dock.destroy()
        mascot.destroy()
        removeStyle()
      }
    },
  }],
}

export default plugin

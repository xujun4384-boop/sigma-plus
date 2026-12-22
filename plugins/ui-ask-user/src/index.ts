import {
  trackActiveSession,
  type UiPluginDefinition,
  type UiQuestionAnswerItem,
  type UiQuestionItem,
  type UiQuestionRequest,
} from '@sigma-plus/ui'

const STYLE = `
.askuser-overlay {
  position: fixed;
  inset: 0;
  z-index: 1250;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.45);
  -webkit-app-region: no-drag;
}
.askuser-card {
  width: 560px;
  max-width: calc(100vw - 48px);
  max-height: calc(100vh - 80px);
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 18px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: var(--surface);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.35);
  color: var(--text);
  font-size: 13px;
  line-height: 20px;
}
.askuser-head { display: flex; align-items: center; gap: 8px; }
.askuser-title { flex: 1; margin: 0; font-size: 15px; font-weight: 600; }
.askuser-session { margin: 0; color: var(--brand-text); font-size: 12px; }
.askuser-progress { color: var(--text-muted); font-size: 12px; }
.askuser-cancel {
  height: 24px; padding: 0 10px;
  border-radius: 12px; border: 1px solid var(--border);
  background: transparent; color: var(--text-muted);
  font: inherit; font-size: 12px; cursor: pointer;
}
.askuser-cancel:hover { color: var(--text); }
.askuser-bar { height: 3px; border-radius: 2px; background: var(--surface-muted); overflow: hidden; }
.askuser-bar > span { display: block; height: 100%; background: var(--brand); transition: width .15s ease; }
.askuser-body { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 8px; }
.askuser-header { color: var(--text-muted); font-size: 12px; }
.askuser-question { margin: 0; font-size: 14px; line-height: 22px; }
.askuser-required { color: #e06c75; margin-right: 4px; }
.askuser-detail { margin: 0; color: var(--text-muted); font-size: 12px; white-space: pre-wrap; }
.askuser-options { display: flex; flex-direction: column; gap: 6px; }
.askuser-option {
  display: flex; align-items: flex-start; gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border); border-radius: 8px;
  background: var(--surface-muted); color: var(--text);
  font: inherit; text-align: left; cursor: pointer;
}
.askuser-option[data-selected="true"] { border-color: var(--brand); }
.askuser-mark {
  flex: none; width: 14px; height: 14px; margin-top: 3px;
  border: 1.5px solid var(--border); border-radius: 50%;
  display: grid; place-items: center;
}
.askuser-mark[data-multi="true"] { border-radius: 4px; }
.askuser-option[data-selected="true"] .askuser-mark { border-color: var(--brand); background: var(--brand); color: #fff; }
.askuser-mark > span { font-size: 10px; line-height: 1; }
.askuser-option-text { flex: 1; min-width: 0; }
.askuser-option-desc { display: block; color: var(--text-muted); font-size: 12px; }
.askuser-input, .askuser-textarea {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--border); border-radius: 8px;
  background: var(--bg); color: var(--text);
  font: inherit; resize: vertical;
}
.askuser-textarea { min-height: 84px; }
.askuser-input:focus, .askuser-textarea:focus { outline: none; border-color: var(--brand); }
.askuser-foot { display: flex; align-items: center; gap: 8px; }
.askuser-dots { flex: 1; display: flex; justify-content: center; gap: 6px; }
.askuser-dot {
  width: 7px; height: 7px; padding: 0;
  border-radius: 50%; border: none;
  background: var(--border); cursor: pointer;
}
.askuser-dot[data-active="true"] { background: var(--brand); }
.askuser-dot[data-answered="true"] { background: var(--text-muted); }
.askuser-nav {
  height: 30px; padding: 0 14px;
  border-radius: 8px; border: 1px solid var(--border);
  background: var(--surface-muted); color: var(--text);
  font: inherit; cursor: pointer;
}
.askuser-nav[data-primary="true"] { border-color: var(--brand); color: var(--brand-text); }
.askuser-nav:disabled { opacity: .5; cursor: default; }
.askuser-hint { margin: 0; color: var(--text-muted); font-size: 12px; }
.askuser-intent {
  align-self: flex-start;
  padding: 1px 8px;
  border-radius: 10px;
  background: var(--surface-muted);
  color: var(--text-muted);
  font-size: 11px;
}
.askuser-detail-box {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--surface-muted);
  font: 12px/1.6 ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', Menlo, monospace;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 220px;
  overflow: auto;
}
.askuser-countdown { color: var(--text-muted); font-size: 12px; }
.askuser-countdown[data-expired="true"] { color: #d19a66; }
.askuser-later {
  height: 30px; padding: 0 12px;
  border-radius: 8px; border: 1px solid var(--border);
  background: transparent; color: var(--text-muted);
  font: inherit; cursor: pointer;
}
.askuser-pending {
  position: fixed;
  right: 24px;
  bottom: 96px;
  z-index: 1100;
  height: 32px;
  padding: 0 14px;
  border-radius: 16px;
  border: 1px solid var(--brand);
  background: var(--surface);
  color: var(--brand-text);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
}
.askuser-pending[hidden] { display: none; }
/* 聊天区内联表单：出现在输入框上方，不遮罩预览；宽度与输入框对齐 */
.askuser-inline { display: flex; flex-direction: column; }
.askuser-inline .askuser-card {
  width: 100%;
  max-width: 760px;
  margin: 0 auto;
  max-height: min(58vh, 480px);
  border-radius: 12px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22);
}
`

interface AnswerDraft {
  selected: string[]
  custom: string
}

/** 模块级 DOM：插件重渲染不该把正在作答的表单关掉。 */
let overlay: HTMLElement | null = null
let countdownTimer: ReturnType<typeof setInterval> | undefined

function closeOverlay(): void {
  if (countdownTimer !== undefined) {
    clearInterval(countdownTimer)
    countdownTimer = undefined
  }
  for (const node of [...document.querySelectorAll('.askuser-overlay, .askuser-inline')]) node.remove()
  overlay = null
}

const plugin: UiPluginDefinition = {
  id: 'ui-ask-user',
  name: '询问用户',
  contributions: [{
    id: 'ask-user.host',
    slot: 'topbar',
    order: 210,
    chrome: 'none',
    render(_mount, context) {
      const bridge = context.bridge?.questions
      if (!bridge) return () => closeOverlay()

      const removeStyle = context.addStyle(STYLE)
      const queue: UiQuestionRequest[] = []
      let current: UiQuestionRequest | null = null
      let disposed = false
      let badge: HTMLButtonElement | null = null
      // 提问只在其所属会话打开时显示；切走时挂回队列，切回来再显示。
      const session = trackActiveSession(context)
      // 其它面板（例如 App Operator）可以登记一个内联挂载点，承载自己会话的提问表单。
      let inlineHost: { sessionId: string; element?: HTMLElement } | null = null
      const hostedInline = (request: UiQuestionRequest): boolean => (
        inlineHost !== null && request.sessionId === inlineHost.sessionId
      )
      const matches = (request: UiQuestionRequest): boolean => (
        hostedInline(request) || session.matches(request.sessionId)
      )

      // 草稿按请求保存：挂载点迁移（换面板）后重画不丢已填内容。
      const draftsByRequest = new Map<string, Map<string, AnswerDraft>>()
      const draftsFor = (requestId: string): Map<string, AnswerDraft> => {
        const existing = draftsByRequest.get(requestId)
        if (existing) return existing
        const created = new Map<string, AnswerDraft>()
        draftsByRequest.set(requestId, created)
        return created
      }

      /** 表单挂载位置：登记的宿主面板优先，其次聊天输入区；都没有时退回全屏遮罩。 */
      const mountTargetOf = (request: UiQuestionRequest): HTMLElement | null => {
        if (hostedInline(request)) {
          const element = inlineHost?.element
          return element && element.isConnected ? element : null
        }
        return document.querySelector<HTMLElement>('.chat-ask')
      }

      const updateBadge = async (): Promise<void> => {
        try {
          const list = await bridge.pending()
          if (disposed || !badge) return
          const count = list.filter((request) => request.id !== current?.id && matches(request)).length
          badge.hidden = count === 0
          badge.textContent = `待回答 ${count}`
        } catch {
          if (badge) badge.hidden = true
        }
      }

      const ensureBadge = (): HTMLButtonElement => {
        if (badge && badge.isConnected) return badge
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'askuser-pending'
        button.hidden = true
        button.title = '还有未回答的问题'
        button.addEventListener('click', () => {
          void bridge.pending().then((list) => {
            for (const request of list) enqueue(request)
          }).catch(() => undefined)
        })
        document.body.append(button)
        badge = button
        return button
      }

      const enqueue = (request: UiQuestionRequest): void => {
        if (current?.id === request.id || queue.some((item) => item.id === request.id)) return
        queue.push(request)
        showNext()
      }

      const showNext = (): void => {
        if (disposed || current !== null) return
        const index = queue.findIndex(matches)
        if (index < 0) return
        const [next] = queue.splice(index, 1)
        if (!next) return
        current = next
        renderRequest(next)
      }

      const finish = (request: UiQuestionRequest): void => {
        if (current?.id === request.id) {
          current = null
          closeOverlay()
        }
        // 同一请求不会再来；清掉可能残留的排队副本与草稿。
        const index = queue.findIndex((item) => item.id === request.id)
        if (index >= 0) queue.splice(index, 1)
        draftsByRequest.delete(request.id)
        showNext()
        void updateBadge()
      }

      const suspendCurrent = (): void => {
        if (current === null) return
        const suspended = current
        current = null
        closeOverlay()
        if (!queue.some((item) => item.id === suspended.id)) queue.unshift(suspended)
      }

      const onSessionChange = (): void => {
        if (disposed) return
        if (current !== null && !matches(current)) suspendCurrent()
        showNext()
        void updateBadge()
      }

      // 挂载点变化：当前表单已不属于可见范围就挂回队列；只是换了位置（例如切到 Operator 面板）就原地重画，草稿保留。
      const onHostChange = (payload?: { sessionId?: unknown; element?: unknown } | null): void => {
        if (disposed) return
        const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : ''
        const element = payload?.element instanceof HTMLElement ? payload.element : undefined
        inlineHost = sessionId ? { sessionId, ...(element ? { element } : {}) } : null
        if (current !== null) {
          if (!matches(current)) suspendCurrent()
          else if (!overlay || overlay.parentElement !== mountTargetOf(current)) renderRequest(current)
        }
        // 面板刚打开时可能已有挂起的问题：补画一遍。
        showNext()
        void bridge.pending()
          .then((list) => {
            if (disposed) return
            for (const request of list) enqueue(request)
            void updateBadge()
          })
          .catch(() => undefined)
        void updateBadge()
      }

      const answer = (request: UiQuestionRequest, reply: Parameters<typeof bridge.answer>[1]): void => {
        void bridge.answer(request.id, reply)
          .catch(() => undefined)
          .finally(() => finish(request))
      }

      const renderRequest = (request: UiQuestionRequest): void => {
        closeOverlay()
        const root = document.createElement('div')
        root.dataset.questionId = request.id
        const target = mountTargetOf(request)
        if (target) {
          root.className = 'askuser-inline'
          target.append(root)
        } else {
          // 面板/聊天区都不可用时退回全屏遮罩。
          root.className = 'askuser-overlay'
          document.body.append(root)
        }
        const card = document.createElement('div')
        card.className = 'askuser-card'

        const head = document.createElement('div')
        head.className = 'askuser-head'
        const title = document.createElement('h2')
        title.className = 'askuser-title'
        title.textContent = request.questions[0]?.header || '需要你的回答'
        const progress = document.createElement('span')
        progress.className = 'askuser-progress'
        const countdown = document.createElement('span')
        countdown.className = 'askuser-countdown'
        countdown.hidden = !request.expiresAt
        const cancel = document.createElement('button')
        cancel.type = 'button'
        cancel.className = 'askuser-cancel'
        cancel.dataset.questionAction = 'cancel'
        cancel.textContent = '取消提问'
        head.append(title, progress, countdown, cancel)

        const bar = document.createElement('div')
        bar.className = 'askuser-bar'
        const barFill = document.createElement('span')
        bar.append(barFill)

        // 并行运行时标明提问来自哪个会话；取不到标题就退回会话 id 前 8 位。
        const sessionWho = request.sessionTitle || request.sessionId
        const sessionLine = document.createElement('p')
        sessionLine.className = 'askuser-session'
        if (sessionWho) sessionLine.textContent = `会话：${request.sessionTitle ?? sessionWho.slice(0, 8)}`
        else sessionLine.hidden = true

        const body = document.createElement('div')
        body.className = 'askuser-body'
        const foot = document.createElement('div')
        foot.className = 'askuser-foot'
        card.append(head, sessionLine, bar, body, foot)
        root.append(card)
        overlay = root

        // 倒计时只做提示：到点后问题仍可回答，回答会作为迟到的用户消息进入新回合。
        if (request.expiresAt) {
          const deadline = Date.parse(request.expiresAt)
          const tick = (): void => {
            const remaining = deadline - Date.now()
            if (remaining <= 0) {
              countdown.textContent = '已超时，仍可回答'
              countdown.dataset.expired = 'true'
              return
            }
            const seconds = Math.ceil(remaining / 1000)
            countdown.textContent = `剩余 ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
            countdown.dataset.expired = 'false'
          }
          tick()
          countdownTimer = setInterval(tick, 1000)
        }

        const drafts = draftsFor(request.id)
        const draftOf = (question: UiQuestionItem): AnswerDraft => {
          const existing = drafts.get(question.id)
          if (existing) return existing
          const created: AnswerDraft = { selected: [], custom: '' }
          drafts.set(question.id, created)
          return created
        }
        const answered = (question: UiQuestionItem): boolean => {
          const draft = draftOf(question)
          if (draft.selected.length > 0 || draft.custom.trim()) return true
          return question.required === false
        }
        let index = 0
        let submitted = false

        const submit = (): void => {
          if (submitted || !request.questions.every(answered)) return
          submitted = true
          const answers: UiQuestionAnswerItem[] = request.questions.map((question) => {
            const draft = draftOf(question)
            const custom = draft.custom.trim()
            if ((question.options?.length ?? 0) === 0) {
              return { id: question.id, selected: [], ...(custom ? { custom } : {}) }
            }
            if (question.multiSelect) {
              return {
                id: question.id,
                selected: [...draft.selected],
                ...(custom ? { custom } : {}),
              }
            }
            // 单选：自定义文本覆盖选项，与 dsh 的答案语义一致。
            return custom
              ? { id: question.id, selected: [], custom }
              : { id: question.id, selected: [...draft.selected] }
          })
          answer(request, { answers })
        }

        const renderQuestion = (): void => {
          body.replaceChildren()
          foot.replaceChildren()
          const question = request.questions[index]
          if (!question) return
          progress.textContent = `${index + 1} / ${request.questions.length}`
          barFill.style.width = `${((index + 1) / request.questions.length) * 100}%`
          title.textContent = question.header || request.questions[0]?.header || '需要你的回答'

          const text = document.createElement('p')
          text.className = 'askuser-question'
          if (question.intent) {
            const intent = document.createElement('span')
            intent.className = 'askuser-intent'
            intent.textContent = question.intent.kind === 'approval' ? '权限审批' : '计划确认'
            body.append(intent)
          }
          if (question.required !== false) {
            const star = document.createElement('span')
            star.className = 'askuser-required'
            star.textContent = '*'
            text.append(star)
          }
          text.append(document.createTextNode(question.question))
          body.append(text)

          if (question.detail) {
            const detail = document.createElement(question.intent ? 'pre' : 'p')
            detail.className = question.intent ? 'askuser-detail-box' : 'askuser-detail'
            detail.textContent = question.detail
            body.append(detail)
          }

          const options = question.options ?? []
          const dotButtons: HTMLButtonElement[] = []
          // 输入框事件只改草稿；按钮状态由这个函数统一刷新，避免提交键一直是灰的。
          let syncControls: () => void = () => undefined
          if (options.length > 0) {
            const list = document.createElement('div')
            list.className = 'askuser-options'
            const draft = draftOf(question)
            for (const option of options) {
              const selected = draft.selected.includes(option.label)
              const button = document.createElement('button')
              button.type = 'button'
              button.className = 'askuser-option'
              button.dataset.questionOption = option.label
              button.dataset.selected = selected ? 'true' : 'false'
              const mark = document.createElement('span')
              mark.className = 'askuser-mark'
              mark.dataset.multi = question.multiSelect ? 'true' : 'false'
              const tick = document.createElement('span')
              tick.textContent = selected ? '✓' : ''
              mark.append(tick)
              const label = document.createElement('span')
              label.className = 'askuser-option-text'
              label.textContent = option.label
              if (option.description) {
                const desc = document.createElement('span')
                desc.className = 'askuser-option-desc'
                desc.textContent = option.description
                label.append(desc)
              }
              button.append(mark, label)
              button.addEventListener('click', () => {
                if (submitted) return
                if (question.multiSelect) {
                  const at = draft.selected.indexOf(option.label)
                  if (at >= 0) draft.selected.splice(at, 1)
                  else draft.selected.push(option.label)
                } else {
                  draft.selected = selected ? [] : [option.label]
                  // 单选选了选项就清掉自定义文本，保持答案只有一个来源。
                  draft.custom = ''
                }
                renderQuestion()
              })
              list.append(button)
            }
            body.append(list)

            const custom = document.createElement('input')
            custom.className = 'askuser-input'
            custom.placeholder = '选项都不合适？直接输入你的答案'
            custom.value = draftOf(question).custom
            custom.addEventListener('input', () => {
              const draft = draftOf(question)
              draft.custom = custom.value
              if (!question.multiSelect && custom.value.trim()) {
                // 单选：自定义文本覆盖选项，视觉上也要取消原来的选中态。
                draft.selected = []
                for (const button of list.querySelectorAll<HTMLButtonElement>('[data-question-option]')) {
                  button.dataset.selected = 'false'
                  const tick = button.querySelector('.askuser-mark > span')
                  if (tick) tick.textContent = ''
                }
              }
              syncControls()
            })
            body.append(custom)
          } else {
            const area = document.createElement('textarea')
            area.className = 'askuser-textarea'
            area.rows = 3
            area.placeholder = '输入你的回答'
            area.value = draftOf(question).custom
            area.addEventListener('input', () => {
              draftOf(question).custom = area.value
              syncControls()
            })
            body.append(area)
          }

          const hint = document.createElement('p')
          hint.className = 'askuser-hint'
          hint.hidden = true
          body.append(hint)

          const prev = document.createElement('button')
          prev.type = 'button'
          prev.className = 'askuser-nav'
          prev.dataset.questionAction = 'prev'
          prev.textContent = '上一题'
          prev.disabled = index === 0
          prev.addEventListener('click', () => {
            if (index > 0) {
              index -= 1
              renderQuestion()
            }
          })

          const dots = document.createElement('div')
          dots.className = 'askuser-dots'
          for (const [dotIndex, item] of request.questions.entries()) {
            const dot = document.createElement('button')
            dot.type = 'button'
            dot.className = 'askuser-dot'
            dot.dataset.active = dotIndex === index ? 'true' : 'false'
            dot.dataset.answered = answered(item) ? 'true' : 'false'
            dot.title = `第 ${dotIndex + 1} 题`
            dot.addEventListener('click', () => {
              index = dotIndex
              renderQuestion()
            })
            dotButtons.push(dot)
            dots.append(dot)
          }

          const last = index === request.questions.length - 1
          const next = document.createElement('button')
          next.type = 'button'
          next.className = 'askuser-nav'
          next.dataset.questionAction = last ? 'submit' : 'next'
          next.dataset.primary = 'true'
          next.textContent = last ? '提交' : '下一题'
          next.disabled = !answered(question)
          syncControls = (): void => {
            // 输入内容后立刻放开提交键，并同步题号圆点的"已作答"状态。
            next.disabled = !answered(question)
            for (const [dotIndex, dot] of dotButtons.entries()) {
              const item = request.questions[dotIndex]
              if (item) dot.dataset.answered = answered(item) ? 'true' : 'false'
            }
          }
          next.addEventListener('click', () => {
            if (index < request.questions.length - 1) {
              index += 1
              renderQuestion()
              return
            }
            submit()
          })

          if (request.expiresAt) {
            const later = document.createElement('button')
            later.type = 'button'
            later.className = 'askuser-later'
            later.dataset.questionAction = 'later'
            later.textContent = '稍后回答'
            later.addEventListener('click', () => {
              if (submitted) return
              current = null
              closeOverlay()
              showNext()
              void updateBadge()
            })
            foot.append(later)
          }

          foot.append(prev, dots, next)
        }

        cancel.addEventListener('click', () => {
          if (submitted) return
          answer(request, { cancelled: true })
        })

        renderQuestion()
      }

      const offRequest = bridge.onRequest((request) => {
        enqueue(request)
      })
      const offSettled = bridge.onSettled?.((result) => {
        if (current?.id === result.requestId) finish(current)
        else {
          const index = queue.findIndex((item) => item.id === result.requestId)
          if (index >= 0) queue.splice(index, 1)
          void updateBadge()
        }
      })

      // 聊天面板重渲染后会给出新的挂载点：把仍在作答的表单挪过去，草稿不丢。
      const offChatReady = context.events.on<{ element?: HTMLElement }>('chat/ready', (payload) => {
        const host = payload?.element
        // 提问由其它面板（Operator 等）内联承载时不改挂到聊天区。
        if (!host || !overlay || overlay.parentElement === host) return
        if (current !== null && hostedInline(current)) return
        overlay.className = 'askuser-inline'
        host.append(overlay)
      })
      // 其它面板登记/撤销提问挂载点：让它们自己会话的提问表单落在面板里。
      const offHost = context.events.on<{ sessionId?: unknown; element?: unknown } | null>('question/host', (payload) => {
        onHostChange(payload)
      })

      ensureBadge()
      const offSession = session.onChange(onSessionChange)
      void bridge.pending()
        .then((list) => {
          if (disposed) return
          for (const request of list) enqueue(request)
          void updateBadge()
        })
        .catch(() => undefined)

      return () => {
        disposed = true
        offRequest()
        offSettled?.()
        offChatReady()
        offHost()
        offSession()
        session.dispose()
        queue.length = 0
        current = null
        draftsByRequest.clear()
        inlineHost = null
        closeOverlay()
        badge?.remove()
        badge = null
        removeStyle()
      }
    },
  }],
}

export default plugin

import { randomUUID } from 'node:crypto'
import {
  failure,
  success,
  type Agent,
  type AgentPreset,
  type AgentPresetService,
  type Context,
  type Disposable,
  type JsonSchema,
  type LlmMessage,
  type LoopHooks,
  type PromptSections,
  type ToolExecutionContext,
  type ToolRegistry,
} from '@sigma-plus/core'

export interface SubagentConfig {
  /** 同时运行的子任务上限。 */
  maxConcurrent?: number
  /** 单个子任务的默认最大循环轮次。 */
  maxIterations?: number
  /** 委派深度上限：0 表示禁止委派，1 表示只允许直接子代理。 */
  maxDepth?: number
  /** wait：等全部子任务结束再返回；async：先返回，父级收尾时统一等待。 */
  mode?: 'wait' | 'async'
  /** 父级收尾时对仍在跑的子任务：继续等，还是直接取消。 */
  onIdle?: 'wait' | 'cancel'
  /** 追加给子任务的身份说明。 */
  system?: string
  /** 子任务默认可用工具白名单；省略表示继承父级的全部工具。 */
  tools?: string[]
  /** 单个子任务默认超时（毫秒）；0 表示不设超时。 */
  timeoutMs?: number
  /** 单条子任务结果回传给父级时的最大字符数。 */
  maxResultChars?: number
  /** 模型侧的委派指引，会作为 system prompt 分段注入。 */
  guidance?: string
}

const DEFAULT_GUIDANCE = '子代理委派：只为自包含、聚焦且能独立推进的工作使用 subagent，'
  + '例如一条范围明确的调研线索、一组独立文件的检查或修改；不要让子代理重新探索或扩大原始目标。'
  + '单个问题、需要逐步判断的任务直接由主代理处理，不因工具调用较多就自动拆分。'
  + '确有多条互不依赖的线索时，在同一次调用中一起派发；每个子代理有独立上下文，只返回最终结果，不共享中间步骤。'
  + '每条任务必须写清：要回答或完成的具体目标、范围和排除项、必须保留的证据或文件、期望结果形式、何时停止。'
  + '证据足以回答、交付物已完成，或继续尝试不会改变结论时就结束；不要重复验证同一信息，'
  + '遇到阻碍时报告已确认结果、尝试过的路径和剩余缺口，不以无限重试换取完整性。'

const DELEGATED_RESULT_GUIDANCE = '你是受托执行聚焦任务的子代理，只能处理任务明确给出的范围，不扩大目标或追加无关调研。'
  + '完成任务指定的交付形式，并在最终回复中给出结论、支持结论的必要证据（如来源 URL、文件路径或验证结果）、'
  + '以及仍未解决的不确定项；父代理只能看到你的最终结果，看不到中间工具输出和推理过程。'
  + '证据足以支持结论或交付物已完成时立即停止；不需要穷尽所有来源，也不要为重复确认同一信息继续搜索。'
  + '信息不足、访问受阻或尝试未取得新证据时，说明已确认的事实、关键尝试和剩余缺口后结束，不要反复换方式重试。'

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    maxConcurrent: {
      type: 'integer',
      minimum: 1,
      default: 3,
      description: '同时运行的子任务上限',
    },
    maxIterations: {
      type: 'integer',
      minimum: 1,
      default: 8,
      description: '单个子任务的最大循环轮次',
    },
    maxDepth: {
      type: 'integer',
      minimum: 0,
      default: 1,
      description: '委派深度上限：0 禁止委派，1 只允许直接子代理',
    },
    mode: {
      type: 'string',
      enum: ['wait', 'async'],
      default: 'wait',
      description: 'wait 等全部结束再返回；async 先返回，父级收尾时统一等待',
    },
    onIdle: {
      type: 'string',
      enum: ['wait', 'cancel'],
      default: 'wait',
      description: '父级收尾时仍在跑的子任务：继续等待或直接取消',
    },
    system: {
      type: 'string',
      description: '追加给子任务的身份说明',
    },
    tools: {
      type: 'array',
      items: { type: 'string' },
      description: '子任务默认可用工具白名单；省略表示继承父级全部工具',
    },
    timeoutMs: {
      type: 'integer',
      minimum: 0,
      default: 0,
      description: '单个子任务默认超时（毫秒）；0 表示不设超时',
    },
    maxResultChars: {
      type: 'integer',
      minimum: 100,
      default: 6000,
      description: '单条子任务结果回传给父级的最大字符数',
    },
    guidance: {
      type: 'string',
      default: DEFAULT_GUIDANCE,
      description: '模型侧的委派指引，作为 system prompt 分段注入',
    },
  },
}

export const inject = ['tools', 'agent', 'loop-hooks', 'prompt', 'agent-presets']

interface TaskInput {
  prompt?: unknown
  label?: unknown
  cwd?: unknown
  agent?: unknown
  tools?: unknown
  provider?: unknown
  model?: unknown
  reasoning?: unknown
  maxIterations?: unknown
  timeoutMs?: unknown
}

interface SubagentArgs extends Record<string, unknown> {
  tasks?: unknown
  system?: unknown
}

interface TaskSpec {
  prompt: string
  label: string
  cwd?: string
  agent?: string
  tools?: string[]
  provider?: string
  model?: string
  reasoning?: string
  maxIterations: number
  timeoutMs: number
}

interface TaskOutcome {
  index: number
  label: string
  sessionId: string
  /** 实际使用的预置智能体 id；未选预设时省略。 */
  agent?: string
  ok: boolean
  stopReason: string
  text: string
  failure?: string
  usage?: unknown
}

interface TaskRuntime {
  index: number
  label: string
  sessionId: string
  agent?: string
  controller: AbortController
  promise: Promise<TaskOutcome>
}

/**
 * 子代理：把一批独立任务交给各自的 agent 会话并行执行。
 *
 * - 子代理看不到父对话（spawn 语义），所以每条 prompt 必须自带全部必要信息。
 * - wait 模式等全部结束再返回；async 模式先返回，父级收尾时由收尾钩子统一等待，
 *   因此父级不会在子任务还在跑时结束。
 * - 中间过程通过 exec.stream 实时发给界面，不进入父会话日志。
 */
export function apply(ctx: Context, config: SubagentConfig): void {
  const tools = ctx.require<ToolRegistry>('tools')
  const agent = ctx.require<Agent>('agent')
  const hooks = ctx.require<LoopHooks>('loop-hooks')
  const prompt = ctx.require<PromptSections>('prompt')

  const maxConcurrent = config.maxConcurrent ?? 3
  const maxIterations = config.maxIterations ?? 8
  const maxDepth = config.maxDepth ?? 1
  const mode = config.mode ?? 'wait'
  const onIdle = config.onIdle ?? 'wait'
  const timeoutMs = config.timeoutMs ?? 0
  const maxResultChars = config.maxResultChars ?? 6000
  const defaultTools = config.tools
  const presets = ctx.require<AgentPresetService>('agent-presets')

  /** parentSessionId → 仍在后台跑的 async 子任务。 */
  const pending = new Map<string, Set<TaskRuntime>>()

  let active = 0
  const waiters: Array<() => void> = []
  const acquire = async (): Promise<void> => {
    if (active < maxConcurrent) {
      active += 1
      return
    }
    await new Promise<void>((resolve) => waiters.push(() => {
      active += 1
      resolve()
    }))
  }
  const release = (): void => {
    active = Math.max(0, active - 1)
    waiters.shift()?.()
  }

  // 委派指引里的智能体清单随数据变化：设置页保存后不需要重启插件。
  const guidanceBase = config.guidance?.trim() || DEFAULT_GUIDANCE
  let guidanceSection: Disposable | undefined
  const refreshGuidance = (): void => {
    guidanceSection?.dispose()
    const catalog = renderAgentCatalog(presets.list())
    guidanceSection = prompt.section({
      id: 'subagent',
      title: '子代理',
      order: 30,
      content: catalog ? `${guidanceBase}\n\n${catalog}` : guidanceBase,
    })
  }
  refreshGuidance()
  ctx.effect(() => {
    const subscription = presets.onChange(refreshGuidance)
    return () => {
      subscription.dispose()
      guidanceSection?.dispose()
      guidanceSection = undefined
    }
  })

  const startTask = (
    spec: TaskSpec,
    index: number,
    exec: ToolExecutionContext,
    depth: number,
    inherit: { provider?: string; model?: string; reasoning?: string },
    system: string | undefined,
    preset: AgentPreset | undefined,
  ): TaskRuntime => {
    const sessionId = randomUUID()
    const controller = new AbortController()
    const onParentAbort = (): void => controller.abort()
    if (exec.signal.aborted) controller.abort()
    else exec.signal.addEventListener('abort', onParentAbort, { once: true })

    // 预设是固定边界：它给的值优先，任务级只补预设没给的字段。
    const agentId = preset?.id
    const effectiveSystem = preset?.system ?? system
    const effectiveTools = preset?.tools && preset.tools.length > 0 ? preset.tools : spec.tools
    const effectiveProvider = preset?.provider ?? spec.provider ?? inherit.provider
    const effectiveModel = preset?.model ?? spec.model ?? inherit.model
    const effectiveReasoning = preset?.reasoning ?? spec.reasoning ?? inherit.reasoning
    const effectiveMaxIterations = preset?.maxIterations ?? spec.maxIterations

    let started = false
    const markStarted = (): void => {
      if (started) return
      started = true
      exec.stream?.('subagent/start', {
        callId: exec.callId,
        index,
        label: spec.label,
        sessionId,
        depth,
        ...(agentId ? { agent: agentId } : {}),
      })
    }

    let timer: ReturnType<typeof setTimeout> | undefined
    if (spec.timeoutMs > 0) {
      timer = setTimeout(() => controller.abort(), spec.timeoutMs)
    }

    const promise = (async (): Promise<TaskOutcome> => {
      await acquire()
      try {
        const result = await agent.run({
          prompt: [DELEGATED_RESULT_GUIDANCE, spec.prompt].join('\n\n'),
          cwd: spec.cwd ?? exec.cwd,
          signal: controller.signal,
          maxIterations: effectiveMaxIterations,
          delegated: true,
          parentSessionId: exec.sessionId,
          newSessionId: sessionId,
          depth,
          // 子代理不允许再派发子代理：排除自己，避免无限委派。
          excludeTools: ['subagent'],
          ...(effectiveTools && effectiveTools.length > 0 ? { includeTools: effectiveTools } : {}),
          ...(effectiveProvider ? { provider: effectiveProvider } : {}),
          ...(effectiveModel ? { model: effectiveModel } : {}),
          ...(effectiveReasoning ? { reasoning: effectiveReasoning } : {}),
          ...(agentId ? { agentPreset: agentId } : {}),
          ...(effectiveSystem !== undefined ? { system: effectiveSystem } : {}),
          onEvent: (event) => {
            markStarted()
            exec.stream?.('subagent/event', {
              callId: exec.callId,
              index,
              sessionId,
              event,
            })
          },
          onDelta: (delta) => {
            markStarted()
            exec.stream?.('subagent/delta', {
              callId: exec.callId,
              index,
              sessionId,
              delta,
            })
          },
        })
        const ok = result.stopReason === 'complete'
        const outcome: TaskOutcome = {
          index,
          label: spec.label,
          sessionId,
          ...(agentId ? { agent: agentId } : {}),
          ok,
          stopReason: result.stopReason,
          text: result.text,
          ...(result.failure ? { failure: result.failure.message } : {}),
          ...(result.usage ? { usage: result.usage } : {}),
        }
        exec.stream?.('subagent/end', {
          callId: exec.callId,
          index,
          sessionId,
          ok,
          stopReason: result.stopReason,
          ...(result.usage ? { usage: result.usage } : {}),
        })
        return outcome
      } catch (error) {
        const failureText = error instanceof Error ? error.message : String(error)
        const outcome: TaskOutcome = {
          index,
          label: spec.label,
          sessionId,
          ...(agentId ? { agent: agentId } : {}),
          ok: false,
          stopReason: controller.signal.aborted ? 'aborted' : 'error',
          text: '',
          failure: failureText,
        }
        exec.stream?.('subagent/end', {
          callId: exec.callId,
          index,
          sessionId,
          ok: false,
          stopReason: outcome.stopReason,
          error: failureText,
        })
        return outcome
      } finally {
        if (timer !== undefined) clearTimeout(timer)
        exec.signal.removeEventListener('abort', onParentAbort)
        release()
      }
    })()

    return { index, label: spec.label, sessionId, ...(agentId ? { agent: agentId } : {}), controller, promise }
  }

  const formatOutcomes = (outcomes: readonly TaskOutcome[]): string => {
    const okCount = outcomes.filter((item) => item.ok).length
    const lines = [`子任务结果：${okCount}/${outcomes.length} 成功`]
    for (const outcome of outcomes) {
      const status = outcome.ok ? '完成' : `失败（${outcome.stopReason}）`
      const agent = outcome.agent ? `（${outcome.agent}）` : ''
      lines.push('')
      lines.push(`[${outcome.index + 1}] ${outcome.label}${agent} — ${status}`)
      if (outcome.ok) {
        lines.push(clipText(outcome.text || '（没有文本输出）', maxResultChars))
      } else {
        lines.push(clipText(outcome.failure ?? outcome.text ?? '未知原因', maxResultChars))
      }
    }
    return lines.join('\n')
  }

  ctx.effect(() => tools.register<SubagentArgs>({
    name: 'subagent',
    description: '把自包含、聚焦且能独立推进的任务交给子代理并行执行，并返回最终结果。'
      + '子代理有独立上下文，适合一条范围明确的调研线索或一组独立文件的检查、修改；不要让它重新探索或扩大原始目标。'
      + '单个问题或需要逐步判断的任务直接处理；但任务正好属于某个预置智能体的职责时，优先交给它（在任务的 agent 字段填它的 id），'
      + '不要在主代理里用同类工具重复做。确有多条互不依赖的线索时在同一次调用中派发。'
      + '每条 prompt 必须写清目标、范围和排除项、必要证据或文件、交付形式及停止条件。'
      + '证据足够、交付完成或继续尝试不会改变结论时结束；遇到阻碍时报告已确认结果、关键尝试和剩余缺口。'
      + (mode === 'async' ? '当前为后台模式：启动后父级会继续执行，收尾时统一等待结果。' : ''),
    parameters: {
      tasks: {
        type: 'array',
        required: true,
        description: '子任务列表，每项至少包含 prompt',
        items: {
          type: 'object',
          properties: {
            prompt: {
              type: 'string',
              required: true,
              description: '完整且自包含的任务：具体目标、范围与排除项、必要证据或文件、交付形式和停止条件',
            },
            label: { type: 'string', description: '界面显示的短标签；省略自动编号' },
            cwd: { type: 'string', description: '子任务工作目录；省略沿用当前目录' },
            agent: {
              type: 'string',
              description: '使用哪个预置智能体；省略用插件默认值。指定后该智能体的身份、工具与模型优先',
            },
            tools: {
              type: 'array',
              description: '子任务可用工具白名单；省略用插件默认值',
              items: { type: 'string' },
            },
            provider: { type: 'string', description: '覆盖子任务使用的 provider' },
            model: { type: 'string', description: '覆盖子任务使用的模型' },
            reasoning: { type: 'string', description: '覆盖子任务使用的思考档位' },
            maxIterations: { type: 'integer', description: '覆盖子任务的最大循环轮次' },
            timeoutMs: { type: 'integer', description: '覆盖子任务的超时（毫秒）' },
          },
          additionalProperties: false,
        },
      },
      system: { type: 'string', description: '覆盖子任务的身份说明（可选）' },
    },
    async execute(args, exec) {
      const rawTasks = Array.isArray(args.tasks) ? args.tasks : []
      const specs = rawTasks
        .map((item, index) => normalizeTask(item, index, {
          cwd: exec.cwd,
          maxIterations,
          timeoutMs,
          tools: defaultTools,
        }))
        .filter((item): item is TaskSpec => item !== undefined)
      if (specs.length === 0) return failure('tasks 不能为空，且每项至少要有一个非空 prompt')

      const depth = (exec.depth ?? 0) + 1
      if (depth > maxDepth) {
        return failure(`委派深度已达上限 ${maxDepth}，请直接完成当前任务`)
      }

      // 预置智能体：任务里写的 agent 优先，否则落到数据里的默认项。
      const presetList = presets.list()
      const defaultId = presets.defaultId()
      const defaultPreset = defaultId === undefined ? undefined : presets.get(defaultId)
      const unknown = [...new Set(specs
        .map((spec) => spec.agent)
        .filter((id): id is string => id !== undefined && presets.get(id) === undefined))]
      if (unknown.length > 0) {
        const available = presetList.length > 0
          ? presetList.map((preset) => preset.id).join(', ')
          : '（当前没有配置预置智能体）'
        return failure(`未知的预置智能体：${unknown.join(', ')}；可用：${available}`)
      }
      const resolved = specs.map((spec, index) => ({
        index,
        spec,
        preset: spec.agent !== undefined ? presets.get(spec.agent) : defaultPreset,
      }))

      // 预设里的工具名写错时不影响执行，但边界会静默变窄，所以在日志里点名。
      const knownTools = new Set(tools.list().map((tool) => tool.name))
      const warned = new Set<string>()
      for (const { preset } of resolved) {
        if (!preset?.tools || warned.has(preset.id)) continue
        warned.add(preset.id)
        const missing = preset.tools.filter((name) => !knownTools.has(name))
        if (missing.length > 0) {
          exec.logger.warn(`预置智能体 ${preset.id} 引用了未注册的工具：${missing.join(', ')}`)
        }
      }

      const system = typeof args.system === 'string'
        ? args.system.trim()
        : config.system
      exec.stream?.('subagent/batch-start', {
        callId: exec.callId,
        depth,
        mode,
        tasks: resolved.map(({ index, spec, preset }) => ({
          index,
          label: spec.label,
          ...(preset ? { agent: preset.id } : {}),
        })),
      })

      const inherit = {
        ...(exec.provider ? { provider: exec.provider } : {}),
        ...(exec.model ? { model: exec.model } : {}),
        ...(exec.reasoning ? { reasoning: exec.reasoning } : {}),
      }
      const runtimes = resolved.map(({ index, spec, preset }) => (
        startTask(spec, index, exec, depth, inherit, system, preset)
      ))

      if (mode === 'async') {
        let set = pending.get(exec.sessionId)
        if (!set) {
          set = new Set()
          pending.set(exec.sessionId, set)
        }
        for (const runtime of runtimes) set.add(runtime)
        // 完成后仍留在 pending 里，等父级收尾时统一取走结果；提前清掉会导致结果丢失。
        void Promise.allSettled(runtimes.map((runtime) => runtime.promise)).then((results) => {
          exec.stream?.('subagent/batch-end', {
            callId: exec.callId,
            ok: results.every((result) => result.status === 'fulfilled' && result.value.ok),
          })
        })
        return success(
          `已启动 ${runtimes.length} 个后台子任务；父级收尾时会等待它们的结果再结束。`,
          {
            subagentBatch: runtimes.map((runtime, index) => ({
              index,
              label: runtime.label,
              sessionId: runtime.sessionId,
              ...(runtime.agent ? { agent: runtime.agent } : {}),
              status: 'running',
            })),
          },
        )
      }

      const outcomes = await Promise.all(runtimes.map((runtime) => runtime.promise))
      exec.stream?.('subagent/batch-end', {
        callId: exec.callId,
        ok: outcomes.every((item) => item.ok),
      })
      const okCount = outcomes.filter((item) => item.ok).length
      return success(formatOutcomes(outcomes), {
        subagentBatch: outcomes.map((outcome) => ({
          index: outcome.index,
          label: outcome.label,
          sessionId: outcome.sessionId,
          ...(outcome.agent ? { agent: outcome.agent } : {}),
          ok: outcome.ok,
          stopReason: outcome.stopReason,
          ...(outcome.usage ? { usage: outcome.usage } : {}),
        })),
        okCount,
        total: outcomes.length,
      })
    },
  }))

  ctx.effect(() => tools.register<Record<string, unknown>>({
    name: 'subagent_cancel',
    description: '取消当前会话里仍在后台运行的子任务。只影响 async 模式启动、尚未结束的子任务。',
    parameters: {
      ids: {
        type: 'array',
        description: '要取消的子任务会话 id；省略时按 labels/all 选择',
        items: { type: 'string' },
      },
      labels: {
        type: 'array',
        description: '要取消的子任务标签',
        items: { type: 'string' },
      },
      all: { type: 'boolean', description: '取消当前会话的全部后台子任务' },
    },
    execute(args, exec) {
      const set = pending.get(exec.sessionId)
      if (!set || set.size === 0) return success('当前没有在后台运行的子任务')
      const ids = Array.isArray(args.ids) ? args.ids.filter((id): id is string => typeof id === 'string') : []
      const labels = Array.isArray(args.labels)
        ? args.labels.filter((label): label is string => typeof label === 'string')
        : []
      const all = args.all === true
      const targets = [...set].filter((runtime): boolean => (
        all
        || ids.includes(runtime.sessionId)
        || labels.includes(runtime.label)
      ))
      if (targets.length === 0) return success('没有匹配到的后台子任务')
      for (const runtime of targets) runtime.controller.abort()
      return success(`已取消 ${targets.length} 个后台子任务`, {
        cancelled: targets.map((runtime) => ({
          index: runtime.index,
          label: runtime.label,
          sessionId: runtime.sessionId,
        })),
      })
    },
  }))

  /**
   * 父级收尾屏障：父级准备结束时，只要有后台子任务还在跑就先处理它们。
   * 默认等待并注入结果，让父级再跑一轮整合；onIdle=cancel 时直接取消。
   */
  ctx.effect(() => hooks.beforeFinish?.({
    name: 'subagent',
    order: 100,
    async beforeFinish(input): Promise<LlmMessage[] | void> {
      const set = pending.get(input.sessionId)
      if (!set || set.size === 0) return
      const runtimes = [...set]
      if (onIdle === 'cancel') {
        for (const runtime of runtimes) runtime.controller.abort()
      }
      const outcomes = await Promise.all(runtimes.map((runtime) => runtime.promise))
      const current = pending.get(input.sessionId)
      if (current) {
        for (const runtime of runtimes) current.delete(runtime)
        if (current.size === 0) pending.delete(input.sessionId)
      }
      const prefix = onIdle === 'cancel'
        ? '[子代理] 父级收尾，下列后台子任务已取消：'
        : '[子代理] 父级收尾前，后台子任务已全部结束：'
      return [{
        role: 'user',
        content: `${prefix}\n${formatOutcomes(outcomes)}`,
        source: { kind: 'subagent-results' },
      }]
    },
  }))
}

interface TaskDefaults {
  cwd: string
  maxIterations: number
  timeoutMs: number
  tools?: string[]
}

function normalizeTask(
  value: unknown,
  index: number,
  defaults: TaskDefaults,
): TaskSpec | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const item = value as TaskInput
  const prompt = typeof item.prompt === 'string' ? item.prompt.trim() : ''
  if (!prompt) return undefined
  const label = typeof item.label === 'string' && item.label.trim()
    ? item.label.trim()
    : `任务 ${index + 1}`
  const tools = stringList(item.tools) ?? defaults.tools
  const agent = trimmed(item.agent)
  return {
    prompt,
    label,
    cwd: typeof item.cwd === 'string' && item.cwd.trim() ? item.cwd.trim() : defaults.cwd,
    ...(agent ? { agent } : {}),
    ...(tools && tools.length > 0 ? { tools } : {}),
    ...(typeof item.provider === 'string' && item.provider ? { provider: item.provider } : {}),
    ...(typeof item.model === 'string' && item.model ? { model: item.model } : {}),
    ...(typeof item.reasoning === 'string' && item.reasoning ? { reasoning: item.reasoning } : {}),
    maxIterations: positiveInt(item.maxIterations) ?? defaults.maxIterations,
    timeoutMs: nonNegativeInt(item.timeoutMs) ?? defaults.timeoutMs,
  }
}

/** 把预置智能体清单写进委派指引，让模型知道有哪些固定身份可选。 */
function renderAgentCatalog(agents: readonly AgentPreset[]): string {
  if (agents.length === 0) return ''
  const lines = [
    '可用的预置智能体（每套是固定的身份与工具边界；任务属于其中某个的职责时，优先把整段工作交给它）：',
  ]
  for (const agent of agents) {
    const name = agent.name && agent.name !== agent.id ? `（${agent.name}）` : ''
    const description = agent.description ? `：${agent.description}` : ''
    const tools = agent.tools && agent.tools.length > 0 ? `（可用工具: ${agent.tools.join(', ')}）` : ''
    lines.push(`- ${agent.id}${name}${description}${tools}`)
  }
  lines.push(
    '选择规则：任务职责与某个智能体匹配时，直接调用 subagent 并在任务的 agent 字段填它的 id，'
      + '同时写清目标、范围、证据要求和停止条件；即使任务只有一个问题，也优先委派，主代理只负责整合结果。'
      + '任务与所有智能体都不匹配时 agent 留空，由主代理直接处理；不要在 prompt 里临时扮演某个智能体。',
  )
  return lines.join('\n')
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

function trimmed(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.trunc(value)
    : undefined
}

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined
}

function clipText(text: string, limit: number): string {
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}\n…（已截断 ${text.length - limit} 字）`
}

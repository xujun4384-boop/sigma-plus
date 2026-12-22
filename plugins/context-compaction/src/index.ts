import {
  SESSION_EVENT,
  errorMessage,
  replayMessages,
  type CompactionHook,
  type Context,
  type JsonSchema,
  type LlmMessage,
  type LlmRouter,
  type LlmToolSpec,
  type LoopHooks,
  type PluginRpcRegistry,
  type RequestProjectionHook,
  type SessionStore,
  type ToolRegistry,
} from '@sigma-plus/core'
import { buildContextAnchor } from './anchor.ts'
import { createTokenMeter, type TokenMeter } from './tokens.ts'
import {
  bodyMessages,
  countOrphanToolResults,
  foldedMessages,
  repairToolPairing,
  selectKeepCount,
} from './window.ts'
import { pruneToolResults, projectWithPrune, type PruneConfig } from './pruner.ts'
import {
  DEFAULT_MAX_SUMMARY_CHARS,
  SUMMARY_INSTRUCTION,
  clampTranscript,
  countSections,
  renderTranscript,
  resolveSummaryCharLimit,
  summarize,
  type SummarizeConfig,
} from './summarizer.ts'

/**
 * 上下文压缩：把超预算的历史折叠成「结构化 checkpoint + 最近若干条」。
 *
 * 四层协作（都在插件范围内，不改 core）：
 * 1) tokenMeter —— 统一的预算/占用判断；
 * 2) 请求投影钩子 —— 接近窗口时先剪工具结果（只影响本次请求，日志不动）；
 * 3) 压缩钩子 —— 仍然超阈值时生成摘要并折叠历史（由 loop 落盘为 compaction 事件）；
 * 4) /compact 命令 —— 用户手动触发同一套压缩（RPC 操作）。
 */

export interface CompactionConfig extends PruneConfig, SummarizeConfig {
  /** 估算用量超过预算的这个比例就压缩。 */
  thresholdRatio?: number
  /** 尾部保留内容约占预算的比例。 */
  retainRatio?: number
  /** 给输出与安全留的余量。 */
  reserveTokens?: number
  /** 传给摘要模型的原文上限（字符）。 */
  maxTranscriptChars?: number
  /** 关闭自动压缩（只留 /compact 手动触发）。 */
  auto?: boolean
  /** 关闭剪枝。 */
  prune?: boolean
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    thresholdRatio: {
      type: 'number',
      minimum: 0.1,
      maximum: 1,
      default: 0.8,
      description: '估算用量超过预算的这个比例就压缩',
    },
    retainRatio: {
      type: 'number',
      minimum: 0,
      maximum: 0.8,
      default: 0.16,
      description: '尾部保留内容约占预算的比例',
    },
    reserveTokens: {
      type: 'integer',
      minimum: 0,
      default: 2048,
      description: '计算预算时给输出与安全留的余量',
    },
    maxTranscriptChars: {
      type: 'integer',
      minimum: 0,
      default: 0,
      description: '送给摘要模型的原文上限（字符）；0 表示按摘要模型窗口自适应（默认），仅在确实超出窗口时才省略中段',
    },
    maxSummaryChars: {
      type: 'integer',
      minimum: 200,
      default: DEFAULT_MAX_SUMMARY_CHARS,
      description: '摘要本身的字符上限；超过视为失败（默认 12000，小窗口模型会按预算自动收紧）',
    },
    auto: {
      type: 'boolean',
      default: true,
      description: '是否允许自动压缩；关掉后只有 /compact 会压缩',
    },
    prune: {
      type: 'boolean',
      default: true,
      description: '是否在超阈值时先剪工具结果',
    },
    pruneThresholdRatio: {
      type: 'number',
      minimum: 0.1,
      maximum: 1,
      default: 0.6,
      description: '先剪工具结果的触发比例',
    },
    toolResultMaxChars: {
      type: 'integer',
      minimum: 100,
      default: 8000,
      description: '单条工具结果保留的字符上限',
    },
    toolResultHeadChars: {
      type: 'integer',
      minimum: 0,
      default: 4800,
      description: '剪工具结果时保留的开头字符数',
    },
    toolResultTailChars: {
      type: 'integer',
      minimum: 0,
      default: 1600,
      description: '剪工具结果时保留的结尾字符数',
    },
    reusePrefix: {
      type: 'boolean',
      default: true,
      description: '摘要请求复用主请求的 system 与 tools 前缀以命中提示缓存',
    },
    minSections: {
      type: 'integer',
      minimum: 0,
      default: 0,
      description: '摘要至少包含的段落数（0 表示不校验格式，只要摘要有效且变短）',
    },
  },
}

export const inject = ['llm', 'loop-hooks', 'rpc', 'session']

export function apply(ctx: Context, config: CompactionConfig): void {
  const hooks = ctx.require<LoopHooks>('loop-hooks')
  const llm = ctx.require<LlmRouter>('llm')
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  const sessions = ctx.require<SessionStore>('session')
  const meter = createTokenMeter({ reserveTokens: config.reserveTokens ?? 2048 })

  // 自动压缩：只有配置允许时才挂。
  if (config.auto !== false) {
    ctx.effect(() => hooks.compact(createCompactionHook(llm, config, meter)))
  }

  // 请求投影：超阈值时先剪工具结果（日志不动，只影响本次请求）。
  if (config.prune !== false) {
    ctx.effect(() => hooks.projectRequest(createPruneHook(meter, config)))
  }

  // /compact：用户手动触发压缩。
  ctx.effect(() => rpc.register<{ sessionId?: string }, ManualCompactionResult>(ctx, 'compact', {
    description: '手动压缩当前会话：把历史折叠成结构化 checkpoint',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        sessionId: { type: 'string' },
      },
    } as JsonSchema,
    execute: async (payload) => manualCompact({
      llm,
      meter,
      sessions,
      tools: ctx.get<ToolRegistry>('tools')?.toLlmTools() ?? [],
      config,
      sessionId: typeof payload?.sessionId === 'string' ? payload.sessionId : '',
      selection: ctx.get<LlmSelectionServiceLike>('llm-selection')?.get() ?? null,
    }),
  }))
}

// ── 自动压缩钩子 ──

export function createCompactionHook(
  llm: LlmRouter,
  config: CompactionConfig = {},
  meter: TokenMeter = createTokenMeter({ reserveTokens: config.reserveTokens ?? 2048 }),
): CompactionHook {
  const threshold = config.thresholdRatio ?? 0.8
  const retain = config.retainRatio ?? 0.16

  return {
    name: 'context-compaction',
    async compact(input) {
      const budget = meter.budget(input.model)
      if (budget === undefined || budget <= 0) return

      const estimated = meter.measure(input.messages, input.tools)
      if (estimated <= budget * threshold) return

      const keepCount = selectKeepCount(input.messages, Math.floor(budget * retain))
      const folded = foldedMessages(input.messages, keepCount)
      if (folded.length < 2) return

      // 摘要前先剪工具结果：折叠区里的巨长工具输出没必要原样喂给摘要模型。
      const clamped = config.prune === false
        ? folded
        : pruneToolResults(folded, config).messages
      const transcript = renderTranscript(clamped)
      const foldedChars = transcript.length

      try {
        const summary = await summarize({
          llm,
          provider: input.provider,
          model: input.model,
          transcript,
          system: input.messages.filter((message) => message.role === 'system'),
          tools: input.tools,
          config: {
            ...(config.maxTranscriptChars === undefined ? {} : { maxTranscriptChars: config.maxTranscriptChars }),
            ...(config.reusePrefix === undefined ? {} : { reusePrefix: config.reusePrefix }),
          },
        })
        const summaryConfig = {
          ...config,
          maxSummaryChars: resolveSummaryCharLimit(config.maxSummaryChars, budget),
        }
        const checked = checkCompaction(summary, foldedChars, keepCount, input.messages, summaryConfig)
        if (!checked.ok) {
          input.logger.warn(`上下文压缩放弃（${checked.reason}）`)
          return undefined
        }
        const baseSummary = checked.summary ?? summary
        const anchor = buildContextAnchor(folded, input.cwd)
        return {
          summary: anchor ? `${baseSummary}\n\n${anchor}` : baseSummary,
          keepCount,
        }
      } catch (error) {
        // 压缩失败不该让这一轮失败：下一轮还会再试，最坏情况只是继续膨胀。
        input.logger.warn(`上下文压缩失败，本轮继续: ${errorMessage(error)}`)
        return undefined
      }
    },
  }
}

// ── 请求投影：先剪工具结果 ──

export function createPruneHook(
  meter: TokenMeter,
  config: CompactionConfig = {},
): RequestProjectionHook {
  return {
    name: 'context-compaction:prune',
    order: 10,
    project(input) {
      const budget = meter.budget(input.model)
      const outcome = projectWithPrune(input.messages, input.tools, meter, budget, config)
      if (!outcome) return
      return { messages: outcome.messages }
    },
  }
}

// ── 手动压缩（/compact） ──

interface LlmSelectionServiceLike {
  get(): { provider: string; model: string; reasoning?: string } | null
}

export interface ManualCompactionResult {
  ok: boolean
  /** 折叠掉的消息条数。 */
  dropped?: number
  /** 保留的尾部条数。 */
  keepCount?: number
  /** 压缩前后的估算 token。 */
  beforeTokens?: number
  afterTokens?: number
  /** 失败或无需压缩时的说明。 */
  reason?: string
}

/**
 * 手动压缩：读会话日志 → 回放消息 → 折叠成摘要 → 追加 compaction 事件。
 *
 * 关键点：写进去的是 compaction 事件（不是消息），回放时 replayMessages
 * 会用与 loop 完全相同的 applyCompaction 重建，所以「模型可见 ⟺ 已记录」仍然成立。
 */
export async function manualCompact(input: {
  llm: LlmRouter
  meter: TokenMeter
  sessions: SessionStore
  tools: readonly LlmToolSpec[]
  config: CompactionConfig
  sessionId: string
  /** 全局模型选择；普通会话优先使用它，管家 / App / builder 会话仍用自身配置。 */
  selection?: { provider: string; model: string; reasoning?: string } | null
}): Promise<ManualCompactionResult> {
  const { llm, meter, sessions, tools, config, sessionId } = input
  if (!sessionId) return { ok: false, reason: '缺少会话 id' }

  const events = await sessions.read(sessionId)
  const messages = replayMessages(events)
  const body = bodyMessages(messages)
  if (body.length < 2) return { ok: false, reason: '没有可压缩的历史' }

  // 模型解析：普通会话跟随全局选择；管家 / App / builder 等显式配置的会话沿用会话 meta。
  const meta = events.find((event) => event.type === SESSION_EVENT.meta)?.data as
    | { provider?: string; model?: string; cwd?: string }
    | undefined
  const configured = sessionId.startsWith('app-')
    || sessionId.startsWith('builder-')
    || sessionId.startsWith('supervisor')
  const route = !configured && input.selection
    ? { provider: input.selection.provider, model: input.selection.model }
    : {
      ...(typeof meta?.provider === 'string' ? { provider: meta.provider } : {}),
      ...(typeof meta?.model === 'string' ? { model: meta.model } : {}),
    }
  const resolved = llm.resolve(route)

  const budget = meter.budget(resolved.model)
  if (budget === undefined) return { ok: false, reason: '模型未声明上下文窗口，无法判断预算' }

  const beforeTokens = meter.measure(messages, tools)
  const retain = config.retainRatio ?? 0.16
  const keepCount = selectKeepCount(messages, Math.floor(budget * retain))
  const folded = foldedMessages(messages, keepCount)
  if (folded.length < 2) return { ok: false, reason: '可折叠的历史太少' }

  const clamped = config.prune === false ? folded : pruneToolResults(folded, config).messages
  const transcript = renderTranscript(clamped)
  const foldedChars = transcript.length

  let summary: string
  try {
    summary = await summarize({
      llm,
      provider: resolved.adapter.id,
      model: resolved.model,
      transcript,
      system: messages.filter((message) => message.role === 'system'),
      tools,
      config: {
        ...(config.maxTranscriptChars === undefined ? {} : { maxTranscriptChars: config.maxTranscriptChars }),
        ...(config.reusePrefix === undefined ? {} : { reusePrefix: config.reusePrefix }),
      },
    })
  } catch (error) {
    return { ok: false, reason: `摘要失败: ${errorMessage(error)}` }
  }

  const summaryConfig = {
    ...config,
    maxSummaryChars: resolveSummaryCharLimit(config.maxSummaryChars, budget),
  }
  const checked = checkCompaction(summary, foldedChars, keepCount, messages, summaryConfig)
  if (!checked.ok) return { ok: false, reason: checked.reason }

  const baseSummary = checked.summary ?? summary
  const anchor = buildContextAnchor(folded, typeof meta?.cwd === 'string' ? meta.cwd : '')
  const finalSummary = anchor ? `${baseSummary}\n\n${anchor}` : baseSummary

  const handle = await sessions.open(sessionId)
  try {
    // 与 loop 的自动压缩同一口径：折叠掉的正文条数 = 正文总数 − 保留的尾部条数。
    const dropped = Math.max(0, body.length - keepCount)
    await handle.append(SESSION_EVENT.compaction, {
      summary: finalSummary,
      keepCount,
      dropped,
      hook: 'context-compaction:manual',
    })
  } finally {
    await handle.dispose()
  }

  const after = replayMessages(await sessions.read(sessionId))
  return {
    ok: true,
    keepCount,
    dropped: Math.max(0, body.length - keepCount),
    beforeTokens,
    afterTokens: meter.measure(after, tools),
  }
}

// ── 校验：把「摘要结果是否可信」收在一处 ──

interface CompactionCheck {
  ok: boolean
  summary?: string
  reason?: string
}

/**
 * 压缩结果的体检：
 * 1) shrink —— 摘要必须比被折叠原文短一截；
 * 2) 段落 —— 至少出现若干段结构化 checkpoint 标题；
 * 3) 配对 —— 折叠后的列表不能有悬空的工具结果。
 */
export function checkCompaction(
  summary: string,
  foldedChars: number,
  keepCount: number,
  messages: readonly LlmMessage[],
  config: CompactionConfig = {},
): CompactionCheck {
  const text = summary.trim()
  if (!text) return { ok: false, reason: '摘要为空' }

  const maxSummaryChars = config.maxSummaryChars ?? DEFAULT_MAX_SUMMARY_CHARS
  if (text.length > maxSummaryChars) {
    return { ok: false, reason: `摘要过长（${text.length} > ${maxSummaryChars}）` }
  }
  if (foldedChars > 0 && text.length >= foldedChars) {
    return { ok: false, reason: `摘要没有变短（${text.length} ≥ ${foldedChars}）` }
  }

  const minSections = config.minSections ?? 0
  const sections = countSections(text)
  if (sections < minSections) {
    return { ok: false, reason: `摘要缺少段落（${sections} < ${minSections}）` }
  }

  // 折叠后的形状：system + 摘要 + 尾部 keepCount 条（头部悬空工具结果会被修掉）。
  const system = messages.filter((message) => message.role === 'system')
  const body = bodyMessages(messages)
  const keep = Math.max(0, Math.min(Math.trunc(keepCount), body.length))
  const tail = repairToolPairing(keep > 0 ? body.slice(body.length - keep) : [])
  const orphans = countOrphanToolResults(tail)
  if (orphans > 0) {
    return { ok: false, reason: `保留窗口有 ${orphans} 条悬空工具结果` }
  }

  // 摘要消息本身由 core 的 compactionMessage 拼装；这里只校验正文。
  if (system.length === 0 && tail.length === 0) {
    return { ok: false, reason: '压缩后没有剩余内容' }
  }

  return { ok: true, summary: text }
}

export { SUMMARY_INSTRUCTION, clampTranscript }
export type { LlmMessage, LlmToolSpec }

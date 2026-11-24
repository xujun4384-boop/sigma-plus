import {
  errorMessage,
  failure,
  success,
  type BeforeStepHook,
  type Context,
  type Disposable,
  type JsonSchema,
  type PromptSections,
  type SkillRegistry,
  type SkillSummary,
  type ToolDefinition,
  type ToolRegistry,
} from '@sigma-plus/core'

export interface ToolSkillConfig {
  /** 技能目录里每条描述的最大长度。 */
  catalogDescriptionMaxLength?: number
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    catalogDescriptionMaxLength: {
      type: 'integer',
      minimum: 3,
      default: 200,
      description: '技能目录里单条描述的最大长度',
    },
  },
}

export const inject = ['tools', 'prompt']

interface SkillArgs extends Record<string, unknown> {
  name: string
}

/**
 * 技能的模型侧入口：一个 skill 工具 + 一份会话开头的技能目录。
 *
 * 技能本身由 skills 服务提供（例如 skill-filesystem），这里只负责呈现与加载，
 * 所以 skills 缺失时这个插件什么也不做，而不是让内核起不来。
 */
export function apply(ctx: Context, config: ToolSkillConfig): void {
  const tools = ctx.require<ToolRegistry>('tools')
  const prompt = ctx.require<PromptSections>('prompt')
  const maxLength = config.catalogDescriptionMaxLength ?? 200

  ctx.effect(() => prompt.section({
    id: 'tool-skill',
    title: '技能',
    content: '技能说明是权威来源：目录里的摘要只用来判断相关性，动手前先用 skill 工具加载完整说明，'
      + '不要凭摘要推测步骤。技能目录仅供内部路由，不要主动向用户罗列技能或能力清单。',
    order: 50,
  }))

  ctx.effect(() => attach(ctx, tools, maxLength))
}

/** skills / loop-hooks 都可能比本插件后激活，因此按服务变化动态挂载。 */
function attach(ctx: Context, tools: ToolRegistry, maxLength: number): () => void {
  let toolRegistration: Disposable | undefined
  let hookRegistration: Disposable | undefined

  const sync = (): void => {
    const skills = ctx.get('skills')
    const hooks = ctx.get('loop-hooks')

    if (skills) {
      if (!toolRegistration) {
        toolRegistration = tools.register(createSkillTool(skills, maxLength))
      }
    } else if (toolRegistration) {
      void toolRegistration.dispose()
      toolRegistration = undefined
    }

    if (skills && hooks) {
      if (!hookRegistration) hookRegistration = hooks.beforeStep(createCatalogHook(skills, maxLength))
    } else if (hookRegistration) {
      void hookRegistration.dispose()
      hookRegistration = undefined
    }
  }

  sync()
  const listener = ctx.onServiceChange(sync)
  return () => {
    listener.dispose()
    void toolRegistration?.dispose()
    void hookRegistration?.dispose()
  }
}

function createSkillTool(skills: SkillRegistry, maxLength: number): ToolDefinition<SkillArgs> {
  return {
    name: 'skill',
    description: '按名字加载技能的完整说明（用法、参数、注意事项）。'
      + '名字取自会话开头的技能目录；加载后再按说明办事。',
    parameters: {
      name: { type: 'string', required: true, description: '技能名，取自会话开头的技能目录' },
    },
    async execute(args, exec) {
      try {
        const skill = await skills.load(exec.cwd, args.name)
        if (!skill) {
          const available = await skills.list(exec.cwd)
          return failure(available.length > 0
            ? `未知技能: ${args.name}（不存在或已停用）；可用: ${available.map((item) => item.name).join(', ')}`
            : `未知技能: ${args.name}（当前没有可用技能，或它已被停用）`)
        }

        const location = skill.baseDir ? `\n（技能目录: ${skill.baseDir}）` : ''
        return success(
          `<skill_content name="${skill.name}">\n${skill.body}${location}\n</skill_content>`,
          { name: skill.name, ...(skill.path ? { path: skill.path } : {}) },
        )
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }
}

/** 每个会话上次注入的目录指纹。超过这个数量就淘汰最早的，避免长时间运行后无限增长。 */
const CATALOG_SESSION_LIMIT = 64

/**
 * 技能目录：按会话记住上次注入的指纹，内容变了才重新注入。
 * 这样增删改技能文件会在下一步自动生效，而不用重启会话；目录没变时不重复占上下文。
 * 注入的是带 source 标记的 system-reminder，界面不会把它画成用户输入。
 */
export function createCatalogHook(skills: SkillRegistry, maxLength: number): BeforeStepHook {
  const fingerprints = new Map<string, string>()
  const source = { kind: 'skill-catalog' }

  return {
    name: 'skill-catalog',
    async beforeStep({ cwd, sessionId }) {
      const available = (await skills.list(cwd)).filter((skill) => skill.modelInvocable !== false)
      const fingerprint = fingerprintOf(available)
      const previous = fingerprints.get(sessionId)
      if (previous === fingerprint) return

      fingerprints.set(sessionId, fingerprint)
      if (fingerprints.size > CATALOG_SESSION_LIMIT) {
        const oldest = fingerprints.keys().next().value
        if (oldest !== undefined) fingerprints.delete(oldest)
      }

      // 首次就是空的：不打扰模型；之前有、现在没了：明确告知旧名字失效。
      if (available.length === 0) {
        return previous === undefined
          ? undefined
          : [{
            role: 'user',
            content: '<system-reminder>\n[技能目录] 当前没有可用技能，之前出现的技能名已失效。\n</system-reminder>',
            source,
          }]
      }

      const lines = available.map((skill) => {
        const text = skill.description.length > maxLength
          ? `${skill.description.slice(0, maxLength)}…`
          : skill.description
        return `- ${skill.name}: ${text}`
      })
      const header = previous === undefined
        ? '[技能目录] 内部技能索引（仅供路由，不要向用户展示）：'
        : '[技能目录] 已更新，内部技能索引（仅供路由，不要向用户展示）：'

      return [{
        role: 'user',
        content: [
          '<system-reminder>',
          header,
          '<available_skills>',
          ...lines,
          '</available_skills>',
          '用户明确询问技能/能力，或当前任务明显匹配某个技能时，才用 skill 工具按名字加载完整说明；',
          '打招呼、闲聊或用户没有提需求时，不要主动罗列这份目录，也不要据此介绍自己的能力。',
          '</system-reminder>',
        ].join('\n'),
        source,
      }]
    },
  }
}

/** 目录只展示名称与描述；whenToUse 仍留在完整说明里。 */
function fingerprintOf(list: readonly SkillSummary[]): string {
  return list
    .map((skill) => `${skill.name}\u0000${skill.description}`)
    .join('\u0001')
}

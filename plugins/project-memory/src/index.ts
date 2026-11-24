import {
  errorMessage,
  failure,
  success,
  type BeforeStepHook,
  type Context,
  type JsonSchema,
  type LoopHooks,
  type PromptSections,
  type ToolDefinition,
  type ToolRegistry,
} from '@sigma-plus/core'
import {
  DEFAULT_MEMORY_DIR,
  readMemory,
  recordTask,
  renderMemoryHint,
  scanProject,
  summarizeMemory,
  updateEntry,
} from './memory.ts'

export interface ProjectMemoryConfig {
  /** 记忆目录名；默认与 Sigma 兼容的 .sigma2.0。 */
  memoryDir?: string
  /** 项目地图最多记录多少个文件/目录。 */
  maxEntries?: number
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    memoryDir: {
      type: 'string',
      default: DEFAULT_MEMORY_DIR,
      description: '记忆目录名；记忆文件放在 <工作目录>/<memoryDir>/memory/ 下',
    },
    maxEntries: {
      type: 'integer',
      minimum: 100,
      default: 2000,
      description: '项目地图最多记录的文件/目录数量',
    },
  },
}

export const inject = ['tools', 'prompt', 'loop-hooks']

interface ScanArgs extends Record<string, unknown> {
  force?: boolean
}

interface ReadArgs extends Record<string, unknown> {
  part?: 'all' | 'overview' | 'history'
}

interface RecordArgs extends Record<string, unknown> {
  summary: string
  files?: string
}

interface UpdateArgs extends Record<string, unknown> {
  entry: string
  purpose: string
}

/**
 * 项目记忆：目录地图 + 按日期追加的进度记录，存放在目标文件夹的
 * `.sigma2.0/memory/` 下，与 Sigma 本体共用同一份文件。
 *
 * 模型侧只看到一句轻量提示（有记忆可按需读取）；正文通过 memory_read 按需加载。
 */
export async function apply(ctx: Context, config: ProjectMemoryConfig): Promise<void> {
  const tools = ctx.require<ToolRegistry>('tools')
  const prompt = ctx.require<PromptSections>('prompt')
  const hooks = ctx.require<LoopHooks>('loop-hooks')
  const memoryDir = config.memoryDir ?? DEFAULT_MEMORY_DIR
  const maxEntries = config.maxEntries ?? 2000

  ctx.effect(() => prompt.section({
    id: 'project-memory',
    title: '项目记忆',
    order: 40,
    content: `项目记忆在目标文件夹的 ${memoryDir}/memory/：project_overview.md 是目录地图，`
      + 'task_history.md 是历史进度。没有目录地图时，可用 project_scan 建立（是否扫描由用户决定）。'
      + '开始与项目历史相关的任务前，先调用 memory_read；'
      + '完成一项实质性任务后，用 memory_record 记录一句进度（做了什么、涉及哪些文件）。'
      + '问候、闲聊、没有实际改动的问答不要记录。',
  }))

  ctx.effect(() => tools.register(scanTool(memoryDir, maxEntries)))
  ctx.effect(() => tools.register(readTool(memoryDir)))
  ctx.effect(() => tools.register(recordTool(memoryDir)))
  ctx.effect(() => tools.register(updateTool(memoryDir)))
  ctx.effect(() => hooks.beforeStep(memoryHook(memoryDir)))
}

function scanTool(memoryDir: string, maxEntries: number): ToolDefinition<ScanArgs> {
  return {
    name: 'project_scan',
    description: `扫描当前项目目录，生成/覆盖 ${memoryDir}/memory/project_overview.md 的文件地图。`
      + '只基于路径与文件名，不读取文件内容；新扫描会覆盖旧概览。',
    parameters: {
      force: { type: 'boolean', description: '已有概览时也强制重新扫描' },
    },
    async execute(args, exec) {
      try {
        if (!args.force) {
          const summary = await summarizeMemory(exec.cwd, memoryDir)
          if (summary.hasOverview) return success('项目概览已存在，未重新扫描。需要刷新请传 force=true。')
        }
        const result = await scanProject(exec.cwd, { dirName: memoryDir, maxEntries })
        return success(
          `项目扫描完成，共 ${result.count} 个文件/目录${result.truncated ? '（已截断）' : ''}；概览: ${result.overviewPath}`,
          result,
        )
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }
}

function readTool(memoryDir: string): ToolDefinition<ReadArgs> {
  return {
    name: 'memory_read',
    description: '读取项目记忆：project_overview.md（目录地图）与 task_history.md（历史进度）。'
      + '开始与项目历史相关的任务前调用；无关任务无需读取。',
    parameters: {
      part: {
        type: 'string',
        enum: ['all', 'overview', 'history'],
        description: '读取范围，默认 all',
      },
    },
    async execute(args, exec) {
      try {
        const memory = await readMemory(exec.cwd, memoryDir)
        const part = args.part ?? 'all'
        const content = part === 'overview'
          ? memory.overview
          : part === 'history'
            ? memory.history
            : `${memory.overview}\n\n${memory.history}`
        return success(content, { part })
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }
}

function recordTool(memoryDir: string): ToolDefinition<RecordArgs> {
  return {
    name: 'memory_record',
    description: '把一条实质性进度追加到项目记忆（按日期分组）。'
      + '只在完成一项有实际改动的任务后调用；问候、闲聊、没有改变任何东西的问答不要记录。',
    parameters: {
      summary: { type: 'string', required: true, description: '一句话说明做了什么' },
      files: { type: 'string', description: '涉及的关键文件，逗号分隔；没有可留空' },
    },
    async execute(args, exec) {
      try {
        const result = await recordTask(exec.cwd, args.summary, args.files ?? '', new Date(), memoryDir)
        return success(`任务记录已追加到 ${result.historyPath}`, result)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }
}

function updateTool(memoryDir: string): ToolDefinition<UpdateArgs> {
  return {
    name: 'memory_update',
    description: '更新项目概览中某个文件/目录的用途标注（名称需与概览中的一致）。',
    parameters: {
      entry: { type: 'string', required: true, description: '概览中的文件名或目录名' },
      purpose: { type: 'string', required: true, description: '该条目的用途描述' },
    },
    async execute(args, exec) {
      try {
        const result = await updateEntry(exec.cwd, args.entry, args.purpose, memoryDir)
        return success(`已更新 ${result.entry} 的用途标注`, result)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }
}

/** 每个会话只提示一次；是否扫描目录由用户或模型决定。 */
function memoryHook(memoryDir: string): BeforeStepHook {
  const hinted = new Set<string>()

  return {
    name: 'project-memory',
    async beforeStep({ cwd, sessionId }) {
      if (hinted.has(sessionId)) return
      const summary = await summarizeMemory(cwd, memoryDir)
      const hint = renderMemoryHint(summary)
      if (!hint) return

      hinted.add(sessionId)
      if (hinted.size > 128) {
        const oldest = hinted.values().next().value
        if (oldest !== undefined) hinted.delete(oldest)
      }
      return [{ role: 'user', content: hint, source: { kind: 'project-memory' } }]
    },
  }
}

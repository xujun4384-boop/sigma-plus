import {
  failure,
  success,
  type Context,
  type JsonSchema,
  type LlmMessage,
  type LoopHooks,
  type PluginRpcRegistry,
  type ToolExecutionContext,
  type ToolParameter,
  type ToolRegistry,
  type ToolResult,
} from '@sigma-plus/core'
import { AppHost } from './app-host.ts'
import type { AppRuntimeConfig } from './types.ts'

const BUILDER_TOOLS = [
  // 只读文件工具：用于查看用户附加的本地文件/文件夹。
  // 不包含 write/edit/shell，写操作仍然只能走 App 自己的工具。
  'read',
  'glob',
  'grep',
  'app_list',
  'app_get',
  'app_create',
  'app_write',
  'app_read',
  'app_list_files',
  'app_start',
  'app_stop',
  'app_reload',
  'app_command',
  'app_state',
  'app_events',
  'app_logs',
  'app_reports',
  'app_operator_history',
  'app_operator_lint',
  'app_delete',
  'app_capabilities',
  'skill',
  'ask_user_question',
]

export async function apply(ctx: Context, config: Record<string, unknown>): Promise<void> {
  const host = new AppHost(ctx, config as AppRuntimeConfig)
  await host.start()
  ctx.effect(() => () => host.dispose())
  ctx.provide('apps', host)
  registerTools(ctx, host)
  registerRpc(ctx, host)
  registerSessionHook(ctx, host)
}

function registerTools(ctx: Context, host: AppHost): void {
  const tools = ctx.require<ToolRegistry>('tools')

  const register = <Args extends Record<string, unknown>>(
    name: string,
    description: string,
    parameters: Record<string, ToolParameter>,
    execute: (args: Args, exec: ToolExecutionContext) => Promise<ToolResult> | ToolResult,
  ): void => {
    ctx.effect(() => tools.register<Args>({ name, description, parameters, execute }))
  }

  register<Record<string, never>>(
    'app_list',
    '列出所有 App 及其运行状态、最近报告与待处理事件数量。',
    {},
    () => {
      const apps = host.list()
      return success(JSON.stringify(apps, null, 2), apps)
    },
  )

  register<Record<string, never>>(
    'app_capabilities',
    '列出当前平台注册的所有工具（名称与说明），用于 App 作者确认可调用的工具/MCP。',
    {},
    () => {
      const capabilities = tools.list().map((tool) => ({
        name: tool.name,
        description: tool.description,
      }))
      return success(JSON.stringify(capabilities, null, 2), capabilities)
    },
  )

  register<{ appId: string }>(
    'app_get',
    '查看一个 App 的清单、状态、最近事件、日志与报告。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
    },
    async ({ appId }) => {
      const detail = await host.detail(appId)
      return success(JSON.stringify(detail, null, 2), detail)
    },
  )

  register<{ appId: string }>(
    'app_start',
    '启动或重启一个 App 进程。App 是一个没有 LLM 的确定性程序。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
    },
    async ({ appId }) => {
      const summary = await host.startApp(appId)
      return success(JSON.stringify(summary, null, 2), summary)
    },
  )

  register<{ appId: string }>(
    'app_stop',
    '停止一个 App 进程。已排队的事件不会丢失，下次启动后仍可处理。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
    },
    async ({ appId }) => {
      const summary = await host.stopApp(appId)
      return success(JSON.stringify(summary, null, 2), summary)
    },
  )

  register<{ appId: string }>(
    'app_reload',
    '重新读取 app.json 并重启 App。修改清单或代码后调用。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
    },
    async ({ appId }) => {
      const summary = await host.reloadApp(appId)
      return success(JSON.stringify(summary, null, 2), summary)
    },
  )

  register<{ appId: string; command: string; args?: Record<string, unknown> }>(
    'app_command',
    '向 App 发送清单里声明的命令，并返回 App 的执行结果。参数是否合法由 App 的 inputSchema 决定。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
      command: { type: 'string', required: true, description: 'app.json 中 commands 声明的命令名' },
      args: { type: 'object', additionalProperties: true, description: '命令参数' },
    },
    async ({ appId, command, args }, exec) => {
      // 只有 App Operator 会话需要人工确认；CLI Manager 在做开发验证，直接执行。
      const result = await host.command(appId, command, isRecord(args) ? args : {}, {
        requireConfirmation: exec.sessionId.startsWith('app-'),
      })
      return result.ok
        ? success(JSON.stringify(result, null, 2), result)
        : failure(result.error ?? 'App 命令执行失败')
    },
  )

  register<{ appId: string }>(
    'app_state',
    '读取 App 当前状态快照。宿主会在唤醒时自动附带快照，这个工具用于需要最新值时主动读取。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
    },
    async ({ appId }) => {
      const state = await host.state(appId)
      if (!state) return success('（暂无状态快照）')
      return success(JSON.stringify(state, null, 2), state)
    },
  )

  register<{ appId: string; limit?: number }>(
    'app_events',
    '读取 App 的事件流水，最近的在前。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
      limit: { type: 'integer', description: '最多返回多少条，默认 50' },
    },
    async ({ appId, limit }) => {
      const events = await host.events(appId, typeof limit === 'number' ? limit : 50)
      return success(JSON.stringify(events, null, 2), events)
    },
  )

  register<{ appId: string; limit?: number }>(
    'app_logs',
    '读取 App 的日志尾部，包含 stdout、stderr 与结构化日志。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
      limit: { type: 'integer', description: '最多返回多少行，默认 80' },
    },
    async ({ appId, limit }) => {
      const logs = await host.logs(appId, typeof limit === 'number' ? limit : 80)
      return success(logs.join('\n') || '（暂无日志）', logs)
    },
  )

  register<{ appId: string; limit?: number }>(
    'app_reports',
    '读取 App 专属会话最近产生的分析报告。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
      limit: { type: 'integer', description: '最多返回多少条，默认 20' },
    },
    async ({ appId, limit }) => {
      const reports = await host.reports(appId, typeof limit === 'number' ? limit : 20)
      return success(JSON.stringify(reports, null, 2), reports)
    },
  )

  register<{ appId: string; limit?: number }>(
    'app_operator_history',
    '读取 App Operator 的真实对话记录（用户消息、助手回复、工具调用与结果），用于按真实对话迭代提示词。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
      limit: { type: 'integer', description: '最多返回多少条消息，默认 40' },
    },
    async ({ appId, limit }) => {
      const history = await host.operatorHistory(appId, typeof limit === 'number' ? limit : 40)
      return success(JSON.stringify(history, null, 2), history)
    },
  )

  register<{ appId: string }>(
    'app_operator_lint',
    '静态检查 App 的 Operator 就绪度：会话提示词、命令描述、参数元数据、确认标记与必需工具。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
    },
    async ({ appId }) => {
      const result = await host.operatorLint(appId)
      return success(JSON.stringify(result, null, 2), result)
    },
  )

  register<{ id: string; name: string; description?: string; template?: string }>(
    'app_create',
    '创建一个新的 App 骨架（app.json、index.mjs、session.md、sigma-app.mjs）。App 是一个由你编写的确定性程序，没有 LLM。',
    {
      id: { type: 'string', required: true, description: 'App id，小写字母/数字/连字符' },
      name: { type: 'string', required: true, description: 'App 显示名' },
      description: { type: 'string', description: 'App 说明' },
      template: { type: 'string', enum: ['basic'], description: '骨架模板，目前只有 basic' },
    },
    async (args, exec) => {
      const summary = await host.createApp({
        id: String(args.id),
        name: String(args.name),
        ...(args.description ? { description: String(args.description) } : {}),
        ...(args.template ? { template: String(args.template) } : {}),
        ...(exec.provider ? { provider: exec.provider } : {}),
        ...(exec.model ? { model: exec.model } : {}),
        ...(exec.reasoning ? { reasoning: exec.reasoning } : {}),
        sessionId: exec.sessionId,
      })
      return success(JSON.stringify(summary, null, 2), summary)
    },
  )

  register<{ appId: string; path: string; content: string }>(
    'app_write',
    '在 App 数据目录内写入或覆盖一个文本文件。路径必须是相对路径，不能越出 App 目录。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
      path: { type: 'string', required: true, description: '相对 App 目录的文件路径' },
      content: { type: 'string', required: true, description: '文件内容' },
    },
    async ({ appId, path, content }) => {
      const result = await host.writeFile(appId, path, content)
      return success(`已写入 ${result.path}`, result)
    },
  )

  register<{ appId: string; path: string }>(
    'app_read',
    '读取 App 数据目录内的一个文本文件。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
      path: { type: 'string', required: true, description: '相对 App 目录的文件路径' },
    },
    async ({ appId, path }) => {
      const result = await host.readFile(appId, path)
      return success(result.content, result)
    },
  )

  register<{ appId: string }>(
    'app_list_files',
    '列出 App 数据目录内的文件。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
    },
    async ({ appId }) => {
      const files = await host.listFiles(appId)
      return success(files.join('\n') || '（目录为空）', files)
    },
  )

  register<{ appId: string }>(
    'app_delete',
    '删除一个 App：停止进程并删除它的数据目录。不可恢复。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
    },
    async ({ appId }) => {
      await host.deleteApp(appId)
      return success(`已删除 App: ${appId}`)
    },
  )

  register<{ appId: string; type: string; payload?: unknown; dedupeKey?: string }>(
    'app_wake',
    '手动向 App 投递一个事件并唤醒它的专属会话。主要用于调试或补发事件。',
    {
      appId: { type: 'string', required: true, description: 'App id' },
      type: { type: 'string', required: true, description: '事件类型' },
      payload: { type: 'object', additionalProperties: true, description: '事件负载' },
      dedupeKey: { type: 'string', description: '去重键；相同键只处理一次' },
    },
    async ({ appId, type, payload, dedupeKey }) => {
      const result = await host.wake(appId, {
        appId,
        type,
        payload: payload ?? null,
        ...(dedupeKey ? { dedupeKey: String(dedupeKey) } : {}),
      })
      return result.ok
        ? success(JSON.stringify(result, null, 2), result)
        : failure(result.error ?? '唤醒失败')
    },
  )
}

function registerRpc(ctx: Context, host: AppHost): void {
  const rpc = ctx.require<PluginRpcRegistry>('rpc')

  const register = (
    name: string,
    description: string,
    inputSchema: JsonSchema | undefined,
    execute: (payload: Record<string, unknown>) => Promise<unknown> | unknown,
  ): void => {
    ctx.effect(() => rpc.register(ctx, name, {
      description,
      ...(inputSchema ? { inputSchema } : {}),
      execute,
    }))
  }

  register('list', '列出所有 App', undefined, () => host.list())

  register('builder_open', '打开或创建 CLI Manager 会话', {
    type: 'object',
    additionalProperties: false,
    properties: {
      appId: { type: 'string' },
      draftId: { type: 'string' },
    },
  }, async (payload) => host.builderOpen({
    ...(typeof payload.appId === 'string' && payload.appId ? { appId: payload.appId } : {}),
    ...(typeof payload.draftId === 'string' && payload.draftId ? { draftId: payload.draftId } : {}),
  }))

  register('operator_open', '打开 App Operator：确保专属会话存在并返回历史消息', {
    type: 'object',
    required: ['appId'],
    additionalProperties: false,
    properties: {
      appId: { type: 'string' },
      route: { type: 'object', additionalProperties: true },
    },
  }, async (payload) => host.operatorOpen(
    String(payload.appId),
    routeOf(payload.route),
  ))

  register('operator_send', '向 App Operator 发送一条用户消息', {
    type: 'object',
    required: ['appId', 'message'],
    additionalProperties: false,
    properties: {
      appId: { type: 'string' },
      message: { type: 'string' },
      route: { type: 'object', additionalProperties: true },
    },
  }, async (payload) => host.operatorSend(
    String(payload.appId),
    String(payload.message ?? ''),
    routeOf(payload.route),
  ))

  register('operator_poll', '读取 App Operator 基线之后的流式片段', {
    type: 'object',
    required: ['appId'],
    additionalProperties: false,
    properties: {
      appId: { type: 'string' },
      after: { type: 'integer', minimum: 0 },
    },
  }, async (payload) => host.operatorPoll(
    String(payload.appId),
    typeof payload.after === 'number' ? payload.after : 0,
  ))

  register('operator_cancel', '中止 App Operator 当前正在生成的回复', {
    type: 'object',
    required: ['appId'],
    additionalProperties: false,
    properties: { appId: { type: 'string' } },
  }, async (payload) => host.operatorCancel(String(payload.appId)))

  register('operator_confirm', '确认或取消 Operator 的危险命令', {
    type: 'object',
    required: ['appId', 'confirmationId', 'allow'],
    additionalProperties: false,
    properties: {
      appId: { type: 'string' },
      confirmationId: { type: 'string' },
      allow: { type: 'boolean' },
    },
  }, async (payload) => host.operatorConfirm(
    String(payload.appId),
    String(payload.confirmationId ?? ''),
    payload.allow === true,
  ))

  register('get', '查看 App 详情', {
    type: 'object',
    required: ['appId'],
    additionalProperties: false,
    properties: { appId: { type: 'string' } },
  }, async (payload) => host.detail(String(payload.appId)))

  register('start', '启动 App', {
    type: 'object',
    required: ['appId'],
    additionalProperties: false,
    properties: { appId: { type: 'string' } },
  }, async (payload) => host.startApp(String(payload.appId)))

  register('stop', '停止 App', {
    type: 'object',
    required: ['appId'],
    additionalProperties: false,
    properties: { appId: { type: 'string' } },
  }, async (payload) => host.stopApp(String(payload.appId)))

  register('reload', '重新加载并重启 App', {
    type: 'object',
    required: ['appId'],
    additionalProperties: false,
    properties: { appId: { type: 'string' } },
  }, async (payload) => host.reloadApp(String(payload.appId)))

  register('set_autostart', '设置 App 是否随 Plus 启动', {
    type: 'object',
    required: ['appId', 'autostart'],
    additionalProperties: false,
    properties: {
      appId: { type: 'string' },
      autostart: { type: 'boolean' },
    },
  }, async (payload) => host.setAutostart(String(payload.appId), payload.autostart === true))

  register('set_operator_model', '设置 App Operator 使用的模型（写回 app.json 的 session，留空表示跟随全局模型）', {
    type: 'object',
    required: ['appId'],
    additionalProperties: false,
    properties: {
      appId: { type: 'string' },
      provider: { type: 'string' },
      model: { type: 'string' },
      reasoning: { type: 'string' },
    },
  }, async (payload) => host.setOperatorModel(String(payload.appId), {
    ...(typeof payload.provider === 'string' ? { provider: payload.provider } : {}),
    ...(typeof payload.model === 'string' ? { model: payload.model } : {}),
    ...(typeof payload.reasoning === 'string' ? { reasoning: payload.reasoning } : {}),
  }))

  register('command', '向 App 发送命令', {
    type: 'object',
    required: ['appId', 'command'],
    additionalProperties: false,
    properties: {
      appId: { type: 'string' },
      command: { type: 'string' },
      args: { type: 'object', additionalProperties: true },
    },
  }, async (payload) => host.command(
    String(payload.appId),
    String(payload.command),
    isRecord(payload.args) ? payload.args : {},
  ))

  register('logs', '读取 App 日志', {
    type: 'object',
    required: ['appId'],
    additionalProperties: false,
    properties: {
      appId: { type: 'string' },
      limit: { type: 'integer', minimum: 1, maximum: 500 },
    },
  }, async (payload) => host.logs(String(payload.appId), typeof payload.limit === 'number' ? payload.limit : 80))

  register('events', '读取 App 事件', {
    type: 'object',
    required: ['appId'],
    additionalProperties: false,
    properties: {
      appId: { type: 'string' },
      limit: { type: 'integer', minimum: 1, maximum: 500 },
    },
  }, async (payload) => host.events(String(payload.appId), typeof payload.limit === 'number' ? payload.limit : 50))

  register('reports', '读取 App 报告', {
    type: 'object',
    required: ['appId'],
    additionalProperties: false,
    properties: {
      appId: { type: 'string' },
      limit: { type: 'integer', minimum: 1, maximum: 500 },
    },
  }, async (payload) => host.reports(String(payload.appId), typeof payload.limit === 'number' ? payload.limit : 20))
}

function registerSessionHook(ctx: Context, host: AppHost): void {
  const hooks = ctx.require<LoopHooks>('loop-hooks')
  ctx.effect(() => hooks.beforeTool({
    name: 'app-runtime',
    order: -100,
    beforeTool(input) {
      const builderId = host.builderSessionId(input.sessionId)
      if (builderId) {
        if (!BUILDER_TOOLS.includes(input.name)) {
          return { allow: false, reason: `CLI Manager 不允许调用工具 ${input.name}` }
        }
        return
      }
      const appId = host.appIdForSession(input.sessionId)
      if (appId && !host.sessionTools(appId).includes(input.name)) {
        return { allow: false, reason: `App 会话不允许调用工具 ${input.name}` }
      }
      if (appId && input.name === 'app_command' && host.asyncSubmitted(appId)) {
        return {
          allow: false,
          reason: '本轮已提交异步任务：请直接收尾，任务完成会通过事件唤醒你，不要在同一轮继续操作 App',
        }
      }
      return
    },
  }))
  ctx.effect(() => hooks.projectRequest({
    name: 'app-runtime',
    order: -100,
    async project(input) {
      const builderId = host.builderSessionId(input.sessionId)
      if (builderId) {
        const system: LlmMessage = {
          role: 'system',
          content: await host.buildBuilderSystem(builderId),
        }
        const allowed = new Set(BUILDER_TOOLS)
        return {
          messages: [system, ...input.messages.filter((message) => message.role !== 'system')],
          tools: input.tools.filter((tool) => allowed.has(tool.name)),
        }
      }
      const appId = host.appIdForSession(input.sessionId)
      if (!appId) return
      const system: LlmMessage = {
        role: 'system',
        content: await host.buildSystem(appId),
      }
      const allowed = new Set(host.sessionTools(appId))
      return {
        messages: [system, ...input.messages.filter((message) => message.role !== 'system')],
        tools: input.tools.filter((tool) => allowed.has(tool.name)),
      }
    },
  }))
  // 异步命令提交后，立刻提醒模型收尾，避免在同一轮里空转轮询。
  ctx.effect(() => hooks.afterTools({
    name: 'app-runtime',
    order: -100,
    afterTools(input) {
      const appId = host.appIdForSession(input.sessionId)
      if (!appId) return
      const messages: LlmMessage[] = []
      for (const outcome of input.outcomes) {
        if (outcome.name !== 'app_command' || !outcome.ok) continue
        const command = typeof outcome.arguments.command === 'string' ? outcome.arguments.command : ''
        if (!command || !host.isAsyncCommand(appId, command)) continue
        host.markAsyncSubmitted(appId)
        messages.push({
          role: 'user',
          content: [
            `[异步任务] app_command(${command}) 已提交成功。`,
            '现在请立即结束本轮：只向用户说明任务已提交和任务标识，不要再调用任何工具轮询状态。',
            '任务完成时 App 会通过事件唤醒你，届时再查询并汇报结果。',
          ].join(''),
          source: { kind: 'async-submitted' },
        })
      }
      return messages
    },
  }))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function routeOf(value: unknown): { provider?: string; model?: string; reasoning?: string } | undefined {
  if (!isRecord(value)) return undefined
  const route: { provider?: string; model?: string; reasoning?: string } = {}
  for (const key of ['provider', 'model', 'reasoning'] as const) {
    const item = value[key]
    if (typeof item === 'string' && item.trim() !== '') route[key] = item.trim()
  }
  return Object.keys(route).length > 0 ? route : undefined
}

import { fileURLToPath } from 'node:url'
import {
  toDisposable,
  type AgentPresetInput,
  type AgentPresetService,
  type Context,
  type KernelPaths,
  type PluginRpcRegistry,
} from '@sigma-plus/core'
import { normalizeAgentPresets } from './domain.ts'
import { AgentPresetStore } from './store.ts'

export const inject = ['rpc', 'paths']

/** 出厂默认定义：随代码走，用户文件不存在时才使用。 */
const DEFAULT_AGENTS = fileURLToPath(new URL('../agents.default.json', import.meta.url))

/**
 * 预置智能体：统一持有自定义身份、工具边界与模型覆盖。
 *
 * - 存储与消费分离：本插件只负责数据与接口，子代理等消费方通过服务读取；
 * - 写入是整份替换：设置页提交完整草稿，避免局部更新产生两份真相；
 * - 变更即通知：订阅者（如子代理的委派指引）无需重启即可刷新。
 */
export async function apply(ctx: Context): Promise<void> {
  const paths = ctx.require<KernelPaths>('paths')
  const rpc = ctx.require<PluginRpcRegistry>('rpc')

  const store = new AgentPresetStore(paths.homeDir, DEFAULT_AGENTS)
  await store.load(ctx.logger)

  const listeners = new Set<() => void>()
  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        ctx.logger.warn('智能体变更订阅者执行失败', error)
      }
    }
  }

  const service: AgentPresetService = {
    list: () => store.state.agents,
    get: (id) => store.state.agents.find((agent) => agent.id === id),
    defaultId: () => store.state.defaultAgent,
    async save(input: AgentPresetInput) {
      const { state, warnings } = normalizeAgentPresets(input)
      for (const message of warnings) ctx.logger.warn(message)
      await store.replace(state)
      notify()
      return store.state
    },
    onChange: (listener) => {
      listeners.add(listener)
      return toDisposable(() => {
        listeners.delete(listener)
      })
    },
  }
  ctx.provide('agent-presets', service)

  ctx.effect(() => rpc.register(ctx, 'state', {
    description: '读取预置智能体列表与默认智能体',
    execute: () => store.state,
  }))

  ctx.effect(() => rpc.register(ctx, 'save', {
    description: '整份保存预置智能体列表（设置页提交完整草稿）',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        agents: { type: 'array', description: '全部预置智能体；整份替换' },
        defaultAgent: { type: 'string', description: '默认智能体 id；省略表示不预设' },
      },
    },
    execute: (payload: AgentPresetInput | undefined) => service.save(payload ?? {}),
  }))
}

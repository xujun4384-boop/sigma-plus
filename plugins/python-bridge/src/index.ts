import type {
  Context,
  JsonSchema,
  RuntimeRegistry,
} from '@sigma-plus/core'
import { PythonRuntime, type PythonBridgeConfig } from './runtime.ts'

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    command: { type: 'string', default: 'python' },
    args: { type: 'array', items: { type: 'string' } },
    env: { type: 'object', additionalProperties: { type: 'string' } },
    sdkPath: { type: 'string' },
    timeoutMs: { type: 'integer', minimum: 1000, default: 120000 },
    initTimeoutMs: { type: 'integer', minimum: 1000, default: 60000 },
  },
}

export const inject = ['runtimes']

/** 把 python 运行时注册进内核；之后所有 runtime=python 的插件由它加载。 */
export function apply(ctx: Context, config: PythonBridgeConfig): void {
  const runtimes = ctx.require<RuntimeRegistry>('runtimes')
  const runtime = new PythonRuntime(config, ctx.logger.child('python'))
  ctx.effect(() => runtimes.register(runtime))
}

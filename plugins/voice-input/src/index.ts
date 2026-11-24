import type { Context, PluginRpcRegistry } from '@sigma-plus/core'

/**
 * 语音输入的能力边界。
 *
 * 平台相关的识别实现（Windows SAPI、macOS Speech、云端模型）作为独立插件注册到这里；
 * 界面只依赖 `voice-input` 这一组稳定的 RPC，不关心底层平台。
 */
export interface VoiceProvider {
  /** 稳定标识，用于状态展示与排查。 */
  readonly id: string
  /** 适用平台；省略表示通用。 */
  readonly platform?: string
  /** 开始录音识别；已在进行时应直接返回。 */
  start(): Promise<void>
  /** 结束录音并返回累计识别文本。 */
  stop(): Promise<{ text: string }>
  /** 放弃本次录音，不返回文本。 */
  cancel(): Promise<void>
  /** 当前是否正在录音。 */
  status(): { recording: boolean }
  /** 实时快照：已确认文本、临时结果与可直接展示的预览。 */
  snapshot?(): {
    recording: boolean
    final: string
    partial: string
    preview: string
    preparing?: boolean
    progress?: number
    error?: string
  }
}

export interface VoiceInputService {
  /** 注册一个平台后端；返回的 disposable 撤销注册。 */
  registerProvider(provider: VoiceProvider): () => void
  /** 当前选中的后端（优先匹配当前平台）。 */
  provider(): VoiceProvider | undefined
}

/** 后端插件按同样的结构实现；只在类型层面依赖，不加载本插件的运行时代码。 */
export function apply(ctx: Context): void {
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  const providers: VoiceProvider[] = []

  const pick = (): VoiceProvider | undefined => {
    const platform = process.platform
    return providers.find((item) => item.platform === platform)
      ?? providers.find((item) => item.platform === undefined)
      ?? providers[0]
  }

  const service: VoiceInputService = {
    registerProvider(provider) {
      if (!provider.id) throw new Error('语音后端必须有 id')
      providers.push(provider)
      return () => {
        const index = providers.indexOf(provider)
        if (index >= 0) providers.splice(index, 1)
      }
    },
    provider: pick,
  }

  ctx.provide('voice-input', service)

  const requireProvider = (): VoiceProvider => {
    const provider = pick()
    if (!provider) throw new Error('当前平台没有可用的语音识别后端，请安装对应平台的语音插件')
    return provider
  }

  ctx.effect(() => rpc.register(ctx, 'start', {
    description: '开始语音识别；已在进行时保持原状态',
    execute: async () => {
      const provider = requireProvider()
      await provider.start()
      return { recording: true, provider: provider.id }
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'stop', {
    description: '结束录音并返回识别文本',
    execute: async () => {
      const provider = requireProvider()
      const result = await provider.stop()
      return { text: result.text ?? '', provider: provider.id }
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'cancel', {
    description: '放弃本次录音',
    execute: async () => {
      const provider = pick()
      if (provider) await provider.cancel()
      return { recording: false }
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'status', {
    description: '查询当前录音状态',
    execute: () => {
      const provider = pick()
      return provider
        ? { recording: provider.status().recording, provider: provider.id }
        : { recording: false }
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'poll', {
    description: '读取实时识别快照：已确认文本、临时结果与预览',
    execute: () => {
      const provider = pick()
      if (!provider) return { recording: false, text: '', partial: '', preview: '' }
      const snapshot = provider.snapshot?.()
      if (!snapshot) {
        return { recording: provider.status().recording, text: '', partial: '', preview: '' }
      }
      return {
        recording: snapshot.recording,
        text: snapshot.final,
        partial: snapshot.partial,
        preview: snapshot.preview,
        ...(snapshot.preparing === undefined ? {} : { preparing: snapshot.preparing }),
        ...(snapshot.progress === undefined ? {} : { progress: snapshot.progress }),
        ...(snapshot.error === undefined ? {} : { error: snapshot.error }),
      }
    },
  }))
}

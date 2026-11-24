import type { BeforeStepHook, Context, LoopHooks, PromptSections } from '@sigma-plus/core'

/**
 * 工作区服务：主工作目录 + 用户额外添加的目录。
 * 宿主负责持久化与选择目录；工具插件按执行时读取 extras()，所以增删目录不需要重启内核。
 */
export interface WorkspaceRuntime {
  root(): string
  extras(): string[]
  roots(): string[]
  setRoot(root: string): void
  setExtras(dirs: string[]): void
}

export const inject: string[] = []

export function apply(ctx: Context): void {
  let root = process.cwd()
  let extras: string[] = []

  ctx.provide<WorkspaceRuntime>('workspace', {
    root: () => root,
    extras: () => [...extras],
    roots: () => [root, ...extras],
    setRoot(next: string) {
      root = next
    },
    setExtras(next: string[]) {
      extras = [...next]
    },
  })

  // loop-hooks 可能比本插件后激活：按服务变化动态挂载。
  let registration: { dispose(): void } | undefined
  const sync = (): void => {
    const hooks = ctx.get<LoopHooks>('loop-hooks')
    if (!hooks) {
      registration?.dispose()
      registration = undefined
      return
    }
    if (!registration) registration = hooks.beforeStep(createExtraHook(() => extras))
  }
  sync()
  const listener = ctx.onServiceChange(sync)
  ctx.effect(() => () => {
    listener.dispose()
    registration?.dispose()
  })

  // 让模型知道回复里的链接怎么给：外链走系统浏览器，项目文件走预览区。
  const prompt = ctx.get<PromptSections>('prompt')
  if (prompt) {
    const example = process.platform === 'win32'
      ? 'C:\\Users\\me\\project\\src\\main.ts'
      : '/home/me/project/src/main.ts'
    ctx.effect(() => prompt.section({
      id: 'workspace-links',
      order: 80,
      title: '引用文件与网址',
      content: [
        `提到工作区里的具体文件时，用 Markdown 链接给出绝对路径，例如 [main.ts](${example})；用户点击后会在预览区打开它。`,
        '引用外部资料时同样用 Markdown 链接并以 http/https 开头，例如 [文档](https://example.com/docs)；点击会用系统默认浏览器打开。',
      ].join('\n'),
    }))
  }
}

/** 附加目录变化时补一条隐藏提示，让模型知道可以用绝对路径读写哪些目录。 */
function createExtraHook(getExtras: () => string[]): BeforeStepHook {
  const fingerprints = new Map<string, string>()

  return {
    name: 'workspace-extras',
    beforeStep({ sessionId }) {
      const dirs = getExtras()
      const fingerprint = dirs.join('\u0000')
      const previous = fingerprints.get(sessionId)
      if (previous === fingerprint) return

      fingerprints.set(sessionId, fingerprint)
      if (fingerprints.size > 128) {
        const oldest = fingerprints.keys().next().value
        if (oldest !== undefined) fingerprints.delete(oldest)
      }

      if (dirs.length === 0) {
        if (previous === undefined || previous === '') return
        return [{
          role: 'user',
          content: '<system-reminder>\n[附加工作目录] 已清空，之前的附加目录不再属于工作区。\n</system-reminder>',
          source: { kind: 'workspace' },
        }]
      }

      return [{
        role: 'user',
        content: [
          '<system-reminder>',
          '[附加工作目录] 以下目录与主工作目录同属用户工作区，可用绝对路径读写：',
          ...dirs.map((dir) => `- ${dir}`),
          '</system-reminder>',
        ].join('\n'),
        source: { kind: 'workspace' },
      }]
    },
  }
}

import type { Context, PromptSections } from '@sigma-plus/core'

/**
 * 个人记忆的模型侧提示。
 *
 * MCP server 负责读文件，这里只负责告诉模型：本机有这份记忆、什么时候该读、
 * 以及隐私边界。与任务无关时不应读取或展示记忆。
 */
export function apply(ctx: Context): void {
  const prompt = ctx.require<PromptSections>('prompt')
  ctx.effect(() => prompt.section({
    id: 'client-memory',
    title: '个人记忆',
    order: 35,
    content: '本机 client_memory 保存了用户本人的结构化记忆（画像、经历、偏好、人物关系、目标、表达习惯）。'
      + '如果当前会话提供了 client_memory_overview / client_memory_read / client_memory_grep，可以通过它们只读访问；'
      + '当任务涉及用户本人，或回答需要贴合个人情况时，先调用 overview 看有哪些文件与章节，'
      + '再按需读取相关的一节；与任务无关时不要读取。'
      + '记忆属于隐私：回答中只使用与当前问题相关的事实，不要主动罗列无关隐私，'
      + '也不要说明内容来自记忆库。',
  }))
}

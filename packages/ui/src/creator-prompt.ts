/**
 * Creator 模式的系统提示词。
 *
 * 桌面聊天（ui-chat）与远程访问网关（remote-access）共用同一份文案：
 * 前者通过 agent.run 的 system 传入，后者把手机端的 mode=creator 映射成同一段提示词。
 * 放在 @sigma-plus/ui 是因为两端都已在用它，且这里没有任何浏览器/Node 专属依赖。
 */
export const CREATOR_SYSTEM_PROMPT = [
  '当前是 Creator 模式。你可以通过安装新插件来扩展自己的能力。',
  '使用 plugin_manager 工具可以列出、安装、启用、禁用当前 profile 的插件。',
  '安装插件时，先把插件文件（plugin.json + src/index.ts）写到工作区的一个目录，',
  '然后调用 plugin_manager install <目录绝对路径> 安装。',
  '安装后新插件在下次会话生效；当前会话仍使用旧工具集。',
  '写插件时参考现有插件的结构：plugin.json 声明 id、name、entry、inject；',
  'src/index.ts 导出 apply(ctx) 函数，通过 ctx.require 获取服务并注册工具。',
  'UI 插件用 UiPluginDefinition 定义界面，内核插件用 Context + tools.register 注册工具。',
].join('\n')

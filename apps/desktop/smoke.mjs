import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const cwd = fileURLToPath(new URL('.', import.meta.url))
const home = await mkdtemp(join(tmpdir(), 'sigma-smoke-'))
// smoke 的工作区就是这个临时目录：放一份 package.json 供文件树与预览使用。
await writeFile(join(home, 'package.json'), JSON.stringify({
  name: 'sigma-plus-smoke',
  version: '0.0.0',
}, null, 2), 'utf8')

/**
 * 市场安装器夹具：一份本地清单 + 一个本地插件目录。
 * 安装流程与真实市场一致（读清单 → 复制到用户插件目录 → 内核发现），只是不走网络。
 */
const marketSource = join(home, 'market', 'source')
await mkdir(marketSource, { recursive: true })
await writeFile(join(marketSource, 'plugin.json'), JSON.stringify({
  id: 'smoke-market',
  name: 'Smoke Market',
  version: '0.1.0',
  kind: 'tool',
  runtime: 'node',
  description: 'smoke 市场插件',
  entry: './index.ts',
  inject: ['tools', 'rpc'],
  permissions: ['service:tools', 'rpc:smoke-market:state'],
  ui: {
    panels: [
      { id: 'state', title: '状态', view: 'keyvalue', source: { operation: 'state' } },
    ],
  },
}, null, 2), 'utf8')
await writeFile(join(marketSource, 'index.ts'), [
  "export const inject = ['tools', 'rpc']",
  'export function apply(ctx) {',
  "  ctx.effect(() => ctx.require('tools').register({",
  "    name: 'market_echo',",
  "    description: 'market smoke tool',",
  '    parameters: {},',
  "    execute: () => ({ ok: true, content: 'market-ok' }),",
  '  }))',
  "  ctx.effect(() => ctx.require('rpc').register(ctx, 'state', { execute: () => ({ installed: true }) }))",
  '}',
  '',
].join('\n'), 'utf8')
await writeFile(join(home, 'market', 'catalog.json'), JSON.stringify({
  plugins: [
    {
      id: 'smoke-market',
      name: 'Smoke Market',
      version: '0.1.0',
      description: 'smoke 市场插件',
      source: { dir: 'source' },
    },
  ],
}, null, 2), 'utf8')
// 用户覆盖层：把市场插件指向本地夹具清单。
await writeFile(join(home, 'profile.json'), JSON.stringify({
  plugins: [
    { id: 'plugin-market', config: { sources: [join(home, 'market', 'catalog.json')] } },
    {
      // 第一轮额外读一个文件：工具行要能看出「读取」这个动作，而不只是文件类型。
      id: 'provider-mock',
      config: {
        turns: [
          {
            reasoning: '先用待办工具把任务拆开，再确认底座各环节都通了。',
            toolCalls: [
              {
                name: 'todo_write',
                arguments: {
                  todos: [
                    { content: '搭好内核骨架', status: 'completed' },
                    { content: '接入首个工具插件', status: 'in_progress' },
                    { content: '验证会话日志落盘', status: 'pending' },
                  ],
                },
              },
              { name: 'read', arguments: { file_path: 'package.json' } },
            ],
          },
          {
            text: '## 底座验证完成\n\n以下环节都已跑通：\n\n- 插件加载\n- 工具调用\n- 会话日志落盘\n\n```json\n{ "ok": true }\n```',
          },
          { text: '第二轮完成。' },
        ],
      },
    },
  ],
}, null, 2), 'utf8')
// 工作区监听默认关闭；fs-watch 用例需要它开启才能验证文件树跟随磁盘变化。
await writeFile(join(home, 'ui-state.json'), JSON.stringify({
  watchWorkspace: true,
}, null, 2), 'utf8')

// 会话搜索夹具：同一内核 home 下既有当前工作区，也有其他工作区。
const sessionDir = join(home, 'sessions')
const otherWorkspace = join(home, 'other-workspace')
await mkdir(sessionDir, { recursive: true })
await mkdir(otherWorkspace, { recursive: true })
async function sessionFixture(id, workspace, messages) {
  const lines = [
    { sessionId: id, type: 'session/meta', data: { id, cwd: workspace }, ts: '2026-01-01T00:00:00.000Z' },
    ...messages.map((message) => ({ sessionId: id, type: 'message', data: { message }, ts: '2026-01-01T00:01:00.000Z' })),
  ].map((event, seq) => JSON.stringify({ ...event, seq }))
  await writeFile(join(sessionDir, id + '.jsonl'), lines.join('\n') + '\n', 'utf8')
}
await sessionFixture('search-current', home, [
  { role: 'system', content: 'HiddenNeedle system' },
  { role: 'user', content: 'HiddenNeedle host', source: { kind: 'test' } },
  { role: 'user', content: '这是普通问题' },
  { role: 'assistant', content: [
    { type: 'reasoning', text: 'HiddenNeedle reasoning' },
    { type: 'text', text: 'Ｎｅｅｄｌｅ正文，过程旁白' },
    { type: 'toolCall', id: 'search-tool', name: 'read', arguments: '{"file_path":"HiddenNeedle.txt"}' },
  ] },
  { role: 'tool', toolCallId: 'search-tool', name: 'read', content: 'HiddenNeedle tool' },
  { role: 'assistant', content: '最终回答' },
])
await sessionFixture('search-global', otherWorkspace, [
  { role: 'user', content: '全局会话' },
  { role: 'assistant', content: '跨工作区 Needle正文 命中' },
])
for (let index = 0; index < 201; index += 1) {
  await sessionFixture('search-limit-' + index, otherWorkspace, [
    { role: 'user', content: '容量验证 ' + index },
  ])
}

const child = spawn(electron, ['.'], {
  cwd,
  env: {
    ...process.env,
    SIGMA_SMOKE: '1',
    SIGMA_PLUS_HOME: home,
    SIGMA_PLUS_WORKSPACE: home,
  },
  stdio: 'inherit',
})

child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`Electron 被信号终止: ${signal}`)
    process.exit(1)
  }
  process.exit(code ?? 1)
})

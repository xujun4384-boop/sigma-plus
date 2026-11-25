# Sigma Plus 项目总结

> 更新时间：2026-11-25
> 定位：从零重建的「万物皆为插件」agent 运行时。Node/TS 作宿主，插件可以同时是能力（工具 / 技能 / MCP）、界面（布局 / 面板 / 主题）、资产与服务；通过 Python 桥兼容原 Sigma 的技能；远程访问插件 + Android 客户端让手机成为同一套运行时的第二块屏。
> 约束：**不改 Sigma 本体**（`desktop\sigma Assist\sigma - 副本 - 副本`），所有新工作都在 `Sigma_Plus` 内完成；底座借鉴 Omega 中 dsh（deepseek-harness）的做法。
>
> 现状快照：7 个复用包 / 58 个插件 / 3 个应用（desktop、relay、android）/ 36 个市场技能 / 20 个本地 MCP server；`npm run typecheck` 通过，`npm test` 306 项全绿。

---

## 1. 目录与包

```
Sigma_Plus/
├── packages/                 # 复用型库（7 个）
│   ├── core/                 # 内核：上下文、插件加载、服务契约、LLM 契约与路由、会话
│   ├── agent-loop/           # 默认 loop（服务插件，提供 agent）
│   ├── jsonrpc-stdio/        # stdio JSON-RPC 传输（MCP 与 Python 桥共用）
│   ├── ui/                   # UI 契约：插槽 / 布局 / 面板 / 设置页 + 渲染器
│   ├── ui-bundler/           # UI 插件按需打包（esbuild）、壳 HTML
│   ├── ui-dev-server/        # 纯 Web 宿主（不开 Electron 调 UI）
│   └── cli/                  # headless 运行与工具列表
├── plugins/                  # 插件（58 个）
│   ├── 模型 provider          llm-openai / llm-anthropic / provider-mock
│   ├── MCP                   mcp-client / mcp-catalog
│   ├── Python 运行时          python-bridge / python-echo
│   ├── 工具能力               tool-fs / tool-shell / tool-skill / tool-subagent / tool-todo /
│   │                         tool-ask-user / terminal / schedule / workspace
│   ├── 执行安全               shell-guard（放行/拒绝/审批判定）/ sandbox-windows-acl（Windows 受限令牌，默认关闭）
│   ├── 上下文与记忆           context-budget / context-compaction / client-memory-prompt / project-memory
│   ├── 技能与市场             skill-filesystem / plugin-market
│   ├── 远程与语音             remote-access / voice-input / voice-local
│   ├── UI 布局                ui-layout-default / ui-layout-compact / ui-plugin-panels
│   ├── UI 面板                ui-chat / ui-sessions / ui-preview / ui-preview-welcome / ui-file-tree /
│   │                         ui-diff / ui-terminal / ui-todo / ui-subagent / ui-turn-stats /
│   │                         ui-turn-changes / ui-workspace-extra / ui-tools
│   ├── UI 设置页              ui-settings / ui-skills / ui-mcp / ui-market / ui-schedule /
│   │                         ui-project-memory / ui-remote-access
│   ├── UI 通用                ui-approval / ui-ask-user / ui-font / ui-window-controls / ui-voice-input
│   └── 早期骨架（未进 profile） ui-plugin-manager / ui-layout-inspector / ui-statusbar
├── apps/desktop/             # Electron 壳（无边框窗口、sigma:// 协议、IPC、smoke）
├── apps/relay/               # 公网中转（ws 隧道；RELAY_HOST_KEY / RELAY_PORT / RELAY_MAX_FRAME_MB）
├── apps/android/             # Android 手机端（Kotlin + Compose，com.sigma.plus.remote）
├── mcp/                      # 20 个可直接接入的本地 MCP server（office / playwright / 搜索 / 图像音视频 / 邮件 / 地图 …）
├── market/skills/            # 36 个技能（市场源）
├── python/sigma_plugin_sdk/  # Python 插件 SDK（握手、JSON-RPC 服务端、取消）
├── profiles/                 # 插件组合：base.json（内核能力）/ ui.json（界面）/ python.json
├── scripts/                  # pack-plugin.ts（插件打包）、import-skill.ts（技能导入）
└── docs/                     # 本文件等设计说明
```

## 2. 内核

- **Context**（`packages/core/src/context.ts`）：服务表 + 每插件独立撤销栈（`effect`），`provide/require/on/emit/child`。插件卸载只撤销自己注册的东西；`pluginId` 由内核在激活时写入，供「配置写回哪个插件」这类需求使用。
- **Kernel / Loader**（`loader.ts`）：读 profile + manifest，按 `inject` 拓扑激活；状态含 `pending/active/failed/disabled`；被禁用的插件仍出现在描述表里（设置页可重新启用）。
- **插件形态**：
  - 函数插件 `apply(ctx, config)`；
  - 服务插件 `export default class { static inject; static provides; static Config }`；
  - 外部 runtime 插件（`runtime: python|browser`）经 `RuntimeRegistry` 注册其工具。
  - `plugin.json` 里可声明 `ui`（通用视图，由 `ui-plugin-panels` 渲染），未写前端的插件也能出现在界面上。
- **插件来源（四条，按优先级叠加）**：
  1. `profiles/base.json`、`profiles/ui.json` —— 仓库内基线，随代码走；
  2. `<home>/plugins` —— 市场安装 / 手工放置的用户插件目录，内核 `discoverDirs` 与 UI 加载器 `extraDirs` **都会扫描**，不需要写进 profile；
  3. `<home>/profile.json` —— 内核插件的启停与配置覆盖；
  4. `<home>/ui-state.json` / `ui-plugins.json` —— 界面插件的启停与配置覆盖。
  ⇒ 判断某个插件「有没有加载」不能只看 profile，必须同时看 `<home>/plugins`。
- **核心服务**：`tools`、`session`、`credentials`、`events`、`runtimes`、`llm`（路由）、`rpc`、`approval`、`questions`、`guards`、`paths`、`configs`、`prompt`；`skills` 由技能发现插件提供，`workspace` 由 workspace 插件提供，`agent` 由 loop 插件提供，`voice-input` 由语音插件提供。受限插件要显式声明 `service:<name>` 才能取用敏感服务（tools / credentials / session / runtimes）。
- **会话**：JSONL 追加（`SessionStore`），事件 `message/turn-start/turn-end/tool-*/error`。不变式：**模型可见 ⟺ 已记录**；流式增量只走 `onDelta` 给 UI、不入日志。
- **配置**：JSON Schema 子集（`default`、`required`、`enum`、`minItems`、`additionalProperties`、`format`/`title`/`hidden` 等 UI 提示），`validateConfig / applyDefaults / deepMerge`。

## 3. LLM 接入

**契约**（`packages/core/src/llm.ts`）
- 内容块：`text / reasoning(+signature) / toolCall(原始 JSON 字符串)`；
- 消息：`system / user / assistant(blocks) / tool(toolCallId, name?, isError?)`；
- 流式块：`text / reasoning / signature / tool-call / usage / finish`；`LlmMessageAssembler` 还原成消息（max-tokens 时丢弃不完整工具调用）；
- 模型能力：`contextWindow / maxOutputTokens / inputModalities / reasoningEfforts / defaultReasoning`；
- 失败码：`NO_PROVIDER / MISSING_CREDENTIAL / AUTH / QUOTA / RATE_LIMIT / INVALID_REQUEST / UNSUPPORTED_REASONING_EFFORT / CONTEXT_WINDOW_EXCEEDED / SERVER / NETWORK / ABORTED`。
- `LlmRouter`：按 `provider + model` 选适配器；校验思考档位（不支持直接报错）；把适配器异常/取消归一成 `finish`；`registerPresets()` 收集各插件的预置服务目录。

**provider 插件**
- `llm-openai`：一份适配器覆盖所有 `chat/completions`。厂商差异走 `compat`（developer 角色、reasoning_content 回传、reasoning_effort/thinking 写法、tool 结果是否带 name、max_tokens 字段名、stream_options）。
- `llm-anthropic`：system 独立字段、tool_result 合并进 user 消息、thinking 块带签名回放（关闭思考时剥离）、`budget_tokens` 兜底。
- **模型级逐档参数**：`reasoningParams` 直接并入请求体（`{low:{reasoning_effort:"low"}, off:{thinking:{type:"disabled"}}}` 等），并有 `maxTokensField`、`reasoningHistoryField` 覆盖；因此 Kimi 的 `output_config`、MiniMax 的 `adaptive`、Claude 的预算都是数据驱动，加厂商不改代码。
- **地址拼接**：`endpointUrl(base, path)` —— 基址已带版本段（`/v1`、`/api/v3`、`/compatible-mode/v1`…）直接接路径，否则补 `/v1`。各家基址写法不统一，缺这一段就是 404。
- **凭据**：配置只存引用（`apiKeyEnv`/`apiKeyKey`），运行时经 `credentials` 解析；设置里填的 key 写入托管仓库（按引用名），适配器按 `key ?? env` 查。
- **上下文预算**：`estimateTokens`（ASCII≈4 字符/token，其它≈1 字符）+ `truncateToolResults`（只截断本次请求，日志保留完整）+ 超窗给出可操作错误。

**预设目录**（`presets.data.ts`，脚本合并两个来源）
- Sigma 本体 `model_presets.py`（PROVIDERS/FAMILIES/MODELS，逐档参数）；
- dsh 的 `@earendil-works/pi-ai` 目录（`dist/providers/data/*.json`）。
- 当前：9 家服务 / 56 个模型（OpenAI 兼容 7 家：Kimi Code、DeepSeek、火山方舟、OpenAI、智谱 GLM、小米 MiMo、通义千问；Anthropic 协议 2 家：Anthropic、MiniMax）。运行时实际启用哪几家由 `profile.json` 的 `routes` 决定，目前配了 DeepSeek、Kimi Code、MiniMax。

## 4. UI 层

- **契约**（`packages/ui/src/slots.ts`）：四类贡献 —— 插槽面板 `contributions`、布局 `layouts`、设置页 `settingsPages`、UI 插件 `apps`。`UiContext` 提供 `hasContributions(slot)`、`events`、`plugins` 管理 API、`ui`（主题/布局）、`addStyle`。
- **渲染器**：先渲染活动布局，再按 `[data-ui-slot]` 填充面板；`chrome:'none'` 直接注入；单插件异常隔离。
- **布局插件**：栏位类名 `pane-*` 避免与插件根类名冲突；只给有面板的插槽建栏位（关掉文件树后自动铺满）；拖拽条 `bindResizer` + 宽度钳制；各布局的面板宽度写回 `ui-state.json` 的 `layoutState`，切换布局互不覆盖。
- **聊天区**：流式增量渲染（文本 + 可折叠「思考过程」）、模型 / 思考档位下拉、工具调用行内展示；`ui-subagent` 把子代理的完整过程嵌在对应工具行里；`ui-turn-stats` 每轮结束显示耗时 / token / tok·s / 上下文占用；`ui-turn-changes` 列出本轮新增修改的文件与增删行数（点击进预览）；`ui-todo`、`ui-terminal` 在文件栏列任务清单与命令输出；`ui-voice-input` 在输入区提供语音按钮（后端由 `voice-local` 之类平台插件注册）。
- **交互弹层**：`ui-approval`（命令需要批准时确认，无应答按拒绝）、`ui-ask-user`（单选 / 多选 / 开放输入的问答表单），分别对接内核 `approval` / `questions` 服务。
- **左栏 / 预览**：会话列表（`ui-sessions`，点击继续）、定时任务（`ui-schedule`）、文件树 + 附加目录（`ui-file-tree` / `ui-workspace-extra`）、只读代码高亮预览（`ui-preview` + 无文件时的 `ui-preview-welcome` 动画）、改动对比（`ui-diff`）。
- **设置**：左上角三横线呼出左侧抽屉（`translateX`，Esc/遮罩关闭，DOM 跨渲染复用）。页签：通用 / 模型 / 插件 / 技能 / MCP / 市场 / 项目记忆 / 远程访问 / 自定义设置页。
- **模型页**：按 provider 插件自动分区（`kind=provider` 且配置含 `routes` 数组）；只显示服务摘要行（名称/id/地址/模型数 + 编辑/删除），增删改在居中的 720px 弹窗里完成。
  - 弹窗分「预设服务 / 自定义服务」：预设只选厂家下拉 + 一个 API Key（其余在折叠的高级设置里）；自定义才展开全部字段；编辑沿用同一形态。
  - 每个动作确认后立即写回配置并**热重载内核**，聊天模型下拉实时刷新（`llm/models-changed`）。
- **schema 表单**（`plugins/ui-settings/src/form.ts`）：递归渲染嵌套对象、对象数组（增删卡片）、基本类型数组、`additionalProperties` 键值对；`format: reasoning-efforts` 渲染档位多选（off/low/medium/high/max + 自定义），`format: reasoning-level` 从同级档位生成下拉。
- **MCP / 市场页**：`ui-mcp` 浏览目录、安装/移除 server、看连接状态、导入 `mcpServers` JSON；`ui-market` 浏览市场清单安装/卸载插件（`plugin-market` 下载到用户插件目录，内核自动发现）。
- **字号**：`ui-font` 只缩放界面，不动会话内容与代码。

## 5. 桌面壳

- 无边框窗口（最小化/最大化/关闭由 `ui-window-controls` 经 IPC 完成），关闭系统菜单。
- `sigma://app/` 自定义协议：按需 esbuild 打包 runtime 与插件；`preload` 用 `contextBridge` 暴露 `window.sigma`。
- 主要 IPC（前缀 `sigma:`）：
  - 界面：`ui-config`、`ui:list-plugins/set-enabled`、`ui:theme:get/set`、`ui:watch-workspace:get/set`、`ui:get-layout-state/set-layout-state/set-active-layout`、`plugin:invoke`；
  - 配置：`plugins:list/set-enabled/set-config`、`credentials:has/get/set/delete`、`llm:selection/set-selection/presets/list-models/reasoning-efforts/reasoning-effort:set`；
  - agent：`agent:run/cancel/active`、`agent:event/delta`、`approval:answer`、`question:pending/answer`；
  - 会话：`sessions:list/search/read/delete`；
  - 文件与工作区：`workspace:get/choose/extras:list/extras:add/extras:remove`、`fs:list/read/read-base64/get-url/write/create-file/mkdir/rename/delete/copy/move/convert-pptx`、`shell:show-item/open-path/open-external`、`clipboard:write`；
  - 工具与窗口：`tools:list/invoke`、`window:*`。
- 内核在插件配置变更后就地重建（`reloadKernel`），无需重启应用。

## 6. 远程访问（手机端）

**链路**：手机 App ↔ 公网中转 `apps/relay` ↔ 电脑端 `plugins/remote-access` 网关。网关默认只监听 `127.0.0.1:17890`，也可连 wss 中转（host 主动连 `/tunnel`，设备连 `/device?hostId=`，host 再开 `/channel?token=`）。中转单帧上限 32MB（`RELAY_MAX_FRAME_MB`）——大会话的 `sessions.read` 是一整帧回包，4MB 会被直接判死（1009）。

**配对与令牌**：电脑端生成一次性配对码 → 手机扫码/粘贴 `sigma-remote://pair?relay&host&code` → 换设备令牌（只存哈希，落在 `.sigma-plus/remote/state.json`）。支持设备吊销，吊销即断连。

**协议**（`plugins/remote-access/src/protocol.ts`）
- 帧：`hello / pair / rpc / ping` → `ready / rpcResult / pairResult / event / error / pong`。
- `ready.epoch` 标识宿主进程的事件流。宿主重启后事件 `seq` 从 1 重来，手机发现 epoch 变化就清零本地水位，否则新事件会被「seq <= lastSeq」当成重复全部丢掉。
- 事件 topic：`agent/event`、`agent/delta`、`agent/stream`、`agent/state`、`approval/request|settled`、`question/request|pending|settled`、`session/deleted`、`workspace/changed`。
- RPC：`status`、`pairing.*`、`models.list`、`sessions.list/read/delete`、`agent.run/cancel/active/subscribe`、`approvals.*`、`questions.*`、`workspace.state/select/addExtra/removeExtra`、`fs.list/browse`、`settings.data`。

**运行登记（AgentBridge，唯一事实来源）**：装饰 `agent.run`，把任意来源（桌面/手机）的事件同时转给两端；`runId` 由手机生成并被复用；`activeRuns()` 带 `streamingText/streamingReasoning` 快照用于断线恢复；同一会话互斥（`SESSION_BUSY`）；取消两端可用；手机关掉 App 不影响电脑继续跑。桌面通过 `agent.subscribe` 复用同一事件源，未装该插件时回退原有本地 IPC。

**桌面侧桥接**：工作区的读、写、目录浏览由桌面注入的 `workspace-bridge` 服务完成（插件本身不保存工作区状态）；工作区一变，桌面同时推给渲染进程（转成 UI 事件 `workspace/changed`，文件树/会话列表等自动刷新）和内核事件总线（插件再广播给手机）。

**桌面面板**：`ui-remote-access`（配对码二维码、设备列表、启停网关）不在仓库 profile 里，是通过市场装到 `<home>/plugins` 后由 UI 加载器的 `extraDirs` 加载的；网关本身由 `profile.json` 的 `remote-access.autoStart` 启动。

**手机 App**（`apps/android`，Jetpack Compose，minSdk 26 / targetSdk 35）
- 连接：OkHttp WebSocket；事件进单消费者 Channel，分发成功后才推进 `lastSeq`（断线重放不交错）；断线自动重连。
- 会话列表：状态图标（运行/完成/中断/失败，两端同一判定）；时间与「N 条消息」由电脑端计算（`updatedAtLabel`、对话消息数 = 用户输入 + 助手可见回复，不含工具结果与注入上下文）；右滑露出半宽删除按钮 → 点击 → 确认框，删除结果两端同步。
- 聊天：灰色用户气泡、SIGMA 头部 + 品牌图标、Markdown 渲染（落盘后 Markwon，流式期间用纯文本避免逐 token 重排闪烁）、过程区（思考/旁白/工具）默认展开且结束自动折叠、LLM 调用次数、尾部统计（时长 / token / tok/s / 上下文环）与 write/edit 改动行数；只有贴底时才自动跟随滚动。
- 导航：底部 任务 / 定时任务（占位）/ 设置 / 工作区 / 我的（占位）；会话页全屏，左→右滑返回，页面切换有双向滑动过渡，点空白收起键盘。
- 工作区：目标文件夹与附加目录和电脑端同一份状态；手机可逐级浏览电脑目录并切换/添加；只读文件树（懒加载、可展开）。
- 设置：外观三档（自动跟随系统 / 浅色 / 深色，深色配色对齐桌面 dark 变量）；技能、MCP 服务、内核工具只读展示（分别来自 `skill-filesystem/list`、`mcp-client/state`、内核 `tools` 服务）。
- 启动动画：逐帧复刻 `sigma_splash.html`（5.0s 组装动画 + 260ms 淡出），播放期间主界面已在后台完成连接；每个进程只播一次。
- 图标与名称：`sigma_icon_1024.png` 作为自适应图标（深色底 + 22% 内缩），应用名 **Sigma Plus**，回复头部使用同一 logo。

## 7. 运行状态文件（默认 `.sigma-plus/`，可用 `SIGMA_PLUS_HOME` 覆盖）

| 文件 | 内容 |
|---|---|
| `ui-state.json` | UI 插件启停、活动布局、布局宽度、`llmSelection {provider, model, reasoning}`、`reasoningByModel`、工作区与附加目录 |
| `ui-plugins.json` | 各 UI 插件自己的配置（如 `ui-font` 的缩放比例） |
| `profile.json` | 内核插件的启用覆盖与配置覆盖（三层合并的最后一层） |
| `plugins/` | 市场安装 / 手工放置的用户插件目录（内核与 UI 都会自动扫描；`remote-access`、语音三件套就在这里） |
| `credentials.json` | 托管凭据（设置里填的 API Key） |
| `sessions/*.jsonl` | 会话日志 |
| `schedule.json` | 定时任务 |
| `market-installed.json` | 已安装的市场条目 |
| `diff-snapshots/` | 每轮改动前的文件快照（供 `ui-diff` 比对） |
| `models/`、`runtimes/` | 本地模型与外部 runtime 的缓存目录 |
| `remote/state.json` | 远程访问：host 令牌、hostId、实际监听地址、已配对设备（只存令牌哈希）与中转状态 |
| `.env` | 环境变量形式的凭据（只读） |

## 8. 命令

```bash
npm run typecheck        # tsc 全量类型检查
npm test                 # node --test（内核/loop/UI/桌面/MCP/Python/provider/工具/技能/定时/语音/记忆）
npm run demo             # CLI 跑一次 agent（默认 mock provider）
npm run plugins          # 列出内核工具
npm run ui               # 纯 Web 宿主预览 UI
npm run desktop          # 启动 Electron
npm run desktop:smoke    # 端到端自检（真实鼠标事件 + 截图，临时 SIGMA_PLUS_HOME）
npm run pack:plugin -- <插件目录>     # 打包插件
npm run import:skill -- <技能目录>    # 导入技能

node --import tsx apps/relay/src/cli.ts   # 启动公网中转（需 RELAY_HOST_KEY）；本地可用 apps/relay/relay-local.cmd
cd apps/android && gradle assembleDebug    # 构建手机端 APK（JAVA_HOME 指向 JDK 21）
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

改了 `plugins/remote-access` 之后要把它同步到运行目录 `.sigma-plus/plugins/remote-access`（含 `plugin.json`），并执行 `apps/desktop` 的 `node build.mjs` 重打 main/preload，**重启桌面端**才生效。

`desktop:smoke` 覆盖：聊天（含思考块、模型下拉）、预览高亮、拖拽宽度、窗口控制、工具页、插件开关保持滚动、插件详情表单、模型页（预设添加/填 key/落盘/热重载/自定义/编辑/删除/选择持久化）、布局切换、关插件后栏位自适应、设置抽屉开关。

## 9. 踩过的坑（排查时先看这里）

1. **插件根类名与布局栏位同名** → 拖拽失效。布局统一用 `pane-*`。
2. **flex 高度链断裂** → 输入框「悬空」。容器全链路 `flex + min-height: 0`。
3. **抽屉 DOM 随面板重建** → 开关插件跳回顶部。抽屉挂在 body，模块级复用 + 滚动位置只在可滚动时记录。
4. **关闭按钮绑定旧闭包** → 点 × 无反应。关闭逻辑只读模块级状态，不看渲染代号。
5. **无边框窗口的拖拽区吞点击** → 顶栏 `-webkit-app-region: drag` 区域内的按钮收不到事件；弹窗与抽屉都要 `no-drag`。
6. **设置页重渲染竞态** → 旧闭包的异步绘制清空新内容。先取数据再动 DOM，用模块级序号保证只有最后一次生效。
7. **请求地址缺版本段** → MiniMax/Anthropic/DeepSeek 404。统一 `endpointUrl()`。
8. **配置写坏导致内核起不来** → 读取侧宽松：单条路由填错只跳过并打 warning；写入侧严格（schema 校验、`minItems`）。
9. **思考档位默认值语义** → 「默认」= 不注入参数；对 DeepSeek 这类 `off` 等于显式关闭的模型不能擅自默认成第一档。
10. **大会话打不开** → 中转单帧上限 4MB，超了通道直接 1009。改 32MB（`RELAY_MAX_FRAME_MB`），手机 ping 间隔 15s→60s。
11. **电脑端重启后手机收不到任何实时事件** → 宿主 `hub.seq` 从 1 重来，而手机本地 `lastSeq` 还是旧的上万，事件全被当重复丢掉。`ready` 带 `epoch`，变化即清零水位并清空旧积压。
12. **手机时间显示错** → 手机不要自己解析 ISO 换算时区，直接用宿主返回的 `updatedAtLabel`。
13. **运行中手机整页重载 / 只转圈** → 运行中不要 `openSession` 整页重读；读取期间事件先缓冲再按 seq 回放；`agent/delta` 以 runId 或 sessionId 任一匹配认领；`agent/state finished` 只在漏收 `turn/end` 时静默补读。
14. **流式整屏闪烁** → Markwon 逐 token 重排导致；流式阶段改用 Compose 文本，落盘后再做一次 Markdown；滚动用 `requestScrollToItem` 与内容长高同帧，且只在贴底时跟随。
15. **列表顶部一大片空白** → 外层首页 Scaffold 已处理系统栏，内层 Scaffold 默认又加一次、再叠 `statusBarsPadding()` 就成了三重。内层设 `contentWindowInsets = WindowInsets(0)`。
16. **右滑删除一划就弹确认** → 用 `SwipeToDismissBox` 只能整条划走；改成自定义位移，松手停在半宽删除按钮上，点按钮才弹确认。
17. **点文字收不起键盘** → 历史消息是 Markwon 的原生 TextView，会吃掉点击；在 Initial 阶段旁听指针事件（不消费）区分点击与滚动。
18. **改了插件源码却没生效** → 运行时读的是 `.sigma-plus/plugins/remote-access` 副本，且桌面 main/preload 是 esbuild 产物，两者都要同步并重启。

## 10. 已知限制 / 下一步候选

- **基线 / 本地安装的口径**：`remote-access`、`voice-input`、`voice-local`、`ui-voice-input`、`ui-remote-access` 都是市场安装到 `<home>/plugins` 才在线的，仓库 profile 里没有它们。换机器或清空 `.sigma-plus` 后不会自动出现，要重新装市场包；如果希望语音/远程成为出厂能力，才需要写进 `profiles/*.json`。
- **实现了但没被任何路径加载**：`client-memory-prompt`（仓库里有，profile 与 `<home>/plugins` 都没有）、`ui-todo`、`ui-workspace-extra`、`ui-plugin-manager`、`ui-layout-inspector`、`ui-statusbar`。
  - 后两个 UI 面板是被内置实现取代的旧版本：任务清单已内嵌在 `ui-chat`（`chat-todo`），附加目录已内嵌在 `ui-file-tree`。需要决定是删除，还是保留成可选面板并挂进 profile。
- **获取可用模型**：dsh 的「向端点拉 `/models` 再勾选」未实现。
- **默认模型写回**：聊天里选的是「本次/记忆」，还没提供「设为 agent-loop 默认」。
- **生成脚本入库**：`presets.data.ts` 仍由临时脚本生成，建议落成 `scripts/gen-presets.ts` + npm 命令。
- **启动动画**：固定 5.0s，后续可按需缩短或改成首屏就绪即切。
- **手机端只读**：技能 / MCP / 内核工具只能看，不能启停或配置；文件树没有右键与编辑。
- **占位页**：底部导航的「定时任务」「我的」是占位（桌面端定时任务已可用）。
- **UI 骨架插件**：`ui-plugin-manager / ui-layout-inspector / ui-statusbar` 是最早期骨架，未挂进默认 profile。
- **仓库卫生**：`apps/android`、`apps/relay`、`plugins/remote-access` 曾长期未提交，2026-11-25 才纳入版本管理；根目录的 `.tmp-sigma-*.png` 调试截图已清理。

## 11. 设计原则（改动时请保持）

- 内核不认识具体厂商/工具/语言；差异放在插件与数据（compat 表、reasoningParams、模型目录）。
- 注册即 effect，可逆卸载；插件之间只通过服务注入协作。
- 「模型可见 ⟺ 已记录」；流式增量只给 UI。
- 写入严格、读取宽松；错误必须带可操作信息。
- 不写死宽度、不猜默认值；需要数值就让目录/配置声明。
- **平台差异由平台插件补**：界面只依赖稳定契约（如 `voice-input` 的 RPC），具体后端由 `voice-local` 这类插件注册。
- **手机端不自行维护业务状态**：工作区、运行状态、时间、消息数一律以电脑端为准；插件不保存桌面的工作区状态，改由宿主注入的 `workspace-bridge` 完成。

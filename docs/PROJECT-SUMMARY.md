# Sigma Plus 项目总结

> 更新时间：2026-11-27
> 定位：从零重建的「万物皆为插件」agent 运行时。Node/TS 作宿主，插件可以同时是能力（工具 / 技能 / MCP）、界面（布局 / 面板 / 主题）、资产与服务；通过 Python 桥兼容原 Sigma 的技能；远程访问插件 + Android 客户端让手机成为同一套运行时的第二块屏。
> 约束：**不改 Sigma 本体**（`desktop\sigma Assist\sigma - 副本 - 副本`），所有新工作都在 `Sigma_Plus` 内完成；底座借鉴 Omega 中 dsh（deepseek-harness）的做法。
>
> 现状快照：7 个复用包 / 61 个插件 / 3 个应用（desktop、relay、android）/ 36 个市场技能 / 20 个本地 MCP server；`npm run typecheck` 通过，`npm test` 369 项全绿。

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
├── plugins/                  # 插件（61 个）
│   ├── 模型 provider          llm-openai / llm-anthropic / provider-mock
│   ├── MCP                   mcp-client / mcp-catalog
│   ├── Python 运行时          python-bridge / python-echo
│   ├── 工具能力               tool-fs / tool-shell / tool-skill / tool-subagent / tool-todo /
│   │                         tool-ask-user / tool-deliver / terminal / schedule / workspace
│   ├── 厂商用量               provider-usage（配置驱动的余额 / 配额查询，不内置厂商清单）
│   ├── 阿里云 SSH             ali-server-ssh（市场安装；ali_ssh_exec / ali_ssh_put，管「ECS 机器里面」的进程与文件，与管实例的 OpenAPI MCP 互补）
│   ├── 应用重启               app-restart（app_restart 工具 + restart RPC；模型与界面都能热重启，非 Electron 宿主返回可操作错误）
│   ├── 执行安全               shell-guard（放行/拒绝/审批判定）/ sandbox-windows-acl（Windows 受限令牌，默认关闭）
│   ├── 桌面集成               notify-desktop（任务结束弹系统通知；非 Electron 宿主静默跳过）
│   ├── 上下文与记忆           context-budget / context-compaction / client-memory-prompt / project-memory
│   ├── 全局个人知识库         personal-knowledge（显式导入、BM25＋向量混合检索、按需读取）/ knowledge-office-parser（DOCX/XLSX/PDF/PPTX → 带溯源的结构化片段，可选 PPT 逐页预览）
│   ├── 技能与市场             skill-filesystem / plugin-market
│   ├── 远程与语音             remote-access / voice-input / voice-local
│   ├── UI 布局                ui-layout-default / ui-layout-compact / ui-plugin-panels
│   ├── UI 面板                ui-chat / ui-sessions / ui-preview / ui-preview-welcome / ui-file-tree /
│   │                         ui-diff / ui-terminal / ui-todo / ui-subagent / ui-turn-stats /
│   │                         ui-turn-changes / ui-workspace-extra / ui-tools / ui-usage / ui-personal-knowledge
│   ├── UI 设置页              ui-settings / ui-skills / ui-mcp / ui-market / ui-schedule /
│   │                         ui-project-memory / ui-remote-access / ui-restart
│   ├── UI 通用                ui-approval / ui-ask-user / ui-attachment / ui-font / ui-window-controls / ui-voice-input
│   └── 早期骨架（未进 profile） ui-plugin-manager / ui-layout-inspector / ui-statusbar
├── apps/desktop/             # Electron 壳（无边框窗口、sigma:// 协议、IPC、smoke）
├── apps/relay/               # 公网中转（ws 隧道；RELAY_HOST_KEY / RELAY_PORT / RELAY_MAX_FRAME_MB）
├── apps/android/             # Android 手机端（Kotlin + Compose，com.sigma.plus.remote）
├── apps/browser-extension/   # Chrome / Edge 扩展：连 ws://127.0.0.1:8765/ws/browser，交给 network-bridge MCP 驱动
├── mcp/                      # 20 个可直接接入的本地 MCP server（office / playwright / 搜索 / 图像音视频 / 邮件 / 地图 …）
├── market/skills/            # 37 个技能（市场源）
├── python/sigma_plugin_sdk/  # Python 插件 SDK（握手、JSON-RPC 服务端、取消）
├── profiles/                 # 插件组合：base.json（内核能力）/ ui.json（界面）/ python.json
├── scripts/                  # pack-plugin.ts（插件打包）、import-skill.ts（技能导入）
└── docs/                     # 本文件等设计说明
```

## 2. 内核

- **Context**（`packages/core/src/context.ts`）：服务表 + 每插件独立撤销栈（`effect`），`provide/require/on/emit/child`。插件卸载只撤销自己注册的东西；`pluginId` 由内核在激活时写入，供「配置写回哪个插件」这类需求使用。
- **Kernel / Loader**（`loader.ts`）：读 profile + manifest，按 `inject` 拓扑激活；状态含 `pending/active/failed/disabled`；被禁用的插件仍出现在描述表里（设置页可重新启用）。**故障边界**：profile 清单级错误（JSON 非法、条目缺 `path`、重复 id）中断加载；单个插件准备或激活失败只标记 `failed` 并记录原因，其余插件照常运行，设置页插件列表显示失败原因。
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
- **子代理与预置智能体**：`tool-subagent` 把自包含任务交给新的 agent 会话执行。预置智能体由独立插件 `agent-presets` 持有，数据落在 `<home>/agents.json`（原子写、坏条目跳过），通过 `agent-presets` 服务对外提供 `list/get/defaultId/save/onChange`；插件内另有出厂默认 `plugins/agent-presets/agents.default.json`，随代码走，用户文件不存在或损坏时回落到它，换一台机器首次启动即可用。设置页「智能体」是唯一编辑入口，增删改后服务通知订阅者，子代理的委派指引即时刷新，无需重启。每个智能体是一套 `id / name / description / system / tools / provider / model / reasoning / maxIterations`，是硬边界：工具白名单进 `includeTools`、模型覆盖直接进请求，不靠提示词约束；未知 id 直接失败并列出可选值，预设里写错工具名只告警。任务没指定 `agent` 时用默认项。实际使用的预设写入子会话 `session/meta.agentPreset`，父级结果行显示为「任务 1（reviewer）」。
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
- **聊天区**：流式增量渲染（文本 + 可折叠「思考过程」）、厂商 / 模型两级下拉（先选厂商再选该厂商下的模型；厂商只有一家时第一级自动隐藏，切厂商会回到该厂商上次选的模型）、思考档位下拉、工具调用行内展示；重启（含热重启）后自动回到上次打开的会话（`ui-state.json` 的 `lastSessionId`，点「新对话」时清空），手机端也走同一套语义；`ui-subagent` 把子代理的完整过程嵌在对应工具行里（用预置智能体执行的任务会带身份标签，整批同一智能体时头部直接写它的名字，与临时拆分的普通子代理区分开）；`ui-turn-stats` 每轮结束显示耗时 / token / tok·s / 上下文占用；`ui-turn-changes` 列出本轮新增修改的文件与增删行数（点击进预览）；`ui-todo`、`ui-terminal` 在文件栏列任务清单与命令输出；`ui-voice-input` 在输入区提供语音按钮（后端由 `voice-local` 之类平台插件注册）。`ui-attachment` 提供加号菜单，通过 `chat/composer/ready.addFiles` 复用 ui-chat 的附件链路：图片发送 image parts，其它文件作为路径引用交给工具读取；系统文件选择由宿主 `selectFiles` 桥提供，插件不依赖 Electron。
- **交互弹层**：`ui-approval`（命令需要批准时确认，无应答按拒绝）、`ui-ask-user`（单选 / 多选 / 开放输入的问答表单），分别对接内核 `approval` / `questions` 服务。
- **左栏 / 预览**：会话列表（`ui-sessions`，点击继续）、定时任务（`ui-schedule`）、文件树 + 附加目录（`ui-file-tree` / `ui-workspace-extra`）、只读代码高亮预览（`ui-preview` + 无文件时的 `ui-preview-welcome` 动画）、改动对比（`ui-diff`）。
- **厂商用量**：右侧栏「用量」页签（`ui-usage`）展示各服务商的余额与配额进度条：余额一行一条（带币种），配额主读数是「已用百分比」，计数与重置时间放备注行；只有百分比可读的接口不展示换算出来的「剩余 100 制计数」。数据来自 `provider-usage` 插件的配置：每条厂商声明接口地址、鉴权引用名、以及从返回 JSON 取值用的路径（如 `balance_infos[0].total_balance`、`limits[0].detail.remaining`、`remainingPercent`，数组可用 `items` + `where` 按字段筛选某一项），代码不认厂商、也没有厂商白名单；结果默认缓存 60 秒，面板 5 分钟自动刷新。
- **应用重启**：设置页「应用」页签（`ui-restart`）提供二次确认的重启按钮，调用内核插件 `app-restart` 的 `restart` RPC；模型侧对应 `app_restart` 工具（手机端远程会话同样可用）。模型触发时会等本轮回复结束再重启，界面触发则立即重启；重启走 Electron 的 `relaunch` + 正常退出（`before-quit` 清理内核），退出被拦住时兜底强退。非 Electron 宿主返回可操作错误。
- **设置**：左上角三横线呼出左侧抽屉（`translateX`，Esc/遮罩关闭，DOM 跨渲染复用）。页签：通用 / 模型 / 插件 / 智能体 / 内核工具 / 技能 / MCP / 市场 / 项目记忆 / 远程访问 / 自定义设置页。「智能体」页（`ui-agents`）增删改预置智能体：id、名称、职责与身份说明、工具白名单（从已注册工具里选）、模型与思考档位、轮次上限，以及默认智能体；保存即通过 `agent-presets` 的 RPC 整份提交。
- **全局个人知识库**：右侧栏「知识库」面板与模型工具共用 `personal-knowledge` 插件。资料只由用户显式导入，数据落在 `<home>/personal-knowledge/`（与工作区无关），支持 Markdown、TXT、DOCX、XLSX、PDF、PPTX；导入时按内容哈希幂等，更新成功才原子替换索引。Embedding 走可配置的 OpenAI 兼容 `/embeddings` 服务，密钥只进凭据仓库；索引记录分块版本与向量指纹，模型或维度变化必须显式重建，避免混用旧向量。检索用通用 BM25＋向量余弦经 RRF 融合，不按业务关键词加权，并返回章节 / 页码 / 幻灯片等溯源。PPT 额外保存页面尺寸、元素坐标与层级、字体字号颜色、母版 / 布局 / 主题关联和图片引用；LibreOffice 可用时生成逐页 PNG，仅在明确指定页并开启 `includeImages` 时作为图片返回。项目事实仍以工作区文件和项目记忆为准；知识库不会被自动注入，也不收录聊天或扫描工作区。首日不含 OCR、重排模型、多租户权限与 PPT 1:1 复刻。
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
  - 附件：`dialog:select-files`（系统多选文件对话框，取消返回空数组）。
- 内核在插件配置变更后就地重建（`reloadKernel`），无需重启应用。
- 任务完成通知由 `plugins/notify-desktop` 提供（不在底座）：装饰 `agent.run` 监听 `turn/end`，窗口不在前台时弹系统通知（完成 / 失败），正文取会话首条用户消息；取消、超步数、子代理子会话、无窗口都不弹。Electron 能力用 `createRequire(import.meta.url)('electron')` 取，非 Electron 宿主（CLI / Web）自动跳过；只在 `agent.run === 自己那层包装` 时撤销，不会误删远程桥接的包装。
- **浏览器扩展**（`apps/browser-extension`，Chrome / Edge MV3）：后台服务工作线程连 `ws://127.0.0.1:8765/ws/browser`，由市场里的 `network-bridge` MCP 转发命令；内容脚本提供 `snapshot / smart_click / fill / get_page_text / hover` 等页面操作，后台补齐 `cdp_*`、导航、标签页与截图。没有侧边面板（Plus 不提供 `/api/panel-chat` 这类后端），popup 只看连接状态与重连；清单结构、默认端口与关键动作由 `apps/browser-extension/tests` 守住，避免与服务端漂移。

## 6. 远程访问（手机端）

**链路**：手机 App ↔ 公网中转 `apps/relay` ↔ 电脑端 `plugins/remote-access` 网关。网关默认只监听 `127.0.0.1:17890`，也可连 wss 中转（host 主动连 `/tunnel`，设备连 `/device?hostId=`，host 再开 `/channel?token=`）。中转单帧上限 32MB（`RELAY_MAX_FRAME_MB`）——大会话的 `sessions.read` 是一整帧回包，4MB 会被直接判死（1009）。

**配对与令牌**：电脑端生成一次性配对码 → 手机扫码或粘贴 `sigma-remote://pair?v&host&name&code&relay` → 换设备令牌（只存哈希，落在 `.sigma-plus/remote/state.json`）。二维码里的 `name` 是电脑名（`hostName` 或系统主机名），手机端在首次连接前就能在列表里认出它。支持设备吊销，吊销即断连。

**多设备**：一台电脑可绑多台手机（`devices` 数组，中转默认单机上限 8）；一台手机也可绑多台电脑——凭据、事件水位 `lastSeq/hostEpoch`、上次会话与模型选择全部按 `hostId` 分开存，切换主机只换连接，不会串台。

**协议**（`plugins/remote-access/src/protocol.ts`）
- 帧：`hello / pair / rpc / ping` → `ready / rpcResult / pairResult / event / error / pong`。
- `ready.epoch` 标识宿主进程的事件流。宿主重启后事件 `seq` 从 1 重来，手机发现 epoch 变化就清零本地水位，否则新事件会被「seq <= lastSeq」当成重复全部丢掉。
- 事件 topic：`agent/event`、`agent/delta`、`agent/stream`、`agent/state`、`approval/request|settled`、`question/request|pending|settled`、`session/deleted`、`workspace/changed`、`notification/arrived`、`artifact/delivered`。
- RPC：`status`、`pairing.*`、`models.list`、`sessions.list/read/delete`、`agent.run/cancel/active/subscribe`、`approvals.*`、`questions.*`、`workspace.state/select/addExtra/removeExtra`、`fs.list/browse`、`settings.data`、`notifications.pending/ack`、`schedule.list/create/edit/run`、`artifacts.list/read`、`files.upload`。

**运行登记（AgentBridge，唯一事实来源）**：装饰 `agent.run`，把任意来源（桌面/手机）的事件同时转给两端；`runId` 由手机生成并被复用；`activeRuns()` 带 `streamingText/streamingReasoning` 快照用于断线恢复；同一会话互斥（`SESSION_BUSY`）；取消两端可用；手机关掉 App 不影响电脑继续跑。桌面通过 `agent.subscribe` 复用同一事件源，未装该插件时回退原有本地 IPC。

**桌面侧桥接**：工作区的读、写、目录浏览由桌面注入的 `workspace-bridge` 服务完成（插件本身不保存工作区状态）；工作区一变，桌面同时推给渲染进程（转成 UI 事件 `workspace/changed`，文件树/会话列表等自动刷新）和内核事件总线（插件再广播给手机）。

**桌面面板**：`ui-remote-access`（配对码二维码、设备列表、启停网关）不在仓库 profile 里，是通过市场装到 `<home>/plugins` 后由 UI 加载器的 `extraDirs` 加载的；网关本身由 `profile.json` 的 `remote-access.autoStart` 启动。

**手机 App**（`apps/android`，Jetpack Compose，minSdk 26 / targetSdk 35）
- 配对：嵌入式 ZXing 扫码（不依赖 Google Play 服务）或粘贴链接，扫码结果一律「添加到列表」；底部「电脑」页管理多台主机（切换 / 解绑 / 当前标记）。
- 定时任务提醒：`RemoteBackgroundService` 常驻（`dataSync` 前台服务、IMPORTANCE_MIN 通知）保持到「当前电脑」的连接；`ReminderAlarm` 每 30s 精确唤醒（Doze 下系统降到约 9 分钟）调用 `ReminderPuller` 用一条短连接补拉积压；`BootReceiver` 开机恢复。提醒队列存在电脑端 `remote/notifications.json`，按设备确认水位；只有当前选中的电脑会投递，其余电脑的通知自然积压。通知走 `sigma_reminder` 高重要性渠道，Android 13+ 启动时申请 `POST_NOTIFICATIONS`。
- 定时任务页：列出电脑端全部任务（时间描述在手机端由 `timing` 翻译成中文），支持新建（一次 / 每天 / 每周 / 间隔 + 提醒开关）、暂停/启用、立即执行、删除；cron 与指定会话等复杂规则仍留给电脑端。
- 产物交付：电脑端 `tool-deliver` 提供 `deliver_file` 工具（文档 / 图片 / 音视频 / 压缩包；代码、配置、md/json 一律拒绝），并从每轮工具 `changes` 兜底推导；清单里带绝对路径、大小与种类，字节由 `artifacts.read` 按 4MB 分块（base64）回到手机。手机在会话页底部显示「可下载文件」卡片，下载落进系统 `Download/Sigma Plus`（API 29+ 走 MediaStore，低版本走 App 私有下载目录 + FileProvider），带百分比进度，完成后可直接用系统应用打开。
- 模型选择：底部弹层两级——先列厂商（用电脑端下发的 `providerName`，并标出当前厂商与模型数量），点进去才是该厂商的模型；选中项记在手机本地（`lastProvider/lastModel`），随 `agent.run` 传给电脑端。与电脑端输入区的「先厂商、后模型」结构一致。
- 断线重连对齐运行态：重连后拿 `agent.active` 和本地 `running` 对比，电脑端已经没有这一轮（例如刚热重启）就收起转圈并补读一次历史；停止按钮拿到的 `cancelled=false` 同样按「run 已不存在」收尾。否则手机会一直转圈，发送被 `running` 直接挡掉，而电脑端因为停在别的会话看起来毫无反应。
- 手机端附件上传：输入区「＋」可拍照/选图（系统 Photo Picker，无需存储权限）或选文件（SAF 多选）。图片以 base64 走 `agent.run.images`（与桌面端同一套 image parts）；其它文件用 `files.upload` 分块传到电脑端 `<home>/uploads/<uploadId>/<文件名>`，再按「路径引用」拼进提示词，由模型用 `read` 读取——两端附件语义因此一致，会话日志回放逻辑不用改。
- 系统分享接入：清单里挂 `ACTION_SEND`（`text/plain` 与 `*/*`）+ `singleTask`，分享面板里显示「发送到 Sigma Plus」。文本/链接进应用级 `SharedInbox`，界面自动跳到聊天页并弹出预览层（有链接时用 WebView 渲染网页，失败回退纯文本），下方可补一句指令再发送；分享的文件当场复制到 `cacheDir/shared`（临时授权只在 intent 内有效），再走普通附件链路。
- 桌面端定时任务面板同样是「简单 + 高级」：常驻只放名称 / 指令 / 规则（一次=多少分钟后、每天 / 每周=时间、间隔=分钟）/ 到点提醒；Cron、投递目标、会话、工作目录收进「高级」折叠区。
- 连接：OkHttp WebSocket；事件进单消费者 Channel，分发成功后才推进 `lastSeq`（断线重放不交错）；断线自动重连；切换主机时旧连接回调按 socket 身份丢弃。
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
| `agents.json` | 预置智能体列表与默认智能体（`agent-presets` 插件持有，设置页「智能体」编辑）；不存在或损坏时回落到插件内置的 `agents.default.json` |
| `market-installed.json` | 已安装的市场条目 |
| `diff-snapshots/` | 每轮改动前的文件快照（供 `ui-diff` 比对） |
| `models/`、`runtimes/` | 本地模型与外部 runtime 的缓存目录 |
| `remote/state.json` | 远程访问：host 令牌、hostId、实际监听地址、已配对设备（只存令牌哈希）与中转状态 |
| `remote/notifications.json` | 定时任务提醒队列：按 seq 单调递增，每台设备记录已确认水位 |
| `artifacts.json` | 产物交付记录（`deliver_file` 写入；`artifacts.list` 再与每轮 `changes` 合并去重） |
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
18. **改了插件源码却没生效** → 运行时读的是 `.sigma-plus/plugins/remote-access` 副本，且桌面 main/preload 是 esbuild 产物，两者都要同步并重启。反过来，**已在 `profiles/base.json` 注册的内置插件（如 `tool-deliver` / `notify-desktop`）不要复制到 `<home>/plugins`**：同 id 两份代码，改仓库不生效，排查时很迷惑。另外 `Copy-Item -Destination <已存在目录>` 会嵌套成 `remote-access/remote-access`，同步请用 `robocopy /MIR`。
19. **进入扫码整屏横过来** → zxing 库自带的 `CaptureActivity` 在合并清单里写死 `screenOrientation="sensorLandscape"`。用 `PortraitCaptureActivity` 子类 + 清单里 `portrait` 覆盖，并在 `ScanOptions` 里 `setCaptureActivity` + `setOrientationLocked(true)`。
20. **配对时被后台服务抢连接** → 进程启动后 `RemoteBackgroundService` 会调 `client.start()` 恢复旧连接；若与深链接配对同时发生，旧 socket 的 `ready` 会覆盖 `mode` 与 `hostId`，配对直接失败。`start()` 在 `Mode.Pair` 时必须直接返回，配对超时也要把 `mode` 退回 `None`，否则后续再也不会重连。
21. **杀进程后收不到提醒** → 只能靠闹钟拉起：`setExactAndAllowWhileIdle`（需「闹钟和提醒」权限）+ 开机自启 + 电池优化白名单。用户手动「强行停止」后任何自建方案都失效，这是平台限制，不是实现问题。
22. **闹钟拉不起前台服务导致整个进程崩溃** → Android 14+/15 禁止后台启动 `dataSync` 前台服务，`startForeground` 会抛 `ForegroundServiceStartNotAllowedException`。闹钟里改为 `goAsync` + `ReminderPuller` 短连接直接拉取；服务自身的 `startForeground` 也必须 try/catch，否则 `START_STICKY` 重启时同样会崩。
23. **提醒一发出就被常驻通知顶掉** → 两者用了同一个通知 id（1），新提醒会覆盖前台服务通知、随即又被服务通知盖回去。提醒 id 从 10000 起单独编号。
24. **解锁后能看到提醒、锁屏看不到** → 不是发送失败，而是国产 ROM 的**应用级锁屏通知开关**默认关闭（系统级 `lock_screen_show_notifications` 是开的）。手机端「设置 → 提醒与保活 → 通知设置」直接跳到该页；MIUI 路径是 应用管理 → Sigma Plus → 通知管理 → 锁屏通知。代码侧只能保证 `VISIBILITY_PUBLIC` + 高重要性渠道，无法代替用户开关。
25. **通知渠道不能每次重建** → 删除渠道会连带清掉该渠道下的通知；服务重启时重建渠道会把还没看的提醒一起抹掉。只在渠道缺失时创建。
26. **`hidden` 属性失效导致表单字段收不起来** → 作者样式 `.schedule-form label { display: flex }` 的优先级高于浏览器默认的 `[hidden] { display: none }`；`div`（如星期行）不受影响，只有 `label` 会暴露问题。需要显式补 `.schedule-form [hidden] { display: none !important }`。
27. **office 工具报 `Exceeds the limit (4300 digits) for integer string conversion: value has 25400 digits`** → 模型把字号写成 `"13pt"`，python-docx 的 `Pt()` 对字符串执行 `"13pt" * 12700`（字符串重复）再 `int()`。数值参数必须在 MCP 边界容错：`mcp/office/base.py` 的 `to_number()` 接受 `13` / `"13"` / `"13pt"` / `"13磅"` / `"1.5cm"`，`write_docx` / `edit_docx` 的 size、indent、line_spacing、space_before/after、level、col_widths 一律走它。
28. **docx 技能提示「docx 已预装」但 `require('docx')` 找不到模块** → 那是市场里的 upstream `docx` 技能按 Anthropic 环境写的假设；本机没有 npm `docx` 包。Word 生成走 `mcp/office` 的 `write_docx`（python-docx）即可，不要让模型自己 `npm install`。另外应用内 docx 预览用 mammoth 转 HTML，**不保留字号/字体**，看起来「字号没生效」并不代表文件有问题。

## 10. 已知限制 / 下一步候选

- **基线 / 本地安装的口径**：`remote-access`、`voice-input`、`voice-local`、`ui-voice-input`、`ui-remote-access` 都是市场安装到 `<home>/plugins` 才在线的，仓库 profile 里没有它们。换机器或清空 `.sigma-plus` 后不会自动出现，要重新装市场包；如果希望语音/远程成为出厂能力，才需要写进 `profiles/*.json`。
- **实现了但没被任何路径加载**：`client-memory-prompt`（仓库里有，profile 与 `<home>/plugins` 都没有）、`ui-todo`、`ui-workspace-extra`、`ui-plugin-manager`、`ui-layout-inspector`、`ui-statusbar`。
  - 后两个 UI 面板是被内置实现取代的旧版本：任务清单已内嵌在 `ui-chat`（`chat-todo`），附加目录已内嵌在 `ui-file-tree`。需要决定是删除，还是保留成可选面板并挂进 profile。
- **获取可用模型**：dsh 的「向端点拉 `/models` 再勾选」未实现。
- **默认模型写回**：聊天里选的是「本次/记忆」，还没提供「设为 agent-loop 默认」。
- **生成脚本入库**：`presets.data.ts` 仍由临时脚本生成，建议落成 `scripts/gen-presets.ts` + npm 命令。
- **启动动画**：固定 5.0s，后续可按需缩短或改成首屏就绪即切。
- **手机端只读**：技能 / MCP / 内核工具只能看，不能启停或配置；文件树没有右键与编辑。
- **占位页**：底部导航的「设置」是只读展示，「我的」仍是占位。
- **产物传输**：走现有 WS 分块（4MB/块，base64 后约 5.4MB），受中转单帧 32MB 与 `tool-deliver.maxFileBytes`（默认 500MB）限制；图片不做会话内联预览，大视频建议后续改 relay HTTP 流式。
- **产物只发手机不落桌面**：桌面端目前没有产物清单面板。
- **厂商用量只支持 Bearer 鉴权**：需要 HMAC 签名（如火山引擎账单 QueryBalanceAcct）的接口不能直接用路径配置，目前未支持；返回非 JSON 或路径不匹配会显示具体原因。
- **应用重启仅在桌面端可用**：依赖 Electron 的 `app.relaunch()`，Web 预览与 CLI 宿主会返回可操作错误；重启会中断正在运行的一轮任务（模型触发时至少等本轮回复结束）。
- **阿里云 SSH 只覆盖「机器内部」**：`ali_ssh_exec` / `ali_ssh_put` 通过本机 OpenSSH 在已声明的 ECS 上执行命令、推文件，管的是进程与文件；ECS 实例本身的开关机、规格、镜像仍要走阿里云 OpenAPI MCP，两者不要混用。远程执行默认需要用户批准，私钥只读路径不回显。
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

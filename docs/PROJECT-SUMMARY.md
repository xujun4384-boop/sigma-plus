# Sigma Plus 项目总结

> 更新时间：2026-11-16
> 定位：从零重建的「万物皆为插件」agent 运行时。Node/TS 作宿主，插件可以同时是能力（工具 / 技能 / MCP）、界面（布局 / 面板 / 主题）、资产与服务；通过 Python 桥兼容原 Sigma 的技能。
> 约束：**不改 Sigma 本体**（`desktop\sigma Assist\sigma - 副本 - 副本`），所有新工作都在 `Sigma_Plus` 内完成；底座借鉴 Omega 中 dsh（deepseek-harness）的做法。

---

## 1. 目录与包

```
Sigma_Plus/
├── packages/                 # 复用型库
│   ├── core/                 # 内核：上下文、插件加载、服务契约、LLM 契约与路由
│   ├── agent-loop/           # 默认 loop（服务插件，提供 agent）
│   ├── jsonrpc-stdio/        # stdio JSON-RPC 传输（MCP 与 Python 桥共用）
│   ├── ui/                   # UI 契约：插槽 / 布局 / 面板 / 设置页 + 渲染器
│   ├── ui-bundler/           # UI 插件按需打包（esbuild）、壳 HTML
│   ├── ui-dev-server/        # 纯 Web 宿主（不开 Electron 调 UI）
│   └── cli/                  # headless 运行与工具列表
├── plugins/                  # 插件
│   ├── llm-openai/           # OpenAI 兼容 provider（多路由 + compat 表 + 预设目录）
│   ├── llm-anthropic/        # Anthropic Messages provider（thinking 签名 / 工具结果合并）
│   ├── provider-mock/        # 可编排的确定性 provider（离线演示与自检）
│   ├── mcp-client/           # 接入市场 MCP（stdio）
│   ├── python-bridge/        # 通用 Python 运行时（外部插件 runtime）
│   ├── python-echo/          # Python 插件示例
│   ├── tool-todo/            # 工具插件示例
│   ├── ui-layout-default/    # 三栏布局（聊天 / 预览 / 文件树）
│   ├── ui-layout-compact/    # 两栏布局（右栏上下分屏）
│   ├── ui-settings/          # 设置抽屉、模型页、schema 表单
│   ├── ui-chat/ ui-preview/ ui-file-tree/ ui-tools/
│   ├── ui-window-controls/   # 自绘最小化 / 最大化 / 关闭
│   └── ui-plugin-manager/ ui-layout-inspector/ ui-statusbar/（早期骨架，未挂进默认 profile）
├── apps/desktop/             # Electron 壳（无边框窗口、sigma:// 协议、IPC、smoke）
├── profiles/                 # 插件组合：base.json / ui.json / python.json
└── python/sigma_plugin_sdk/  # Python 插件 SDK（握手、JSON-RPC 服务端、取消）
```

## 2. 内核

- **Context**（`packages/core/src/context.ts`）：服务表 + 每插件独立撤销栈（`effect`），`provide/require/on/emit/child`。插件卸载只撤销自己注册的东西；`pluginId` 由内核在激活时写入，供「配置写回哪个插件」这类需求使用。
- **Kernel / Loader**（`loader.ts`）：读 profile + manifest，按 `inject` 拓扑激活；状态含 `pending/active/failed/disabled`；被禁用的插件仍出现在描述表里（设置页可重新启用）。
- **插件形态**：
  - 函数插件 `apply(ctx, config)`；
  - 服务插件 `export default class { static inject; static provides; static Config }`；
  - 外部 runtime 插件（`runtime: python|browser`）经 `RuntimeRegistry` 注册其工具。
- **核心服务**：`tools`、`session`、`credentials`、`events`、`runtimes`、`llm`（路由，由内核创建）；`agent` 由 loop 插件提供。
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
- 当前：9 家服务 / 56 个模型（OpenAI 兼容：Kimi Code、DeepSeek、火山方舟、OpenAI、智谱 GLM、小米 MiMo、通义千问；Anthropic 协议：Anthropic、MiniMax）。

## 4. UI 层

- **契约**（`packages/ui/src/slots.ts`）：四类贡献 —— 插槽面板 `contributions`、布局 `layouts`、设置页 `settingsPages`、UI 插件 `apps`。`UiContext` 提供 `hasContributions(slot)`、`events`、`plugins` 管理 API、`ui`（主题/布局）、`addStyle`。
- **渲染器**：先渲染活动布局，再按 `[data-ui-slot]` 填充面板；`chrome:'none'` 直接注入；单插件异常隔离。
- **布局插件**：栏位类名 `pane-*` 避免与插件根类名冲突；只给有面板的插槽建栏位（关掉文件树后自动铺满）；拖拽条 `bindResizer` + 宽度钳制。
- **设置**：左上角三横线呼出左侧抽屉（`translateX`，Esc/遮罩关闭，DOM 跨渲染复用）。页签：通用 / 模型 / 插件 / 自定义设置页。
- **模型页**：按 provider 插件自动分区（`kind=provider` 且配置含 `routes` 数组）；只显示服务摘要行（名称/id/地址/模型数 + 编辑/删除），增删改在居中的 720px 弹窗里完成。
  - 弹窗分「预设服务 / 自定义服务」：预设只选厂家下拉 + 一个 API Key（其余在折叠的高级设置里）；自定义才展开全部字段；编辑沿用同一形态。
  - 每个动作确认后立即写回配置并**热重载内核**，聊天模型下拉实时刷新（`llm/models-changed`）。
- **schema 表单**（`plugins/ui-settings/src/form.ts`）：递归渲染嵌套对象、对象数组（增删卡片）、基本类型数组、`additionalProperties` 键值对；`format: reasoning-efforts` 渲染档位多选（off/low/medium/high/max + 自定义），`format: reasoning-level` 从同级档位生成下拉。
- **聊天**：流式增量渲染（文本 + 可折叠「思考过程」），模型 / 思考档位下拉来自模型元数据；选择落盘，重启恢复。

## 5. 桌面壳

- 无边框窗口（最小化/最大化/关闭由 `ui-window-controls` 经 IPC 完成），关闭系统菜单。
- `sigma://app/` 自定义协议：按需 esbuild 打包 runtime 与插件；`preload` 用 `contextBridge` 暴露 `window.sigma`。
- 主要 IPC：`ui-config`、`tools:list/invoke`、`fs:list/read`、`agent:run/cancel`、`agent:event/delta`、`ui:list-plugins/set-enabled/set-active-layout`、`plugins:list/set-enabled/set-config`、`llm:list-models/presets/selection/set-selection`、`credentials:has/set`、`window:*`。
- 内核在插件配置变更后就地重建（`reloadKernel`），无需重启应用。

## 6. 运行状态文件（默认 `.sigma-plus/`，可用 `SIGMA_PLUS_HOME` 覆盖）

| 文件 | 内容 |
|---|---|
| `ui-state.json` | UI 插件启停、活动布局、`llmSelection {provider, model, reasoning}` |
| `profile.json` | 内核插件的启用覆盖与配置覆盖（三层合并的最后一层） |
| `credentials.json` | 托管凭据（设置里填的 API Key） |
| `sessions/*.jsonl` | 会话日志 |
| `.env` | 环境变量形式的凭据（只读） |

## 7. 命令

```bash
npm run typecheck        # tsc 全量类型检查
npm test                 # node --test，共 48 条（内核/loop/UI/桌面/MCP/Python/两家 provider）
npm run demo             # CLI 跑一次 agent（默认 mock provider）
npm run plugins          # 列出内核工具
npm run ui               # 纯 Web 宿主预览 UI
npm run desktop          # 启动 Electron
npm run desktop:smoke    # 端到端自检（真实鼠标事件 + 截图，临时 SIGMA_PLUS_HOME）
```

`desktop:smoke` 覆盖：聊天（含思考块、模型下拉）、预览高亮、拖拽宽度、窗口控制、工具页、插件开关保持滚动、插件详情表单、模型页（预设添加/填 key/落盘/热重载/自定义/编辑/删除/选择持久化）、布局切换、关插件后栏位自适应、设置抽屉开关。

## 8. 踩过的坑（排查时先看这里）

1. **插件根类名与布局栏位同名** → 拖拽失效。布局统一用 `pane-*`。
2. **flex 高度链断裂** → 输入框「悬空」。容器全链路 `flex + min-height: 0`。
3. **抽屉 DOM 随面板重建** → 开关插件跳回顶部。抽屉挂在 body，模块级复用 + 滚动位置只在可滚动时记录。
4. **关闭按钮绑定旧闭包** → 点 × 无反应。关闭逻辑只读模块级状态，不看渲染代号。
5. **无边框窗口的拖拽区吞点击** → 顶栏 `-webkit-app-region: drag` 区域内的按钮收不到事件；弹窗与抽屉都要 `no-drag`。
6. **设置页重渲染竞态** → 旧闭包的异步绘制清空新内容。先取数据再动 DOM，用模块级序号保证只有最后一次生效。
7. **请求地址缺版本段** → MiniMax/Anthropic/DeepSeek 404。统一 `endpointUrl()`。
8. **配置写坏导致内核起不来** → 读取侧宽松：单条路由填错只跳过并打 warning；写入侧严格（schema 校验、`minItems`）。
9. **思考档位默认值语义** → 「默认」= 不注入参数；对 DeepSeek 这类 `off` 等于显式关闭的模型不能擅自默认成第一档。

## 9. 已知限制 / 下一步候选

- **上下文压缩**：目前只有预算 + 工具结果截断，没有摘要压缩（dsh 的 compaction 还没搬）。
- **会话恢复**：日志已完整，但 UI 还没有「历史会话」入口。
- **获取可用模型**：dsh 的「向端点拉 `/models` 再勾选」未实现。
- **默认模型写回**：聊天里选的是「本次/记忆」，还没提供「设为 agent-loop 默认」。
- **生成脚本入库**：`presets.data.ts` 尚是临时脚本生成，建议落成 `scripts/gen-presets.ts` + npm 命令，方便模型更新时重跑。
- **UI 骨架插件**：`ui-plugin-manager / ui-layout-inspector / ui-statusbar` 是最早期的骨架，未挂进默认 profile，可按需清理或改造。

## 10. 设计原则（改动时请保持）

- 内核不认识具体厂商/工具/语言；差异放在插件与数据（compat 表、reasoningParams、模型目录）。
- 注册即 effect，可逆卸载；插件之间只通过服务注入协作。
- 「模型可见 ⟺ 已记录」；流式增量只给 UI。
- 写入严格、读取宽松；错误必须带可操作信息。
- 不写死宽度、不猜默认值；需要数值就让目录/配置声明。

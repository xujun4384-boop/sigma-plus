# Sigma Plus 终端插件与命令护栏

## Context

目前 `tool-shell` 只把命令当成“工具调用 + 内存进程表”来处理：没有对外服务、没有实时输出通道、没有审批通道，界面上完全看不到模型在执行什么命令。目标是把命令执行升级为可见、可操作、受策略约束的能力：

- 模型执行的命令与用户手输的命令出现在**同一个终端视图**里
- 用户可以在终端面板里自己执行、查看输出、结束进程
- 命令执行前经过**策略判定**，需要时向用户申请批准；拒绝原因作为工具结果回给模型

护栏遵循 dsh 的思路：不按命令字符串做关键词打分，而是“沙箱范围预设 + 审批策略 + 执行前判定”，策略本身是配置数据。

## 设计

### 1. 内核新增两个通用服务

- `approval`（`packages/core/src/approval.ts`）：`ApprovalBroker`
  - `request({ title, detail, reason, timeoutMs, signal })` → `'allowed-once' | 'rejected' | 'timeout' | 'unavailable'`
  - `settle(id, answer)`、`pending()`；超时与无人应答一律 fail-closed
  - 内核在 `loader.ts` 的 `#init` 里 provide，`ServiceMap` 增加 `approval`
- `guards`（`packages/core/src/guards.ts`）：检查注册表
  - `register(check)`、`check(input)`，按注册顺序短路：`deny` 直接拒绝，`ask` 向上传递
  - 判定类型：`{ kind:'allow' } | { kind:'deny', reason } | { kind:'ask', reason }`
  - 供任何“要执行外部副作用”的插件复用，不限于 shell

### 2. `tool-shell` 升级为服务提供者

- 新增服务 `shell`：`run(request)` / `kill(id)` / `list()` / `subscribe(listener)`
  - `run` 先调用 `guards.check`，`deny` 直接返回失败结果，`ask` 走 `approval.request`；只有 `allowed-once` 才 spawn
  - 输出增量：`RunningShell` 增加 `onChunk` 回调，`shell` 服务把增量广播给订阅者（终端插件即订阅者）
  - 环境变量清洗与输出/等待上限沿用现有 `Config`，新增 `scrubEnv` 开关
- 现有 `shell` / `shell_wait` / `shell_kill` 工具改为走同一个 `run` 入口，行为保持不变

### 3. 新增内核插件 `terminal`

- 服务 `terminal`：会话注册表（id、command、cwd、origin、status、exitCode、起止时间、有界输出尾部）
- 订阅 `shell` 的增量与状态，形成“同一终端视图”的数据源；`origin` 区分 `agent` / `user`
- RPC：`list` / `snapshot` / `run` / `kill` / `clear`，权限 `rpc:terminal:*`，`run` 复用 `shell.run`（因此同样受护栏约束）
- 输出缓冲有上限（默认 200KB），超出保留尾部并标记截断

### 4. 新增护栏插件 `shell-guard`

- 配置（设置页可见）：
  - `preset`：`workspace`（默认，只允许工作区/附加目录）| `guarded`（一律审批）| `unrestricted`
  - `approval`：`inherit` | `ask` | `never`
  - `allowedRoots`、`envDenyPatterns`（数据，默认覆盖常见的 key/token 命名）、`approvalTimeoutMs`
- 注册一条 guard：
  - cwd 在允许根内 → `workspace` 预设下 `allow`
  - cwd 越界 或 `guarded` 预设 或 `approval=ask` → `ask`；`approval=never` 时降级为 `deny`
  - 拒绝文案明确告诉模型“停下来解释，不要绕过”

### 5. UI 插件

- `ui-terminal`：右侧「文件」栏新增一个标签页（与文件树、会话历史并列，复用现有 rail 机制）
  - 顶部会话列表（命令、origin 标记、状态、退出码），点击切换
  - 中部等宽输出区，自动滚到底部
  - 底部输入框（Enter 执行）+ 停止按钮；执行/结束均走 `bridge.invokePlugin('terminal', ...)`
  - 轮询 `snapshot`（面板可见时 500ms）取增量，避免新增推送通道
- `ui-approval`：与布局无关的浮层审批弹窗
  - 通过 preload 订阅审批请求事件，显示命令、目录、原因，提供“允许一次 / 拒绝”
  - 无应答或窗口失焦超时 → 拒绝（fail-closed）

### 6. 桌面桥接

- `main.ts`：订阅内核 `approval/request`，转发 `sigma:approval:request`；新增 `sigma:approval:answer` 调 `settle`
- `preload.ts`：`approvals.onRequest()` / `approvals.answer(id, answer)`
- 继续沿用现有 `sigma:plugin:invoke` 通用 RPC，终端不需要新的专用业务 IPC

## 关键文件

- 新增：`packages/core/src/approval.ts`、`packages/core/src/guards.ts`
- 修改：`packages/core/src/context.ts`（ServiceMap）、`packages/core/src/loader.ts`（provide）、`packages/core/src/index.ts`
- 修改：`plugins/tool-shell/src/{index,shell}.ts`（服务化、guard 调用、输出广播）
- 新增：`plugins/terminal/`、`plugins/shell-guard/`、`plugins/ui-terminal/`、`plugins/ui-approval/`
- 修改：`profiles/base.json`、`profiles/ui.json`、`apps/desktop/src/{main,preload}.ts`、`apps/desktop/src/smoke-scripts.ts`

## 验证

- 单测：guard 短路与默认放行；approval 超时/拒绝/允许；shell 在 `deny` 时不 spawn；`ask` 被拒绝时返回可读失败；terminal 注册表与输出截断
- 桌面自检新增：面板里执行 `echo` 出现输出；越界目录触发审批弹窗，拒绝后返回错误；模型命令出现在终端面板
- 执行 `npm run typecheck`、`npm test`、`npm run desktop:smoke`

## 完成标准

模型与用户在同一个终端面板看到命令与输出；所有命令在执行前经过策略判定；需要批准时用户能就地批准或拒绝且模型收到明确原因；策略全部通过配置表达，代码里没有命令关键词白名单。

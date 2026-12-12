# loop 中的人工介入（Human-in-the-loop Steering）

> 状态：**调研与设计讨论稿，未修改任何代码**（2026-12-05）
> 结论：Plus 可以在**不改 loop** 的前提下做出「运行中人工纠偏」，第一步建议做「档 0：插件级 steering 队列」。
> 参考实现：Omega 下的 deepseek-harness（下称 dsh）`steering` / `inbox` / `keepInbox` 机制。

---

## 1. 问题现状

大部分 agent 一旦进入 loop，用户只有两个动作：

1. **等它自己结束**（正确方向或错误方向都跑完）；
2. **按停止按钮**——但停止 = abort，这一轮直接结束，队列/上下文里的意图也随之丢失（即「loop 断了」）。

Plus 目前唯一的「人工介入」是 `ask_user_question`，但它是 **由 LLM 发起**的。LLM 不觉得有问题就不会问，于是会沿着错误路线继续跑。

**缺的能力是：人不被邀请，也能在 loop 中途插一句，把方向掰回来。**

---

## 2. dsh 的做法：把「用户输入」按落点分成三档

源码位置：`Omega\_refs\deepseek-harness\`

| 方法 | 落点 | 语义 |
|---|---|---|
| `followup(msg)` | `next-turn` 队列 | 等这一轮跑完，再开新一轮 |
| `steer(msg)` | `next-step` 队列 + 唤醒 driver | **插到最近的 step 边界；当前这一轮继续跑，但方向被改** |
| `inject(msg)` | `next-step` 队列，不唤醒 | 只给模型看的注入上下文，不算「人说话」 |

契约：`packages/core/agent/src/runtime-types.ts` 的 `Inbox` 接口
实现：`packages/core/agent-loop/src/inbox.ts` 的 `ReactLoopInbox`

核心 API 是 `inbox.claim(target, turn)`：loop 在**每个 step 开始前**把 `next-step` 整批取走，作为本步的输入批次。

```ts
send(message, target, wakeup)   // 统一入口
followup(m) = send(m, 'next-turn', true)
steer(m)    = send(m, 'next-step', true)
inject(m)   = send(m, 'next-step', false)
```

### 2.1 四个值得照抄的设计

#### （1）loop 有「step 边界」这个可插入的缝

`packages/core/agent-loop/src/agent.ts` 的 `preStep()`：

```
inbox.claim(target, turn)  →  agent/pre-step waterfall  →  enter / reject
```

人工输入不是「打断」，而是「在下一个模型请求前出现的一条新消息」。
代价：**粒度只到 step**，模型正在执行一个长工具时插不进去。

#### （2）`cancel({ keepInbox: true })`——停止 ≠ 丢弃队列

```ts
cancel(cause, options) {
  if (!options.keepInbox) this.inbox.clear()
  ...
  this.phase.abort.abort(cause)   // 只 abort 当前 turn
}
```

abort 之后队列里的待投递消息**全部保留**，等 agent 收敛到 idle 后继续跑。
所以 dsh 的「停止」不是断链，而是「刹车 + 保留方向盘」。
用得最多的两处：goal 驱动器（`goal-round-driver`）、subagent 控制（`interrupt_agent` 即 `{kind:'parent'}, {keepInbox:true}`）。

#### （3）`agent/turn-stopping`：插件可以「反对收尾」

turn 即将关闭时（模型不再欠响应、没有新的 steering），串行派发 `agent/turn-stopping`。
监听者只要调 `agent.steer(...)`，loop 就重新读 inbox：有东西就再跑一步，没东西才关 turn。**「人还没说完，别急着总结收工」的钩子位。**

#### （4）UI：忙碌时 Enter 的语义可配置（queue / steer）

`packages/client/ui-conversation/src/client/input/submission-policy.ts`

```ts
resolveSubmitMode(preferred, running, gesture, steeringAvailable)
// running 且支持 steering 时：Enter = preferred(queue|steer)，Cmd/Ctrl+Enter = 相反
```

配合 `BusyEnterBehavior` 设置项（Host user-settings 持久化）。
transcript 里 steering 是**独立行类型**（`kind: 'steering'`），归到当前轮而不是新开一轮——用户能看见自己的话「插进了正在跑的那一轮」。

---

## 3. Sigma Plus 目前的实际状况（已核对代码）

| 项 | 现状 | 位置 |
|---|---|---|
| loop 结构 | 纯 `for (let turn = 0; turn < maxIterations; turn += 1)`，循环体无外部投递读口 | `packages/agent-loop/src/loop.ts` L187 |
| 一次 run 的输入 | 开跑时冻结（`prompt` / `images` / `signal` / `maxIterations`），无排队概念 | `packages/core/src/agent.ts` `AgentRunOptions` |
| 人工通道 | 只有 `ask_user_question` → `UserQuestionBroker`；审批 → `ApprovalBroker`。**都由程序侧发起** | `packages/core/src/user-questions.ts`、`approval.ts` |
| 运行中输入框 | 禁用：`input.disabled = runningState`、`send.disabled = runningState` | `plugins/ui-chat/src/index.ts` L3220-3228 |
| 停止按钮 | `cancelAgent(runId)` → `controller.abort()`；loop 下一轮开头 `signal.aborted` → `return aborted`。run 结束，无队列延续 | `plugins/remote-access/src/agent-bridge.ts` L165、`loop.ts` |
| **可复用的资产** | **`loop-hooks` 五个插口**：`beforeStep` / `beforeTool` / `afterTools` / `projectRequest` / `beforeFinish` | `packages/core/src/loop-hooks.ts` |

### 3.1 关键发现：`beforeStep` 就是 dsh `agent/pre-step` 的对应物

```ts
export interface BeforeStepHook {
  name: string
  order?: number
  /** 只返回要新增的消息，不改写已有历史。
   *  loop 负责把它们落盘后再发请求，保证「模型可见 ⟺ 已记录」。 */
  beforeStep(input: StepContext): LlmMessage[] | void | Promise<LlmMessage[] | void>
}
```

- 每轮开头被 `await`，返回的消息由 loop `push + emit(message)` 落盘（`loop.ts` L202-216）。
- 因为它是 `await` 的，**钩子可以挂住 Promise 实现「优雅暂停」**（等人点继续再返回），比现在的 abort 温柔。
- 消息可以带 `source: { kind: 'steering' }`；`plugins/ui-chat/src/index.ts` 的 `hostInjectedKind()` 已经按 `source.kind` 区分「宿主注入」与「用户输入」。

→ **结论：「step 边界注入人工消息」不需要改 loop。**

### 3.2 一个语义差异（坑）

| | dsh | Plus |
|---|---|---|
| `agent/pre-step` | 可 `reject`，turn 记为 `blocked`，可恢复 | `projectRequest.reject` = `failTurn()`，**以失败码结束本轮**，不能当「优雅暂停」用 |

所以 Plus 里做暂停只能用 `beforeStep` 挂住，不能用 reject。

---

## 4. 落地方案（按侵入度分三档）

### 档 0：插件级「运行中引导队列」，零改 loop ✅ 建议起点

新增插件 `steering-inbox`（名字待定）：

```
provides: steering
- push(sessionId, text)      投递一条人工引导
- pending(sessionId)         查看排队内容
- take(sessionId)            取出（一次性）
```

同时注册一个 `beforeStep` 钩子：每次 step 开头 `take()` 本 session 队列，包成
`{ role:'user', content, source:{ kind:'steering' } }` 返回。

- 用的全是现有契约（`LoopHooks` + `LlmMessageSource`），风险最低。
- 顺带白拿一个能力：**「暂停」**——`beforeStep` 里等一个 Promise，人点继续再放行，loop 优雅停在 step 边界。
- 前提：需要一个投递入口。第一版可以只做 CLI / 调试入口或一个内部工具，先验证模型是否真的转向。

### 档 1：UI 放开运行中输入

- `input.disabled = runningState` 改为运行中可输入；
- 发送时若 `runningState` → 走 `steering.push()`，否则走 `runAgent`；
- 按钮文案/图标切换成「引导」；
- 需要新增一条 RPC：`agent.steer`（`plugins/remote-access/src/protocol.ts` + `index.ts`）。
- loop 仍不动。

### 档 2：把「停止」升级成「刹车不断链」

仿 `keepInbox`：

- abort 时保留 steering 队列（不 clear）；
- run 收敛后若队列非空，`agent-bridge` 自动续一次
  `agent.run({ sessionId, prompt: 队列内容 })`；
- loop 侧可以补 `AgentRunOptions.keepInbox`，或返回 `stopReason: 'aborted-pending'`。

改动面到了 `packages/agent-loop`，但仍是加法。

### 硬打断（立刻终止当前工具 + 立刻改向）

绕不开 abort。Plus 的 `#repairToolCalls`（`loop.ts`，给中断留下的悬空 tool_call 补错误结果）已经处理了善后，所以「abort → 带人工指令自动续跑」在工程上可行。

---

## 5. 必须先想清楚的点

1. **step 粒度是天花板**：模型正在跑 30 秒 shell 时 steer 进不去。产品上应是两档按钮：
   - 「引导（下一步生效）」
   - 「打断并引导」
2. **消息必须只增不改、且只取一次**：`beforeStep` 返回的消息由 loop 落盘；队列 `take()` 必须一次性取走，否则每轮重复注入。
3. **并发 run 的锁**：`remote-access` 用 `#locks` 保证同一 session 不并发 run。steer 必须投给**正在跑的那个 run**，不能新开 run，否则撞锁（`SessionBusyError`）。
4. **模型可能无视引导**：注入文案要显式声明「这是用户在运行中的修正，优先级高于你之前的计划」，必要时配合 `tool-call-style` 之类的提示词分段强化。
5. **和 ask_user 的关系**：互补——ask 是模型要信息，steer 是人主动纠偏。可以让 steering 顺带「回答」挂起的 `question/pending`（`UserQuestionBroker.answer` 已有 `late` 机制可复用）。
6. **历史回放**：steering 消息落在会话日志里（`message` 事件），恢复会话时靠 `replayMessages` 重建，`source.kind` 保证 UI 不误判成用户新输入。

---

## 6. 下一步（下次开工时）

1. 建 `plugins/steering-inbox`（`plugin.json` + `src/index.ts`），注入 `loop-hooks`，注册 `beforeStep`。
2. 加一个最小投递入口（内部工具或调试 RPC），验证：
   - 注入后模型是否真的在新 step 转向；
   - `source.kind='steering'` 在 ui-chat 里的渲染是否正常（是否需要专门的样式/气泡）。
3. 验证通过再决定是否推档 1（改 ui-chat + remote-access RPC）。
4. 档 2（刹车不断链）单独评估，因为要动 `packages/agent-loop`，需要先确认「自动续跑」不会和 schedule / subagent 的 run 语义打架。

---

## 7. 参考文件索引

**dsh（Omega）**
- `packages/core/agent/src/runtime-types.ts` — `Inbox` 契约、`cancel(keepInbox)`、`agent/pre-step`、`agent/turn-stopping`
- `packages/core/agent-loop/src/agent.ts` — `send/followup/steer/inject`、`cancel`、`preStep`、turn 主循环
- `packages/core/agent-loop/src/inbox.ts` — `ReactLoopInbox`、`claim`、splice 持久化
- `packages/client/ui-conversation/src/client/input/submission-policy.ts` — `resolveSubmitMode`（queue/steer）
- `packages/client/ui-chat/src/client/conversation-nodes/inbox.ts` — 待投递/已认领消息的 UI 投影
- `packages/goal/goal-round-driver/src/index.ts` — `cancel({kind:'user'},{keepInbox:true})` 的实战用法

**Plus**
- `packages/core/src/loop-hooks.ts` — 五个 loop 插口（档 0 的落点）
- `packages/agent-loop/src/loop.ts` — loop 主循环、`beforeStep` 注入落盘、`#repairToolCalls`
- `packages/core/src/agent.ts` — `AgentRunOptions` / `AgentRunResult` / `AgentStopReason`
- `packages/core/src/user-questions.ts`、`approval.ts` — 现有的两条人机通道
- `plugins/ui-chat/src/index.ts` — `runningState` 禁用输入、`hostInjectedKind()`、停止按钮
- `plugins/remote-access/src/agent-bridge.ts` — run 生命周期、`#locks`、`cancel()`
- `plugins/tool-ask-user/src/index.ts` — ask_user_question 的完整实现

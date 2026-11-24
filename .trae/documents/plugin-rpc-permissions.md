# Sigma Plus 插件 RPC 权限体系

## Context

通用插件 RPC 已让 MCP 的状态查询和配置解析摆脱宿主专用 IPC，但 `PluginOperation.permission` 尚未执行，UI 清单也没有保留 `permissions`。本次要让 RPC 权限真正生效：谁能注册操作、谁能调用、由谁授权，都有明确的通用规则。

**安全边界：**当前所有 UI 插件仍在同一页面与 JavaScript realm，不能可靠区分插件级调用者。本次不引入可伪造的 `callerPluginId`，也不把同一 realm 的权限并集宣称为插件沙箱。宿主只验证可信的应用 WebContents，并使用 UI 清单声明的权限；真正的插件间隔离需后续独立渲染上下文。

## 实施步骤

1. **让 RPC 绑定真实 Context 身份与权限**
   - 修改 `packages/core/src/plugin-rpc.ts`：`register` 接收提供方 Context，以 `ctx.pluginId` 确定归属；`invoke` 接收调用方 Context 并在参数校验前检查权限。
   - 统一用 `rpc:<目标插件ID>:<操作名>` 推导所需权限，无需为每个操作重复声明；支持 `PluginOperation.permission` 覆盖为稳定能力名。
   - 提供方与调用方都必须持有对应权限；使用现有 `PermissionSet`、`PermissionError`、`validateConfig` 和 `formatIssues`，不增加插件白名单或业务判断。
   - 保留显式的宿主受信调用方式，供主进程及测试使用；插件不能因取得共享 RPC 服务而绕过自己的 Context。

2. **统一 UI 清单读取**
   - 修改 `packages/ui-bundler/src/index.ts`，复用 `readManifest` 与 `manifestEntry`，不再使用丢弃权限的本地宽松解析器。
   - 在 `UiRuntimePlugin` 保留已校验的 `permissions`，校验 `runtime: browser`；修正 `plugins/ui-sessions/plugin.json` 中误写的 `runtime: node`。
   - 在 `packages/ui-bundler/package.json` 声明对 `@sigma-plus/core` 的依赖。

3. **桌面宿主按清单授权**
   - 修改 `apps/desktop/src/main.ts`：只接受属于当前主窗口、主 frame 且来源为 `sigma://app/` 的请求。
   - 从当前启用的 UI 插件清单聚合 RPC 权限，创建带 `PermissionSet` 的桌面 UI Context，调用 RPC；每次调用重新读取启停状态，禁用后权限即时收回。
   - 不接受渲染进程自报调用方身份，不修改现有 `invokePlugin` 的调用形式，不迁移尚未处理的专用 IPC。

4. **补齐 MCP 权限声明并简化注册**
   - `plugins/mcp-client/plugin.json` 声明 `rpc:mcp-client:state`。
   - `plugins/mcp-catalog/plugin.json` 声明 `rpc:mcp-catalog:parse`。
   - `plugins/ui-mcp/plugin.json` 声明上述两项调用权限。
   - 两个 MCP 实现改用 Context 绑定注册，移除手传插件 ID 与类型断言；权限名由 RPC 注册表统一推导。

5. **测试与端到端验收**
   - 扩展 `packages/core/tests/plugin-rpc.test.ts`：授权成功、无权限/错误权限拒绝、拒绝时不执行、注册身份不可伪造、Schema 错误、注销与重注册。
   - 扩展 `plugins/mcp-client/tests/mcp-client.test.ts`：真实清单下的宿主、授权及未授权调用；卸载后操作消失。
   - 增加 UI manifest 权限保留与非法清单测试，并将 `packages/ui-bundler/tests/*.test.ts` 纳入根 `package.json` 测试命令。
   - 桌面 smoke 保留真实 RPC 调用，补充未授权操作拒绝检查；最后执行 `npm test`、`npm run typecheck`、`npm run desktop:smoke`。

## 完成标准

- 所有 RPC 操作都有明确、可校验的权限；无声明默认拒绝。
- 注册归属来自内核 Context，权限来自 Manifest，宿主不信任请求里的调用者 ID。
- MCP 功能与热重载正常，新增同类插件操作不需要修改主进程或 preload。
- 文档与代码不将当前同 realm 模式描述为插件间安全隔离。

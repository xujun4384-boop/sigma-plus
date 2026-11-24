# Sigma Plus UI 插件配置闭环

## Context

UI 插件目前即使有 `configSchema`，保存也会被主进程明确拒绝，启动时也没有配置注入。目标不是只解除这一行限制，而是完成“声明配置 → 自动生成表单 → 校验保存 → 对应插件即时重载 → 重启恢复”的完整闭环，并复用内核已有的配置规则。

## 实施步骤

1. **统一有效配置计算与清单传递**
   - 在 `packages/ui-bundler/src/index.ts` 保留 `configSchema`，允许 UI Profile 条目声明默认 `config`。
   - 复用 `deepMerge`、`applyDefaults`、`validateConfig`：合并 Profile 配置和用户覆盖，再补 Schema 默认值；桌面与纯 Web 预览使用同一函数。
   - `renderShellHtml` 向 Web 启动数据注入有效配置，保留现有 `<` 转义。

2. **允许桌面 UI 配置保存与下发**
   - 修改 `apps/desktop/src/main.ts`：`sigma:ui-config` 给每个启动条目附有效配置；`listHostPlugins` 给 UI 描述附 `config/configSchema`。
   - `sigma:plugins:set-config` 对 UI 插件执行与内核一致的严格 Schema 校验，写入现有 `UserProfileStore`，不重建内核。
   - 继续由 `profile.json` 保存用户覆盖；UI 启停和布局仍由 `UiStateStore` 管理，不混合职责。

3. **让插件读取自己的配置并即时重载**
   - 在 `packages/ui/src/slots.ts` 为 `UiContext` 增加 `getPluginConfig(id)`，返回只读配置；在 `browser.ts` 按启动条目的可信 id 建立配置映射，不依赖可被伪造的 definition id。
   - 在 `packages/ui/src/host.ts` 提供目标插件配置更新与重载：更新条目、卸载旧贡献、重新注册同一静态 definition，利用现有 Renderer 自动重建受影响界面。
   - 启停与配置重载按插件串行化，并使用代次防止延迟 import 覆盖新配置或重复注册。
   - `UiPluginAdmin.setConfig` 对 UI 插件先持久化，再重载目标插件；内核仍走原有流程。
   - `plugins/ui-settings/src/index.ts` 保存成功后刷新详情数据，显示新配置与即时生效状态。

4. **加入真实配置样例**
   - 在 `plugins/ui-layout-compact/plugin.json` 声明 `rightWidth` 数值配置（默认 340，范围 240–520）。
   - 在对应布局源码中通过 `context.getPluginConfig('ui-layout-compact')` 初始化右栏宽度；继续复用现有拖拽和可用窗口宽度钳制，不添加专用桥或业务白名单。

## 验证

- 扩展 UI Bundler 测试：Profile 默认配置、Schema 默认值、Web 启动注入与转义。
- 新增/扩展 UI Host 测试：配置按插件隔离、目标重载、配置变更、启停和异步加载竞态。
- 扩展桌面自检：在插件详情表单修改右栏宽度，保存后布局立即变化，非法值被拒绝，持久化数据可由用户配置存储恢复。
- 执行 `npm run typecheck`、`npm test`、`npm run desktop:smoke`。

## 完成标准

任何 UI 插件只需在 Manifest 声明 `configSchema`，即可自动获得设置表单、有效配置读取、保存、即时重载与重启恢复能力；不需要修改宿主业务代码。

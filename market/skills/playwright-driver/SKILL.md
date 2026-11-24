---
name: playwright-driver
description: 用 Playwright 驱动真实浏览器与 Electron 应用，做界面行为验证与需要登录态的端到端操作
whenToUse: 需要验证网页或 Electron 桌面应用的真实界面行为（按钮状态、字段生效、点击后变化、渲染效果），或需要在登录态下走一遍端到端流程自检时使用。纯文件读写、数据库查询、API 调用不要用这个技能。
---

# Playwright 驱动（playwright-driver）

用 Playwright 驱动真实 Chromium 浏览器或 Electron 桌面应用，做**界面行为验证**和**需要登录态的自动化操作**。

## 什么时候用

- 需要验证网页/桌面软件的实际界面行为（按钮是否置灰、字段是否生效、点击后状态是否变化）
- 需要确认渲染效果、布局是否错位
- 需要登录态才能操作，但没有可用 API 的场景
- 走一遍关键流程做端到端自检

**不适合**：单纯读写文件、查数据库、调 API —— 那些用专用工具更快更稳。

## 前置检查（先做这一步）

调用 `playwright_driver_status`：

```json
{"ok": true, "browserCache": {"dir": "...", "entries": ["chromium-1248", ...]}}
```

`ok: false` 时按返回的报错处理，常见两种：

| 报错 | 处理 |
| --- | --- |
| 找不到 Playwright 模块 | 让用户执行 `npm install -g playwright`，或在本 MCP 目录 `npm install playwright`，或设置 `PLAYWRIGHT_MODULE_PATH` |
| 找不到浏览器内核 | 让用户执行 `npx playwright install chromium` |

**不要自己动手装依赖**，把命令告诉用户。

## 标准工作流

```
status → open(或 launch_electron) → snapshot → click/fill(用 ref) → text/eval 断言 → close
```

1. **打开**：`playwright_driver_open` 传 url，拿到 `pageId`。要看到界面就传 `headless: false`。
   启动本地 Electron 应用用 `playwright_driver_launch_electron`，`executablePath` 传 exe 绝对路径，`args` 传应用目录。
   它会接管应用的**全部页面**（主窗口、`WebContentsView`、`BrowserView`、`<webview>`），返回 `appId` 和 `pages` 列表；
   `pageId` 不保证主窗口排第一，按 `url` / `title` 选，拿不准就先 `playwright_driver_list_pages`。

2. **看结构**：`playwright_driver_snapshot` 返回可交互元素数组，每项带 `ref`（如 `e5`）、`tag`、`text`、`id`、`disabled` 等。
   **后续一律用 ref 操作**，不要手写 CSS 选择器——选择器容易随页面改版失效，ref 是当次快照实测出来的。

3. **操作**：`playwright_driver_click` / `playwright_driver_fill` 传 `pageId` + `ref`。
   ref 失效（页面重渲染）就重新 snapshot 一次。
   按文本定位也是好办法：传 `text: "开始投递"`。

4. **断言**：`playwright_driver_text` 传 `attribute: "disabled"` 读属性，或 `playwright_driver_eval` 跑表达式拿结构化结果。
   读到的都是**实时状态**：`disabled` / `checked` 是 true/false，`value` 是当前输入值（不是 HTML 里的初始 attribute）。

5. **收尾**：`playwright_driver_close`，`pageId` 传 `all` 关全部。测试用的浏览器/app 不要留着。

## 常用示例

读某个按钮是否禁用：

```json
{"pageId": "p1", "selector": "#btn-scan-jobs", "attribute": "disabled"}
```

一次读多个控件的状态（比逐个 text 调用省 token）：

```json
{"pageId": "p1", "expression": "(() => { const ids=['jobs-limit','jobs-duration','btn-stop-scan']; return Object.fromEntries(ids.map(i=>{const el=document.getElementById(i); return [i, el?{disabled:el.disabled,value:el.value}:null]})) })()"}
```

等文案出现再断言：

```json
{"pageId": "p1", "text": "已手动停止", "timeoutMs": 60000}
```

启动 Electron 应用并读取某个页面的标题：

```json
// launch_electron
{"executablePath": "C:/app/node_modules/electron/dist/electron.exe", "args": ["C:/app"], "timeoutMs": 30000}
// 返回 { appId, pageId, pages: [{ pageId, url, title }, ...] }，从 pages 里挑目标
{"pageId": "el2", "expression": "(() => document.title)()"}
```

## 使用限制（重要）

- **Electron 内嵌页面已支持**。`launch_electron` 通过 CDP 接管全部页面，`WebContentsView` / `BrowserView` / `<webview>` 的内容都能单独 snapshot / click / fill / screenshot / close。
  页面 `close` 只关闭该页面；整块关掉应用用 `pageId: "all"`。
- 应用由驱动启动：`launch_electron` 会自己注入调试端口并持有子进程，驱动退出时会一并结束，不需要手动清理进程。
- 一个 MCP 进程内共享同一个 Chromium 实例，多页面用不同 `pageId` 隔离，cookie 按 context 隔离。
- `headless` 是浏览器级设置：从有头切到无头（或反向）会重启浏览器，已打开的页面全部失效，需要重新 `open`。
- 默认单步超时 15s，可用环境变量 `PW_DEFAULT_TIMEOUT_MS` 调整。
- 截图会消耗大量视觉 token，**只有 DOM 看不出问题、需要确认视觉效果时才截图**。优先 snapshot / text / eval。

## 排障

| 现象 | 排查 |
| --- | --- |
| ref 点击失败 | 页面重渲染了，重新 snapshot 拿新 ref |
| 元素一直不可见 | 用 `playwright_driver_wait` 等它出现；或在 snapshot 里确认它的 `box` 是否 0×0 |
| 无头模式下行为正常、有头不正常 | 可能受窗口尺寸影响，open 时显式传 `width` / `height` |
| Electron 拿不到窗口 | 应用可能先要等单实例锁或首次启动较慢，把 `timeoutMs` 调大 |

## 配置

无需 API Key。可选环境变量：

| 变量 | 用途 |
| --- | --- |
| `PLAYWRIGHT_MODULE_PATH` | 指定 playwright 包目录（自动查找失败时用） |
| `PW_DEFAULT_TIMEOUT_MS` | 单步默认超时，默认 15000 |
| `PLAYWRIGHT_BROWSERS_PATH` | 浏览器内核目录，非默认安装位置时设置 |

---
name: network-bridge
description: 操控用户真实浏览器：打开网页、点击、填表、读取页面、截图、管理标签页、查询收藏夹。
whenToUse: 需要在网页上完成交互（搜索、填表、提交、登录、点击按钮、读取页面内容），或需要用户真实浏览器里的登录态与收藏夹时使用。
---

# NetworkBridge 浏览器控制

通过 **network_bridge MCP server** 操控用户本机已安装的浏览器扩展。模型负责决策，扩展负责在真实浏览器里执行。

## 基本用法

调用 `network_bridge`，传一个 `actions` 数组，按顺序执行：

```json
{
  "actions": [
    {"action": "navigate", "url": "https://example.com"},
    {"action": "snapshot"},
    {"action": "smart_click", "text": "登录"},
    {"action": "wait", "duration": 1500},
    {"action": "snapshot"}
  ]
}
```

- 一次 3-5 步为宜；**一步失败即停止剩余步骤**。
- 如果这一批里没有 `snapshot` / `screenshot` / `get_page_text` 这类“看页面”的动作，服务端会自动补一次 `snapshot`。
- 每次调用返回 `{total, completed, stopped_early, results}`，`results` 里是每一步的结果。

## 强制规则

0. **优先 DOM，截图兜底**：能用 `snapshot` / `get_page_text` / `ax_snapshot` 看懂页面，能用 `ref` / `smart_click` 完成操作，就不要截图。只有这几种情况才用 `screenshot` / `analyze_screenshot`：
   - DOM 完全看不到内容（canvas、跨域 iframe、富文本/Shadow DOM 深处的渲染结果）；
   - 元素存在但反复点不上，且按下面的排查步骤仍无效；
   - 需要确认视觉状态（弹窗位置、遮挡关系、样式是否生效）。
   截图会消耗大量视觉 token，**不要连续截图**；截一张、看结论、继续用 DOM 操作。
1. **收藏夹优先**：用户说“去某个网站/查某种信息”时，先 `get_bookmarks` 搜收藏夹；有匹配站点就直接 `navigate` 到收藏夹里的真实 URL。
2. 收藏夹里没有合适站点时，才允许打开搜索引擎或默认网站。
3. 不要根据网站名称猜 URL。
4. 优先用 `snapshot` 返回的 `@eN` 引用操作；不要手写易变的 CSS selector。
5. 页面跳转、刷新、局部重排后 `@eN` 可能失效，必须重新 `snapshot`。

## 常用动作

| 动作 | 说明 | 参数 |
| --- | --- | --- |
| `navigate` | 打开 URL | `url`（必填），`newTab` |
| `snapshot` | 获取 DOM 结构化快照、`@eN` 引用和元素状态 | 无 |
| `ax_snapshot` | CDP 无障碍树，DOM 看不到内容时用 | `limit` |
| `find_element` | 按语义属性实时查找元素 | `text/id/ariaLabel/name/testid/placeholder/tag` |
| `smart_click` | 按语义属性查找并点击（推荐） | 同上 |
| `click` / `force_click` | 点击元素（多策略兜底） | `ref` 或 `selector` |
| `targeted_click` | 按文字/语义点击 | `query`, `limit` |
| `click_xy` | 按坐标点击 | `x`, `y` |
| `cdp_click` | CDP 真实鼠标点击，绕过遮挡/iframe | `ref`/`selector`/`x,y` |
| `fill` | 填写输入框/文本域/下拉框 | `ref` 或 `selector`, `value` |
| `cdp_type` | CDP 真实文本输入 | `ref/selector`（可省）, `text` |
| `keypress` / `cdp_keypress` | 按键 | `key`, `ref/selector`, 修饰键 |
| `select` | 下拉框选择 | `value` / `index` / `text` |
| `scroll_to` | 滚动到元素或坐标 | `ref/selector` 或 `x,y` |
| `hover` | 悬停元素 | `ref` 或 `selector` |
| `evaluate` / `inject_evaluate` | 执行 JS（隔离环境 / 主世界） | `script` |
| `get_page_text` / `get_page_html` / `get_page_title` | 读取页面 | 无 |
| `query_selector` | CSS 查询单个元素 | `selector` |
| `screenshot` | 截取可见区域，图片会直接返回给当前模型 | `format`, `quality` |
| `cdp_screenshot` | 截取完整页面（含视口外） | 同上 |
| `analyze_screenshot` | 截图并直接把图交给当前模型看 | `source`（visible/full）, `format`, `quality` |
| `wait` | 等待 | `duration`（毫秒，≤60000） |
| `list_tabs` / `new_tab` / `activate_tab` / `close_tab` | 标签页管理 | `url` / `tabId` |
| `get_bookmarks` | 搜索收藏夹 | `keyword`, `limit` |
| `highlight` / `clear_highlight` | 高亮/清除元素 | `ref/selector`, `color` |
| `inspect_all_elements` / `clear_inspect` | 全页元素扫描/清除选框 | `maxElements` |
| `site_memory_get` / `site_memory_put` | 站点操作记忆 | `entries` |
| `start_recording` / `stop_recording` | 录制用户操作 | 无 |

截图类动作不再走独立 vision 模型：图片会作为工具结果的一部分直接给当前模型，看不清楚时可以再截一次或换 `cdp_screenshot`。

## 点击失败 / 点不上时

根据 `snapshot` 返回的元素状态排查：

1. `covered=true`：被遮挡。看 `coveredBy` 是否是弹窗/遮罩；先关闭，或用 `cdp_click` 命中几何中心。
2. `inViewport=false`：先 `scroll_to` 再点。
3. `insideShadowDom=true`：优先 `cdp_click`，不行用 `evaluate`。
4. `insideIframe=true`：同域 iframe 可直接用 ref；跨域必须用 `cdp_click/cdp_type/cdp_keypress`。
5. `clickable=false`：用 `smart_click`/`targeted_click` 或 `click_xy`。
6. `disabled=true`：检查前置条件（表单、勾选协议）。
7. 连续失败：先重新 `snapshot` 确认最新 DOM；DOM 仍解释不了时才 `analyze_screenshot` 看一眼，再决定下一步。

## 弹窗 / 下拉菜单 / 浮动层

1. 先触发再快照：点击后 `wait 500-1500ms`，再 `snapshot`；hover 触发的菜单先 `hover` 再快照。
2. 有遮罩层时先关掉：按 Escape，或点关闭按钮/遮罩边缘。
3. 需要确认弹窗内容时用 `analyze_screenshot`（截图直接给模型看）。
4. 浮动层里的元素用 `cdp_click` / `cdp_type` 更稳。
5. toast 等自动消失的提示，出现后立刻 `get_page_text` 或截图。
6. 跨域 iframe、浏览器原生文件选择器/日期控件等能力有限，要明确告诉用户。

## 多标签页

`navigate` / `new_tab` 会锁定当前操作标签页。点击后可能新开标签页：

1. `click` 后 `wait 1-2s`，再 `list_tabs` 对比前后列表。
2. `activate_tab` 切到新标签页，`wait` 后 `snapshot`。
3. 操作完成后切回原标签页或关闭新标签页，避免堆积。

## 连接排查

调用 `network_bridge` 时如果扩展未连接，服务端会自动拉起浏览器后再执行（`NETWORK_BRIDGE_AUTO_LAUNCH=1` 时）：

1. 先在重连窗口内等待扩展自己连上（浏览器已开着但扩展 service worker 休眠时不必新开窗口）；
2. 仍无连接则依次尝试：`NETWORK_BRIDGE_BROWSER` 指定路径 → 上次实际连上的浏览器 → 系统默认浏览器 → 系统注册的其它可打开网页的浏览器（Windows 默认程序 / RegisteredApplications，不写死浏览器名称与路径）；
3. 哪个浏览器连上就记住哪个，下次优先用它，不依赖浏览器名称或安装路径。

扩展连不上时先调用 `network_bridge_status`：

- `extension_connected=false`：确认该浏览器已启用 NetworkBridge 扩展，且扩展里的 WebSocket 地址是 `ws://127.0.0.1:8765/ws/browser`；`browser` 字段会显示上次连上的浏览器。
- 多浏览器共存、自动拉起总选错时：用环境变量 `NETWORK_BRIDGE_BROWSER` 指定浏览器可执行文件路径。
- 返回端口占用错误：可能 Sigma 副本后端正在运行，先关闭它；或在 MCP 设置里改 `NETWORK_BRIDGE_PORT` 并同步修改扩展地址。

# sigma-crawler（卫星项目）

基于 **networkbridge** 的确定性网页采集管线：用 YAML 声明固定的浏览器操作序列（导航、点击、填表、等待），把页面 div 元素按 CSS 选择器扒成结构化数据。**全程零 LLM 介入**，产出标准化 JSON，供 Sigma Plus 封装 CLI 服务调用。

## 架构

```
crawler (CLI/库)
   │  WebSocket 直连（无 MCP、无 LLM）
   ▼
networkbridge 服务端  ws://127.0.0.1:8765/ws/control  ← 本项目为其新增的确定性控制端点
   │  转发 {id, action, params}
   ▼
浏览器扩展（真实浏览器里执行导航/点击/取 HTML）
```

- `src/bridge-client.mjs`：控制端点 WebSocket 客户端（Node ≥ 22 内置 WebSocket，无额外依赖）
- `src/pipeline.mjs`：YAML 管线加载、校验、确定性执行器（任一步失败立即中止）
- `src/extract.mjs`：CSS 选择器提取器，支持两种策略（见下）
- `src/cli.mjs`：命令行入口
- `pipelines/`：管线配置（YAML）
- `output/`：执行结果（`<管线名>-<时间戳>.json` + `-latest.json`）
- `test/fixtures/`：端到端测试页
- `.bridge/`：bridge 改造副本、诊断探针、本地静态测试服务器

## 依赖

- Node ≥ 22（内置 WebSocket）
- `yaml`、`cheerio`（共享依赖层 runtime_deps，已链接）

## 用法

```bash
node src/cli.mjs status                     # 检查桥控制端点状态
node src/cli.mjs list                      # 列出 pipelines/ 下所有管线
node src/cli.mjs validate pipelines/demo-page.yaml   # 校验 YAML 结构
node src/cli.mjs run pipelines/demo-page.yaml         # 执行管线，输出 JSON
node src/cli.mjs run <pipeline.yaml> --out <路径>     # 指定输出文件
```

退出码：0 成功；1 执行/连接失败；2 用法错误。

## 管线 YAML 规范

```yaml
name: 管线名
url: "http://起始地址"      # 可选，等价于首个 navigate 步骤
steps:
  - action: navigate
    params: { url: "..." }        # 参数也可与 action 平铺写，两种都支持

  - action: wait
    params: { duration: 800 }      # 毫秒

  - action: cdp_click              # 固定点击（见下方注意事项）
    params: { selector: "#btn" }   # 也可用 text/ref 等扩展支持的参数

  - action: fill                   # 填表
    params: { selector: "#kw", value: "关键词" }

  - action: extract                # 提取 div 元素（核心步骤）
    name: satellites               # 提取结果命名 → results.extracts[name]
    selector: ".item"              # CSS 选择器
    fields:                        # 字段规则：
      title: ".title"              #   ".子选择器" → 子元素文本
      desc: "$text"                #   "$text"    → 元素自身文本
      link: "@data-link"           #   "@属性名"  → 元素属性值
    strategy: html                 # 可选，默认 html；evaluate 为备选（受页面 CSP 限制）
```

支持的动作：navigate / wait / click / cdp_click / force_click / smart_click / fill /
select / keypress / scroll_to / hover / get_page_text / get_page_html / get_page_title /
list_tabs / activate_tab / new_tab / close_tab / screenshot / evaluate 等（与 networkbridge 扩展能力对齐）。

## 关键注意事项（实测结论）

1. **导航后必须加 wait**：页面加载/内容脚本就绪前点击会挂起，建议 navigate 后固定加 `wait 800ms`；公网复杂页面建议 1500ms 以上。
2. **点击优先用 `cdp_click`**：扩展的 DOM 点击路径（click/force_click/smart_click）在实测中会无响应挂起；`cdp_click`（CDP 真实鼠标点击）稳定可靠，固定 pipeline 推荐使用。注意：元素被遮挡时 cdp_click 可能报 "Could not compute box model"，此时改用按键提交（见下）。
3. **表单提交优先用按键**：实测百度搜索，`cdp_keypress Enter`（在输入框内按键）比点击提交按钮更稳定，且能规避按钮被遮挡导致的 box model 错误。
4. **提取默认走 html 策略**：通过 `get_page_html` 拉整页 HTML 后在 Node 本地用 cheerio 解析，不受页面 CSP 限制；`evaluate` 策略仅适用于无 unsafe-eval 限制的页面。
5. **扩展卡死恢复**：若所有内容脚本动作（snapshot/get_page_title）超时，重启浏览器即可（扩展保活会自动重连回桥）。浏览器级动作（list_tabs/navigate/wait）不受影响，可先用它们确认状态。
6. **选择器要防随机后缀**：大站常用带随机后缀的 class（如 `weather-main_lecpj`），直接写全类名会失效；用 CSS 子串选择器（`[class*="weather-main"]`）匹配前缀可稳定命中。注意子串选择器可能命中嵌套父子元素，提取结果会出现内容包含的重复项，可按需过滤。

## 输出格式

```json
{
  "pipeline": "管线名",
  "started_at": "ISO 时间",
  "finished_at": "ISO 时间",
  "duration_ms": 耗时,
  "steps": [ { "index": 0, "action": "navigate", "success": true, "data": {} } ],
  "extracts": { "satellites": { "count": 3, "items": [ { "title": "...", "link": "..." } ] } },
  "ok": true
}
```

失败时 `ok: false` 且带 `error: { step, action, error }`，定位到具体步骤。

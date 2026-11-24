# Sigma Plus 交接文件

更新时间：2026-11-20

## 1. 这次做了什么

把联网搜索从一个合并包拆成两个完全独立的市场能力包，并补齐 MCP / 技能的管理入口。

### 市场拆分

`market/catalog.json` 里现在有两个条目：

| 包 id | 显示名 | MCP server id | 工具 | 技能 |
| --- | --- | --- | --- | --- |
| `kimi-search` | Kimi 搜索 | `kimi-search` | `kimi_web_search` | `market/skills/kimi-search` |
| `deepseek-search` | DeepSeek 搜索 | `deepseek-search` | `deepseek_web_search` | `market/skills/deepseek-search` |

- 每个包都是「1 个 MCP 组件 + 1 个技能组件」，可以单独安装、启停、卸载。
- 旧的 `web-search` 合并包、`market/skills/web-search` 已删除。
- MCP server 实现仍是 `mcp/web-search/index.mjs`，通过两个环境变量锁定引擎：
  - `WEB_SEARCH_PROVIDER=kimi|deepseek`
  - `WEB_SEARCH_STRICT_PROVIDER=1`
- strict 模式下缺 Key 只返回本引擎的配置提示，不会回退到另一个引擎。
- 两个包的 Key 分别是 `${credential:KIMI_API_KEY?}` 和 `${credential:DEEPSEEK_API_KEY?}`（末尾 `?` 表示可选）。

### MCP 设置页

文件：`plugins/ui-mcp/src/index.ts`

- 已安装的每个 server 行都有「启用/停用」，停用后显示“已停用，不会注册工具”。
- 每个 server 的凭据独立显示：`KIMI_API_KEY：已配置` / `DEEPSEEK_API_KEY：未配置（可选）`。
- 已配置的 Key 也可以覆盖修改，并新增「清除」。
- 新增 IPC：`apps/desktop/src/main.ts` 的 `sigma:credentials:delete`、`apps/desktop/src/preload.ts` 的 `deleteCredential`、`packages/ui/src/slots.ts` 的 `UiHostBridge.deleteCredential`。

### 技能设置页

文件：`plugins/ui-skills/src/index.ts`，已注册到 `profiles/ui.json`。

- 列出所有发现的技能：名称、描述、来源路径、启用状态。
- 每行可「启用/停用」；停用后不会进入模型技能目录，`skill` 工具也会拒绝加载。
- 市场安装的技能标「市场安装」，不提供删除按钮，避免和安装记录不一致。
- 非市场技能（项目目录、`~/.sigma-plus/skills`、`~/.agents/skills`）提供「移除」，确认后删除磁盘文件。

### skill-filesystem

文件：`plugins/skill-filesystem/src/index.ts`、`plugins/skill-filesystem/plugin.json`

- 配置新增 `disabled: string[]`，停用名单持久化到插件配置。
- 新增 RPC：
  - `list`：返回全部技能（含停用），字段含 `enabled`、`baseDir`、`managed`。
  - `set-enabled`：启用/停用。
  - `remove`：删除技能文件/目录；市场安装目录 `<home>/skills` 内的技能拒绝删除。
- 删除安全约束：
  - 只允许删除扫描根之内的技能，且不能等于扫描根。
  - 符号链接/junction 只删链接本身。
  - 删除前 UI 会二次确认。
- `plugin.json` 增加 `rpc:skill-filesystem:list`、`rpc:skill-filesystem:set-enabled`、`rpc:skill-filesystem:remove` 权限。
- `ui-skills/plugin.json` 同步声明这三个权限。

### tool-skill

文件：`plugins/tool-skill/src/index.ts`

- 未知技能提示改成「不存在或已停用」，避免用户误以为技能还在。

## 2. 验证结果

以下命令均通过：

```powershell
cd C:\Users\Landis\Desktop\Sigma_Plus
npm run typecheck
npm test
npm run desktop:smoke
```

- `npm test`：235 个测试全部通过。
- `npm run desktop:smoke`：`SMOKE_OK`。
- 市场安装器模拟验证过：两个包各自产生 1 个 MCP + 1 个技能，profile 里出现两个独立 server。

## 3. 接下去要做的事

### 3.1 真机验收

1. 重新启动 `npm run desktop`（或重启应用），让 `profiles/ui.json` 和插件清单重新加载。
2. 打开市场，刷新后应看到「Kimi 搜索」和「DeepSeek 搜索」两个条目。
3. 分别安装需要的包：
   - 只装 Kimi：MCP 面板只出现 `kimi-search` 一行，只显示 `KIMI_API_KEY`。
   - 只装 DeepSeek：只出现 `deepseek-search` 一行，只显示 `DEEPSEEK_API_KEY`。
   - 两个都装：两行独立，可分别启停、分别改 Key。
4. 检查技能页：
   - 新安装的技能应显示「市场安装」，没有「移除」按钮。
   - 旧的 `web-search`、`tavily-search` 若仍在（来自 `~/.agents/skills`），应显示来源路径并可「移除」。
5. 检查模型侧技能目录：停用/移除后，下一步不应再看到该技能；`skill` 工具仍会保留（它是加载器本身）。
6. 卸载某个包：对应 MCP server 和技能应同时消失。

### 3.2 可能需要跟进的点

- 如果市场页仍显示旧 `web-search`：先刷新/重开市场页；旧安装记录需要先在市场卸载。
- 如果技能页看到的 `web-search` 在 `~/.agents/skills`：那是历史外部目录，不是这次市场安装的，用「移除」清掉即可。
- 如果「内核工具」页仍显示 `skill`：这是正常的，`skill` 是技能加载工具；具体技能在「技能」页管理。
- 如果清理 Key 后仍显示「已配置」：说明环境变量或 `.env` 里还有同名 Key，托管存储的清除不会影响它们。

## 4. 关键文件索引

- `market/catalog.json`
- `market/skills/kimi-search/SKILL.md`
- `market/skills/deepseek-search/SKILL.md`
- `mcp/web-search/index.mjs`
- `plugins/ui-mcp/src/index.ts`
- `plugins/ui-skills/src/index.ts`
- `plugins/ui-skills/plugin.json`
- `plugins/skill-filesystem/src/index.ts`
- `plugins/skill-filesystem/plugin.json`
- `plugins/tool-skill/src/index.ts`
- `profiles/ui.json`
- `apps/desktop/src/main.ts`
- `apps/desktop/src/preload.ts`
- `packages/ui/src/slots.ts`
- `plugins/mcp-client/tests/web-search.test.ts`
- `plugins/skill-filesystem/tests/skills.test.ts`

## 5. 当前运行态提醒

- 开发环境的内核 home 是 `Sigma_Plus/.sigma-plus`，市场技能安装在 `Sigma_Plus/.sigma-plus/skills`。
- 本机 `C:\Users\Landis\.agents\skills` 下还有历史技能（含 `web-search`、`tavily-search`），它们不归当前市场管理，需要在技能页手动「移除」。
- 现有 `credentials.json` 中 `KIMI_API_KEY`、`DEEPSEEK_API_KEY` 都已存在，新装的 server 会直接显示「已配置」。

## 6. 克隆后如何恢复环境

仓库只保留源码与运行必需的静态资产，以下内容不入库，需要在新环境自行生成：

| 未入库 | 原因 | 恢复方式 |
| --- | --- | --- |
| `node_modules/`（含各 workspace 子目录） | 体积大，可由锁文件还原 | `npm install` |
| `.sigma-plus/` | 本地运行态：会话日志、托管凭据、市场安装的插件与技能、视频运行时 | 首次启动自动重建；需要时从市场重新安装 |
| `apps/desktop/dist/` | 构建产物 | `npm run desktop` 会先构建 |
| `__pycache__/`、`*.pyc` | Python 字节码 | 运行时自动生成 |
| `mcp/office/assets/kimi_ppt_dsl.pyz` | 约 250MB，超过 GitHub 单文件 100MB 上限 | 从原环境手动复制到同一路径；缺失时 `convert_pptx` 会明确报错 |
| `market/skills/sy-style-new20/fonts/*.otf`、`*.ttf` | 约 48MB，稳定推送体积过大 | 见下方字体清单，放回 `fonts/` 同名即可；`fonts/fonts.json` 已随仓库提供 |
| `.env`、`credentials.json` | 凭据 | 在设置 → 模型 / MCP 里重新填 Key |

`sy-style-new20` 缺失字体清单（全部 OFL/开源协议，许可证已随仓库保留）：

| 文件 | 来源 |
| --- | --- |
| `NotoSansCJKsc-Regular.otf` / `-Medium.otf` / `-Bold.otf` | Google Noto Sans CJK SC（思源黑体） |
| `Inter-Regular.otf` / `-Medium.otf` / `-SemiBold.otf` / `-Bold.otf` | Inter |
| `DejaVuSansMono.ttf` / `-Bold.ttf` | DejaVu Sans Mono |
| 其余 `fonts.json` 中登记的字体 | 按 `fonts/LICENSES.md` 对应协议获取 |

缺字体时渲染不会报错中断，只在控制台提示「这个字体会被系统字体代替，画面可能不一样」。

补充依赖：

- Python MCP `mcp/office` 需要：`pip install python-docx python-pptx openpyxl Pillow PyMuPDF ruamel.yaml`（仓库未附带 requirements 文件）。
- Python MCP `mcp/amap-video` 只用标准库，外部依赖是 PATH 中的 `ffmpeg`。
- `market/skills/sy-style-new20`：先 `npm install` 安装 playwright，再执行 `npm run setup` 下载 Chromium；字体已随仓库提供；合成依赖 `ffmpeg`。
- 视频运行时（`.sigma-plus/runtimes/video`）由应用按需下载，不属于源码。


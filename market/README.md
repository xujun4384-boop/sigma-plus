# Sigma 插件市场（静态版）

第一期是**纯静态市场**：清单与包都在本地仓库里，安装器直接读目录；不需要服务器。
以后托管到 OSS/CDN 时，只把清单条目的 `source.dir` 换成 `source.url + sha256`，客户端不用改。

## 目录结构

```
market/
├── catalog.json              # 官方清单（随仓库发布）
└── packages/
    └── <id>-<version>/
        ├── plugin.json       # entry 指向 ./dist/index.mjs
        ├── dist/index.mjs    # esbuild 打好的单文件入口（已包含 @sigma-plus/core）
        └── …                 # 可选资源：模板、图标、skill.md 等
```

## 打包

```sh
npm run pack:plugin -- plugins/<plugin-id>
```

脚本会：

1. 校验 `plugin.json`（id/name/version/kind 必填）；
2. 用 esbuild 把入口打成单文件 ESM（`dist/index.mjs`），不打包 `node_modules`；
3. 复制运行期资源（跳过 `src/`、`tests/`、`package.json`、`tsconfig`、`*.test.ts`）；
4. 生成 `market/packages/<id>-<version>.tar.gz` 与 `sha256`；
5. 把条目合并进 `market/catalog.json`（同 id 覆盖，按 id 排序）。

## 清单条目

市场的最小单位是**能力包**：一个包可以同时带 MCP、技能和插件，用户只安装一次，
组件由安装器按类型落地；卸载时按安装记录精确清理。

```json
{
  "id": "fengniao",
  "name": "风鸟企业查询",
  "version": "0.1.0",
  "description": "企业工商、股东、风险等 12 类查询",
  "permissions": ["…"],
  "components": [
    { "type": "mcp", "config": { "id": "fengniao", "command": "node", "args": ["…"], "env": { "FENGNIAO_API_KEY": "${credential:FENGNIAO_API_KEY}" } } },
    { "type": "skill", "source": { "dir": "skills/fengniao" } }
  ]
}
```

- `plugin` / `skill` 组件用 `source.dir` 或 `source.url + sha256`；`skill` 目录里必须有 `SKILL.md`。
- `mcp` 组件只声明 `servers` 配置，安装器会写入 `mcp-client`，卸载时按 id 移除；配置里可用 `${credential:NAME}` 与 `${projectRoot}` / `${homeDir}` 占位符。
- Python 写的 MCP server 必须在启动时把 stdin/stdout 切到 UTF-8（或在 `env` 里设置 `PYTHONUTF8=1` / `PYTHONIOENCODING=utf-8`）。中文 Windows 默认 GBK，不处理会让中文路径的 `tools/call` 直接解析失败。
- `dir` 相对清单文件解析；托管后换成 `url + sha256`。
- `permissions` 会在安装页展示，用户确认后才安装。
- `kind: ui`（浏览器界面代码）被安装器拒绝：市场插件只能通过 `plugin.json` 的声明式 `ui` 提供界面。
- 旧格式（条目顶层直接写 `source`）会归一化成单个 `plugin` 组件，已有清单不用改。

## 导入上游技能

上游技能保持原样，不改写成插件或 Python BaseTool；`SKILL.md` + `scripts/` + `references/` 一起装。

```sh
npm run import:skill -- --source "C:\path\to\skill" [--id <id>] [--name <名称>] [--version <版本>] [--force]
```

- 默认从 `SKILL.md` 读取 `name` / `description`，`id` 自动转成 kebab-case；大小写不统一的 `skill.md` 会被规范成 `SKILL.md`。
- 复制时跳过 `.git`、`node_modules`、`__pycache__`、`*.pyc` 等，不改脚本内容。
- 导入后在 `market/catalog.json` 合并一个 `skill` 组件的能力包；同 id 已存在时需要 `--force`。
- 上游脚本需要的 pip/npm 依赖应写进 `SKILL.md`；市场页展示权限，用户确认后再安装。

## 安装与发现

- 插件组件安装到 `<home>/plugins/<id>`，技能组件安装到 `<home>/skills/<id>/SKILL.md`。
- 安装记录写在 `<home>/market-installed.json`；安装全部成功后才记录，失败会回滚已落地组件。
- 技能目录会被 `skill-filesystem` 默认扫描（`<home>/skills`），不需要额外配置。
- 内核启动时与内置插件目录一起扫描；安装/卸载后宿主自动重建内核。
- 配置了 `plugin-market.sources` 时优先使用配置的清单；否则读取本仓库的 `market/catalog.json`。

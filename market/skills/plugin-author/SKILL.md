---
name: plugin-author
description: 教模型在 Sigma Plus 中创建 Skill 与 MCP：使用 author_* 工具写市场目录、登记 catalog、校验语法，不自动安装。
whenToUse: 用户要求新增/修改一个技能、MCP 工具、市场能力包，或让模型自己扩展 Sigma Plus 时使用。
---

# Sigma Plus 插件作者（plugin-author）

用 **plugin-author MCP** 的 `author_*` 工具来创建 Skill / MCP。不要用 shell 或任意文件写入绕过它。

## 权限边界

- 只能写：
  - `market/skills/<id>/`
  - `mcp/<id>/`
  - `market/catalog.json`
- 不提供任意 shell；校验只做语法检查。
- **不会自动安装**。写完登记后，让用户去 MCP/市场页面手动安装。

## 工具

| 工具 | 用途 |
| --- | --- |
| `author_skill_create` | 创建/覆盖 `market/skills/<id>/SKILL.md` |
| `author_mcp_create` | 创建 Node MCP 脚手架 `mcp/<id>/index.mjs`（含 ping 工具） |
| `author_mcp_write_file` | 在 `mcp/<id>/` 内写多文件实现 |
| `author_catalog_register` | 写入/更新 `market/catalog.json` 的组件、env、权限、settingsSchema |
| `author_validate` | 校验 id、文件、frontmatter、MCP 语法、catalog |
| `author_status` | 查看工作目录与工具 |

## 先判断做哪一种

| 需求 | 做法 |
| --- | --- |
| 只是提示词、流程、工具使用说明 | 只做 Skill |
| 需要调用外部 API、执行确定性操作、返回结构化结果 | 做 MCP + Skill |
| 需要长时间任务 | MCP，配置 `timeout_ms`，必要时 0（不设超时） |

## 标准流程：MCP + Skill

1. **定 id**：kebab-case，如 `weather-pro`。id 同时用于目录、工具前缀前缀和 catalog。
2. **创建 MCP 脚手架**：
   ```json
   {"id": "weather-pro", "name": "天气 Pro", "description": "按城市查天气", "tool_name": "weather_pro_query"}
   ```
3. **写实现**：用 `author_mcp_write_file` 覆盖 `index.mjs` 或新增 `lib/*.mjs`。
   - 一个 MCP 至少要有 `initialize`、`tools/list`、`tools/call`、`ping`。
   - stdout 只能输出协议 JSON，日志写 stderr。
   - 工具错误返回 `isError: true`，不要让进程崩溃。
   - 密钥从 `process.env` 读取，绝不写死。
4. **创建 Skill**：`author_skill_create`，写清楚工具名、参数、示例、配置和注意事项。
5. **登记市场**：
   ```json
   {
     "id": "weather-pro",
     "name": "天气 Pro",
     "description": "按城市查天气",
     "permissions": ["network:api.example.com"],
     "env": {"WEATHER_API_KEY": "${credential:WEATHER_API_KEY?}"},
     "settings_schema": [
       {"credential": "WEATHER_DEFAULT_CITY", "label": "默认城市", "type": "text"}
     ],
     "runtime": "node",
     "tool_prefix": "",
     "timeout_ms": 120000
   }
   ```
6. **校验**：`author_validate` 传 id，确认 `ok: true`。
7. **告诉用户**：已写入市场，重启/刷新后在 MCP 或市场页面安装；不要声称已经安装。

## 标准流程：只做 Skill

1. `author_skill_create`：frontmatter 的 `description` 和 `whenToUse` 必须具体。
2. `author_catalog_register`：`include_mcp: false`，`include_skill: true`。
3. `author_validate` 校验。
4. 让用户手动安装。

## Skill 写作约定

- frontmatter 三行：`name`、`description`、`whenToUse`。
- 正文先写“什么时候用”，再写工具/参数/示例/配置/注意。
- 工具名必须和 MCP 实际注册名一致。
- 不要写“自动安装”“自动运行 shell”这类能力。

## MCP 写作约定

### 工具 schema

```js
{
  name: 'weather_pro_query',
  description: '按城市查天气',
  inputSchema: {
    type: 'object',
    required: ['city'],
    additionalProperties: false,
    properties: {
      city: { type: 'string', description: '城市名' }
    }
  }
}
```

- 工具名用 snake_case；如果 catalog 的 `tool_prefix` 为空，工具名自己带前缀。
- `additionalProperties: false`，避免模型传错参数被静默忽略。

### 凭据

- 环境变量密钥用 `${credential:NAME?}`（末尾 `?` 表示可选）。
- **密钥只放 `env`，不要写进 `settings_schema`**。`settings_schema` 只用于默认模型、端点、超时这类非敏感配置，否则 API Key 会在配置面板里明文回显。
- `settings_schema` 只支持这些字段：`credential`、`label`、`type`、`allowCustom`、`customPlaceholder`、`placeholder`、`help`、`options`。不要写 `required` 等额外字段，否则 mcp-client 配置校验会失败，整个内核可能起不来。
- 不要把 Key 写进代码、日志、返回文本。
- 缺少 Key 时返回可操作的配置提示。

### 长任务

- catalog 的 `timeout_ms` 控制单次工具调用超时；`0` 表示不设超时。
- MCP 自己也要设置合理的内部超时，避免无限等待。

### 错误

- HTTP 非 2xx、业务错误码、空响应都要转成可读中文错误。
- 不要把所有错误都吞成 `ok: true`。

## 校验清单

- [ ] id 是 kebab-case，目录与 id 一致
- [ ] MCP `node --check` 通过
- [ ] Skill frontmatter 完整
- [ ] catalog 条目有 components，文件路径存在
- [ ] 密钥全是 `${credential:...}`，没有硬编码
- [ ] 权限标签与实际网络访问一致
- [ ] `author_validate` 返回 `ok: true`
- [ ] 明确告诉用户：需要手动安装

## 不要做

- 不要自动执行 `npm install`、`pip install` 或任意 shell。
- 不要把凭据写入 `market/catalog.json` 或技能正文。
- 不要覆盖用户已有包，除非用户明确要求并传 `overwrite: true`。
- 不要在未校验的情况下声称“已安装”或“已生效”。

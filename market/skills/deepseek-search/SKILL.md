---
name: deepseek-search
description: DeepSeek Search 联网搜索：支持 site:/after: 等搜索语法，返回带标题、链接和摘要的结果。
whenToUse: 需要实时信息且要精确控制范围（站点、时间、语言、精确短语、排除词）时使用；普通自然语言搜索优先用 kimi-search。
---

# DeepSeek 搜索

用 `deepseek_web_search` 工具联网搜索。它由「DeepSeek 搜索」这个 MCP server 提供，和 Kimi 搜索是两个独立安装、独立启停的包。

## 调用

```json
{ "query": "site:github.com agent runtime after:2025-01-01", "limit": 5 }
```

- `query`：搜索词，1–128 字；必填。
- `limit`：返回条数，默认 5，最大 10。
- 不要传 `provider`：这个工具只走 DeepSeek。

## 搜索语法

- `site:github.com`、`-site:example.com`
- `"精确短语"`、`-广告`
- `lang:zh,en`
- `after:2025-01-01`、`before:2026-06-01`

## Key 与开关

- Key 名：`DEEPSEEK_API_KEY`，在 设置 → MCP 里对应 `deepseek-search` 这一行填写。
- 工具不存在或提示 Key 未配置时：说明 server 被停用/卸载，或 Key 没填；提示用户到 MCP 面板处理，不要反复重试。
- 普通关键词搜索优先用「Kimi 搜索」；不要为了绕过 Key 问题反复换引擎。

## 使用规则

1. 先搜 5 条；需要更全时再提到 10，不要一次拉满。
2. 摘要只用来判断相关性；回答里引用事实时保留原始 URL，写成 Markdown 链接。
3. 搜索结果可能过期或冲突：重要结论交叉验证，至少看两个来源。
4. 搜不到就明确说没找到，换关键词或调整语法再试一次；不要编造结果。
5. 需要网页正文时，先打开结果链接；不要凭标题猜内容。

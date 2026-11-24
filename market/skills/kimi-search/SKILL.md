---
name: kimi-search
description: Kimi Search 联网搜索：查询最新新闻、事实、技术文档、论文与公开页面，返回带标题、链接和摘要的结果。
whenToUse: 需要实时信息、验证事实、查找权威来源或为写作/报告收集素材时使用；单次搜索、轻量快速。需要 site:/after: 等精确语法时改用 deepseek-search。
---

# Kimi 搜索

用 `kimi_web_search` 工具联网搜索。它由「Kimi 搜索」这个 MCP server 提供，和 DeepSeek 搜索是两个独立安装、独立启停的包。

## 调用

```json
{ "query": "DeepSeek V4 模型 发布", "limit": 5 }
```

- `query`：搜索词，1–128 字；必填。
- `limit`：返回条数，默认 5，最大 10。
- 不要传 `provider`：这个工具只走 Kimi。

## Key 与开关

- Key 名：`KIMI_API_KEY`，在 设置 → MCP 里对应 `kimi-search` 这一行填写。
- 工具不存在或提示 Key 未配置时：说明 server 被停用/卸载，或 Key 没填；提示用户到 MCP 面板处理，不要反复重试。
- 需要 DeepSeek 的语法能力时，让用户安装/启用「DeepSeek 搜索」，而不是在这里绕。

## 使用规则

1. 先搜 5 条；需要更全时再提到 10，不要一次拉满。
2. 摘要只用来判断相关性；回答里引用事实时保留原始 URL，写成 Markdown 链接。
3. 搜索结果可能过期或冲突：重要结论交叉验证，至少看两个来源。
4. 搜不到就明确说没找到，换关键词再试一次；不要编造结果。
5. 需要网页正文时，先打开结果链接；不要凭标题猜内容。

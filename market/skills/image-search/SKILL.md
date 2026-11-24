---
name: image-search
description: 按关键词搜索互联网图片，返回图片 URL、来源页、尺寸、清晰度、水印与分类，并把前几张图作为附件给模型看。
whenToUse: 用户要找参考图、配图、产品图、新闻图、封面图、素材图，或需要“找几张图看看”时使用。
---

# 图片搜索

通过 **image-search MCP server** 调用火山引擎豆包搜索的 image 接口。默认单次最多 **5 张**，中文索引好，国内直连。

## 基本用法

调用 `image_search`，最少只传 `query`：

```json
{"query": "科技感 PPT 封面背景图", "count": 5, "orientation": "landscape", "preview": true}
```

返回两部分：

1. 文本 JSON：`results[]`，每项包含 `title`、`image_url`、`page_url`、`site`、`width`、`height`、`shape`、`clarity`、`category`、`watermark`。
2. 图片附件：前 1-3 张图直接作为图片给你看，`preview.attached` 是附件对应的结果序号。

## 查询词

- 用“具体主体 + 场景/风格”描述，例如“极简科技感蓝色 PPT 封面背景”，不要只写“图”。
- 中文查询优先；需要海外素材时可以换英文再搜一次。
- 一次只搜一个意图；不要在一个 query 里堆多个并列需求。
- 结果太少：去掉尺寸/形状限制，换更常见的词；结果太杂：加场景、颜色、风格、`site` 倾向。

## 结果怎么选

1. 先看附件预览，不要只看标题。
2. 优先选 `clarity` 为“清晰”、`watermark=false`、尺寸满足用途的图。
3. 需要原图时打开 `page_url` 回源，不要假设 `image_url` 一定可下载。
4. 附件下载失败（防盗链/失效）时换一张，或把 `preview` 关掉只拿 URL。

## 版权与边界

- 豆包搜索 **不返回许可证**。商用、公开发布、二次分发前必须打开来源页核对授权；不要对用户说“可以免费商用”。
- 不生成图片，也不做以图搜图；用户要“以图搜图”时说明当前不支持。
- 单次最多 5 张；要更多就换查询词多次搜索。
- 不保证原图可访问、不保证分辨率、不保证无水印；结果里的 `image_url` 可能随时间失效。
- 不要编造图片 URL、标题或来源；没搜到就如实说没找到，并给换词建议。

## 排查

搜索报错时先调用 `image_search_status`：

- `key_configured=false`：在 MCP 设置里给 image-search 填 `VOLCENGINE_SEARCH_API_KEY`。
- 提示未开通【web搜索】：到火山引擎控制台开通「豆包搜索 / 联网搜索」的 image 搜索。
- 返回空结果：换更短的词、去掉 `orientation`/尺寸过滤后重试。

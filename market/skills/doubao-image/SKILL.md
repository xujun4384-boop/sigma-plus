---
name: doubao-image
description: 豆包 Seedream 生图（火山引擎 Ark）：文生图、图生图、多图融合，支持 1K/2K/4K 与自定义尺寸，生成后保存到本地并作为附件返回。
whenToUse: 用户要画图、生成插画/海报/配图/概念图，或需要基于参考图做图生图、多图融合、风格迁移时使用。
---

# 豆包生图（doubao-image）

由 **doubao-image MCP server** 提供能力，工具前缀 `doubao_image_`。

## 工具

| 工具 | 用途 |
| --- | --- |
| `doubao_image_generate` | 文生图 / 图生图 / 多图融合，保存图片并返回附件 |
| `doubao_image_status` | 查看模型、端点、Key 是否配置 |

## 参数

- `prompt`（必填）：画面描述。写清主体、场景、构图、光线、色彩、风格、画幅，效果更稳定。
- `output_dir`（必填）：保存目录，绝对路径或相对当前工作目录；目录会自动创建。
- `images`（可选）：参考图列表，最多 14 张；每项支持本地路径、http(s) URL、`data:image/...;base64`。
- `size`（可选，默认 `2K`）：`1K` / `2K` / `4K`，或宽x高，如 `2048x1152`。
- `model`（可选）：不填用 MCP 配置里的模型。
- `watermark`（可选，默认 `false`）：是否加 AI 水印。
- `preview`（可选，默认 `true`）：是否把生成图作为附件返回。

## 示例

```json
{"prompt": "一只橘猫趴在洒满阳光的木窗台上，浅景深，温暖治愈，高清摄影", "output_dir": "assets/images", "size": "2K"}
```

```json
{"prompt": "把这张产品图改成极简白色背景、柔和棚拍光，保留产品细节", "output_dir": "assets/images", "images": ["assets/product.png"]}
```

```json
{"prompt": "把这三张角色参考图融合成同一画风的四人合影，赛博朋克城市夜景", "output_dir": "assets/images", "images": ["a.png", "b.png", "c.png"], "size": "2048x1152"}
```

## 返回

`doubao_image_generate` 返回 JSON：`file_path`、`file_name`、`mime_type`、`bytes`、`mode`（`text_to_image` / `image_to_image`）、`reference_count`、`attached`。同时把生成的图片作为图片附件返回。

文件名由工具生成（时间戳 + 随机串），不会覆盖已有文件。

## 配置

- **API Key（必填）**：`DOUBAO_IMAGE_API_KEY`，在 MCP 设置 → 豆包生图 → 凭据 中填写。获取地址：火山引擎控制台 → Ark → API Key 管理（`console.volcengine.com/ark`）。
- **默认模型（可选）**：在 MCP 设置 → 豆包生图 → 配置 中选择或填写账号已开通的 Seedream 模型 ID。
- **服务端点（可选）**：默认 `https://ark.cn-beijing.volces.com/api/v3`，一般不用改。

Key 缺失时工具会返回明确提示，先让用户配置再调用。不要把 Key 写进提示词或对话。

## 注意

- 生图消耗 API 额度，批量生成或大尺寸生成前先向用户确认。
- 图生图的参考图建议清晰、主体完整；单张不超过 10MB。
- 生成结果受模型与提示词影响，需要稳定风格时在提示词里固定风格词与画幅。

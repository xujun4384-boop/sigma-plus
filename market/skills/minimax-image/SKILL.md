---
name: minimax-image
description: MiniMax 生图：文生图与单张参考图的图生图（角色一致性），按比例输出，生成后保存到本地并作为附件返回。
whenToUse: 用户要画图、生成插画/海报/配图，或需要基于一张参考图保持角色/主体一致性时使用。
---

# MiniMax 生图（minimax-image）

由 **minimax-image MCP server** 提供能力，工具前缀 `minimax_image_`。

## 工具

| 工具 | 用途 |
| --- | --- |
| `minimax_image_generate` | 文生图 / 单图参考的图生图，保存图片并返回附件 |
| `minimax_image_status` | 查看模型、端点、Key 是否配置 |

## 参数

- `prompt`（必填）：画面描述。写清主体、场景、构图、光线、色彩、风格与画幅。
- `output_dir`（必填）：保存目录，绝对路径或相对当前工作目录；目录会自动创建。
- `images`（可选）：参考图列表，**只使用第一张**；每项支持本地路径、http(s) URL、`data:image/...;base64`。
- `size`（可选，默认 `1:1`）：比例，支持 `1:1` / `16:9` / `4:3` / `3:2` / `2:3` / `3:4` / `9:16` / `21:9`。
- `model`（可选）：不填用 MCP 配置里的模型。
- `watermark`（可选，默认 `false`）：是否加 AI 水印（`aigc_watermark`）。
- `preview`（可选，默认 `true`）：是否把生成图作为附件返回。

## 示例

```json
{"prompt": "雨夜霓虹街头的侦探剪影，电影感，胶片颗粒，冷蓝与洋红对比", "output_dir": "assets/images", "size": "16:9"}
```

```json
{"prompt": "保持这个角色的五官和服装，生成她在海边看日落的半身像，柔和逆光", "output_dir": "assets/images", "images": ["assets/character.png"], "size": "3:4"}
```

## 返回

`minimax_image_generate` 返回 JSON：`file_path`、`file_name`、`mime_type`、`bytes`、`aspect_ratio`、`mode`（`text_to_image` / `image_to_image`）、`reference_count`、`attached`。同时把生成的图片作为图片附件返回。

文件名由工具生成（时间戳 + 随机串），不会覆盖已有文件。传多张参考图时只使用第一张，并在返回里给出提示。

## 配置

- **API Key（必填）**：`MINIMAX_IMAGE_API_KEY`，在 MCP 设置 → MiniMax 生图 → 凭据 中填写。获取地址：MiniMax 平台 → 接口密钥。
- **默认模型（可选）**：默认 `image-01`，可在配置里改成账号已开通的模型。
- **服务端点（可选）**：国内版 `https://api.minimaxi.com/v1`（默认），国际版 `https://api.minimax.io/v1`；要与 Key 所属区域一致。

Key 缺失时工具会返回明确提示，先让用户配置再调用。不要把 Key 写进提示词或对话。

## 注意

- 生图消耗 API 额度，批量生成前先向用户确认。
- MiniMax 只接受比例，不接受具体宽高；需要固定像素时在拿到结果后再裁剪或缩放。
- 图生图当前只支持单张参考图，单张不超过 10MB。

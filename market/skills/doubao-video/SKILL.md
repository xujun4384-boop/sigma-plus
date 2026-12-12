---
name: doubao-video
description: 豆包 Seedance 影视级视频生成（火山引擎 Ark）：文生视频、首尾帧、多模态参考（参考图/视频/音频），异步任务并下载成片。
whenToUse: 需要生成电影感/广告感 AI 视频，或基于参考图、参考视频、参考音频、首尾帧生成视频时使用。
---

# 豆包影视级视频（doubao-video）

由 **doubao-video MCP server** 提供能力，工具前缀 `doubao_video_`。

## 工具

| 工具 | 用途 |
| --- | --- |
| `doubao_video_generate` | 提交生成任务，默认等待完成并下载视频 |
| `doubao_video_query` | 查询任务状态；成功且传了 `output_dir` 时下载 |
| `doubao_video_status` | 查看模型、端点、Key 是否配置 |

## 支持的生成方式

| 方式 | 参数 |
| --- | --- |
| 文生视频 | 只传 `prompt` |
| 首帧图生视频 | `prompt` + `first_frame` |
| 首尾帧 | `prompt` + `first_frame` + `last_frame` |
| 多模态参考 | `prompt` + `reference_images` / `reference_videos` / `reference_audios` |

**首帧/尾帧与 `reference_*` 互斥，不能混用。**

## 模型能力（官方）

| 模型 | Model ID | 参考图 | 参考视频 | 参考音频 | 时长 | 分辨率 |
| --- | --- | --- | --- | --- | --- | --- |
| Seedance 2.0 fast | `doubao-seedance-2-0-fast-260128` | 0–9 | 0–3 | 0–3 | 4–15s | 480p / 720p / 1080p / 4k |
| Seedance 2.5 | `doubao-seedance-2-5-260628` | 0–30 | 0–10 | 0–10 | 最长 30s | 480p / 720p / 1080p |
| Seedance 2.5 flash | `doubao-seedance-2-5-flash-261115` | 0–10 | 0–5 | 0–5 | 最长 30s | 480p / 720p |
| Seedance 2.0 | `doubao-seedance-2-0-260128` | 0–9 | 0–3 | 0–3 | 4–15s | 480p / 720p / 1080p / 4k |
| Seedance 1.0 pro | `doubao-seedance-1-0-pro-250528` | 不支持 | 不支持 | 不支持 | 以控制台为准 | 以控制台为准 |

默认使用 **Seedance 2.5**（`doubao-seedance-2-5-260628`，当前账号已开通）。需要更长视频、更多参考素材或同步音频时直接用默认值即可。

- 2.5 额外支持同步音频（`generate_audio`）、`mp4`/`mov` 输出、`return_last_frame`。
- 2.5 / 2.0 模型开通要求：账户余额 > 200 元、200 元档以上节省计划，或对应资源包余量。
- 参考视频、参考音频需公网 URL 或 `asset://` 素材 ID；本地图片/音频会转成 Base64（图片 ≤30MB，音频 ≤15MB）。

## 参数

- `prompt`（强烈建议）：中文建议 ≤500 字，英文 ≤1000 词。
- `output_dir`（必填）：视频保存目录。
- `first_frame` / `last_frame`：首尾帧图片，支持本地路径、URL、data URL。
- `reference_images` / `reference_videos` / `reference_audios`：参考素材数组。
- `model`（可选）：默认 `doubao-seedance-2-5-260628`。
- `resolution`（可选，默认 `720p`）：`480p` / `720p` / `1080p`；`4k` 仅 Seedance 2.0。
- `ratio`（可选）：`adaptive` / `21:9` / `16:9` / `4:3` / `1:1` / `3:4` / `9:16`；有首帧时由图片决定。
- `duration`（可选，默认 5 秒）。
- `generate_audio`（可选，默认 `false`）：是否生成同步音频。
- `watermark`、`camera_fixed`、`seed`（可选）。
- `output_format`（可选，2.5）：`mp4` / `mov`。
- `wait`（可选，默认 `true`）：`false` 时只提交任务，稍后用 `doubao_video_query` 取结果。

## 示例

文生视频：

```json
{"prompt": "雨夜霓虹街头，侦探撑伞穿过人群，镜头缓慢跟随，电影感，浅景深", "output_dir": "assets/videos", "resolution": "720p", "duration": 5, "ratio": "16:9"}
```

首尾帧：

```json
{"prompt": "从黄昏街道平滑推进到夜晚霓虹街区", "output_dir": "assets/videos", "first_frame": "assets/start.png", "last_frame": "assets/end.png", "duration": 6}
```

多模态参考：

```json
{"prompt": "让参考图里的角色走进参考视频的镜头语言，保持服装与色调", "output_dir": "assets/videos", "reference_images": ["assets/character.png"], "reference_videos": ["https://cdn.example.com/ref.mp4"], "resolution": "1080p", "duration": 10}
```

异步提交 + 稍后查询：

```json
{"prompt": "产品概念片，白色背景，缓慢旋转", "output_dir": "assets/videos", "wait": false}
{"task_id": "cgt-2026...", "output_dir": "assets/videos"}
```

## 配置

- **API Key（必填）**：`DOUBAO_VIDEO_API_KEY`，火山引擎控制台 → Ark → API Key 管理。
- **默认模型（可选）**：`DOUBAO_VIDEO_MODEL`。
- **服务端点（可选）**：默认 `https://ark.cn-beijing.volces.com/api/v3`。

## 注意

- 视频按秒计费，提交前确认模型、时长和分辨率；失败或超时的任务也会占用时间。
- 生成视频 URL 有效期 24 小时，本工具会立刻下载到本地。
- 含真人人脸的参考图/视频不能直接上传，需使用平台授权的虚拟人像或已授权素材。

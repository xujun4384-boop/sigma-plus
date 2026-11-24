---
name: minimax-video
description: MiniMax 影视级视频生成：H3 多模态（参考图/视频/音频、首尾帧、最高 2K）与 Hailuo 2.3 首尾帧，异步任务并下载成片。
whenToUse: 需要生成电影感 AI 视频，或基于参考图、参考视频、参考音频、首尾帧生成视频时使用。
---

# MiniMax 影视级视频（minimax-video）

由 **minimax-video MCP server** 提供能力，工具前缀 `minimax_video_`。按 `model` 自动选择接口：

- `MiniMax-H3` / `MiniMax-H3-Max` → V2 多模态接口
- `MiniMax-Hailuo-*` → V1 首尾帧接口

## 工具

| 工具 | 用途 |
| --- | --- |
| `minimax_video_generate` | 提交生成任务，默认等待完成并下载视频 |
| `minimax_video_query` | 查询任务状态；成功且传了 `output_dir` 时下载（需传同一个 `model`） |
| `minimax_video_status` | 查看模型、端点、Key 是否配置 |

## 模型能力（官方）

| 模型 | 生成方式 | 分辨率 | 时长 | 多模态参考 |
| --- | --- | --- | --- | --- |
| `MiniMax-H3` | 文生视频、首/尾帧、多模态参考 | 768P / 2K | 4–15s | 参考图 ≤9、参考视频 ≤3、参考音频 ≤3 |
| `MiniMax-H3-Max` | 文生视频、首/尾帧 | 480P / 768P | 5–15s | 不支持 |
| `MiniMax-Hailuo-2.3` | 文生视频、首/尾帧 | 768P / 1080P | 6 / 10s（1080P 仅 6s） | 不支持 |

- **H3 需要按量计费 API Key**；Token Plan 订阅 Key 不支持 H3，请改用 Hailuo 或购买按量计费 API。
- H3 生成画面同时带原生音轨。
- 首帧/尾帧与 `reference_*` 互斥，不能混用。
- 参考视频必须是公网 URL；本地图片/音频会转成 Base64（图片 ≤20MB，音频 ≤15MB）。

## 参数

- `prompt`（必填）：视频提示词，可用 `[运镜指令]` 描述镜头运动。
- `output_dir`（必填）：视频保存目录。
- `first_frame` / `last_frame`：首尾帧图片。
- `reference_images` / `reference_videos` / `reference_audios`：多模态参考素材（仅 H3）。
- `model`（可选，默认 `MiniMax-H3`）。
- `resolution`（可选）：H3 `768P`/`2K`；H3-Max `480P`/`768P`；Hailuo `768P`/`1080P`。
- `ratio`（可选，仅 H3）：`adaptive` / `21:9` / `16:9` / `4:3` / `1:1` / `3:4` / `9:16`。
- `duration`（可选，默认 6 秒）。
- `watermark`（可选，默认 `false`）。
- `prompt_optimizer` / `fast_pretreatment`（可选，仅 Hailuo）。
- `wait`（可选，默认 `true`）：`false` 时只提交任务，稍后用 `minimax_video_query` 取结果。

## 示例

H3 文生视频：

```json
{"prompt": "女舰长站在太空战舰观景窗前，远处舰队跃迁离去，强光爆闪，电影感", "output_dir": "assets/videos", "model": "MiniMax-H3", "resolution": "2K", "ratio": "16:9", "duration": 5}
```

H3 首尾帧：

```json
{"prompt": "无人机视角从黄昏街道飞向霓虹夜景", "output_dir": "assets/videos", "first_frame": "assets/start.png", "last_frame": "assets/end.png", "resolution": "2K", "duration": 6}
```

H3 多模态参考：

```json
{"prompt": "保持参考图角色形象，使用参考视频的镜头运动与色调", "output_dir": "assets/videos", "reference_images": ["assets/character.png"], "reference_videos": ["https://cdn.example.com/ref.mp4"], "resolution": "2K", "duration": 8}
```

Hailuo 首帧：

```json
{"prompt": "镜头缓慢推进，柴犬抬头看向镜头，阳光从树缝洒下", "output_dir": "assets/videos", "model": "MiniMax-Hailuo-2.3", "first_frame": "assets/dog.png", "resolution": "768P", "duration": 6}
```

异步提交 + 稍后查询（查询要带同一个 model）：

```json
{"prompt": "产品概念片", "output_dir": "assets/videos", "model": "MiniMax-H3", "wait": false}
{"task_id": "424010985738629", "model": "MiniMax-H3", "output_dir": "assets/videos"}
```

## 配置

- **API Key（必填）**：`MINIMAX_VIDEO_API_KEY`，MiniMax 平台 → 接口密钥。
- **默认模型（可选）**：`MINIMAX_VIDEO_MODEL`，默认 `MiniMax-H3`。
- **服务端点（可选）**：国内版 `https://api.minimaxi.com`（默认），国际版 `https://api.minimax.io`。

## 注意

- H3 按秒计费（2K 约 0.80 元/秒，768P 约 0.50 元/秒），提交前向用户确认时长与分辨率。
- H3 生成的视频 URL 有效期有限，本工具会立刻下载到本地。
- 图生视频的画面比例由输入图片决定，`ratio` 会被忽略。

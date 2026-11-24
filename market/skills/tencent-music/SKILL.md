---
name: tencent-music
description: 腾讯云 TokenHub 音乐生成：纯音乐 BGM、自定义歌词演唱、按主题自动写词，生成后保存为 mp3 并返回时长。
whenToUse: 需要生成视频配乐/BGM、背景音乐、歌曲或带歌词的音乐时使用。
---

# 腾讯云音乐生成（tencent-music）

由 **tencent-music MCP server** 提供能力，工具前缀 `tencent_music_`。

## 工具

| 工具 | 用途 |
| --- | --- |
| `tencent_music_generate` | 生成音乐并保存到本地，返回路径、时长、格式 |
| `tencent_music_status` | 查看模型、服务端点、Key 是否配置 |

## 三种创作模式

| 模式 | 参数 | 适用场景 |
| --- | --- | --- |
| 纯音乐 | `instrumental: true`（默认） | 视频 BGM、旁白垫乐、氛围配乐 |
| 自定义歌词 | `instrumental: false` + `lyrics` | 已经有歌词，需要模型演唱 |
| 自动写词 | `instrumental: false` + `auto_lyrics: true` | 只给主题，让模型写词并演唱 |

纯音乐模式会自动补一段“器乐优先”的提示词外壳，避免模型产出人声或哼唱。

## 参数

- `prompt`（必填）：风格 / 情绪 / 场景 / 乐器 / BPM，例如“克制的电子配乐，适合科技讲解，100 BPM”。
- `output_dir`（必填）：音频保存目录，绝对路径或相对当前工作目录。
- `instrumental`（可选，默认 `true`）：是否纯音乐。
- `lyrics`（可选）：自定义歌词，可用 `[Verse]` / `[Chorus]` / `[Bridge]` 分段。
- `auto_lyrics`（可选，默认 `false`）：非纯音乐模式下自动写词。
- `model`（可选）：默认 `minimax-music-v3.0`。
- `format`（可选，默认 `mp3`）：音频格式。
- `sample_rate` / `bitrate`（可选）：默认 44100 / 256000。

## 示例

纯音乐 BGM：

```json
{"prompt": "克制的科技感电子配乐，律动清晰，合成器铺底，100 BPM", "output_dir": "assets/music"}
```

自定义歌词：

```json
{"prompt": "温暖的民谣，木吉他与轻鼓，男声", "output_dir": "assets/music", "instrumental": false, "lyrics": "[Verse]\n清晨的街道还没醒\n[Chorus]\n我们沿着光往前走"}
```

自动写词：

```json
{"prompt": "写给毕业季的青春歌曲，明亮、不舍、有合唱感", "output_dir": "assets/music", "instrumental": false, "auto_lyrics": true}
```

## 返回

```json
{
  "file_path": "…/music_1760000000_ab12cd34.mp3",
  "duration_seconds": 95.4,
  "format": "mp3",
  "mode": "instrumental",
  "model": "minimax-music-v3.0",
  "prompt_used": "纯器乐配乐，全部声部由乐器演奏。风格与情绪：……"
}
```

接口可能返回音频 URL 或十六进制音频数据，服务端会统一处理后落盘。

## 配置

- **API Key（必填）**：`TENCENT_MUSIC_API_KEY`，在 MCP 设置 → 腾讯云音乐 → 凭据 中填写。获取地址：腾讯云 TokenHub 控制台 → API Key。
- **默认模型（可选）**：`TENCENT_MUSIC_MODEL`，默认 `minimax-music-v3.0`。
- **服务端点（可选）**：`TENCENT_MUSIC_BASE_URL`，默认 `https://tokenhub.tencentmaas.com`。

## 注意

- 音乐生成通常需要几十秒到几分钟，按用量计费，提交前先确认风格与用途。
- 纯音乐模式不要再在 prompt 里写“人声/演唱/vocal”，容易让模型误以为需要人声。
- 需要其它音乐服务商时，建议单独做一个 MCP 与技能，不要在一个工具里堆多厂商分支。

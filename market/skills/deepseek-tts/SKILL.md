---
name: deepseek-tts
description: DeepSeek 语音合成（TTS）：文本 → wav/pcm 音频，支持中文（含粤语）、英、日、韩、马来、阿拉伯、印尼、泰、越语，自动识别语言。
whenToUse: 需要把文本转成语音、生成音频文件、做朗读/配音，且不需要字级时间戳或语速控制时使用。需要字级时间戳请改用 doubao-tts 或 minimax-tts。
---

# DeepSeek 语音合成（deepseek-tts）

由 **deepseek-tts MCP server** 提供，工具前缀 `deepseek_tts_`。

## 工具

| 工具 | 用途 |
| --- | --- |
| `deepseek_tts_synthesize` | 文本 → wav/pcm 音频 |
| `deepseek_tts_list_voices` | 列出音色（仅 stella / tide） |

## 参数

- `text`（必填）：待合成文本，最多 10,000 计费字符（中文 1 字 = 2 字符）。
- `output_path`（必填）：输出文件路径（绝对路径或相对当前工作目录）。
- `voice_id`（可选）：`stella`（女声，默认）或 `tide`（男声）。留空走 MCP 配置里的默认音色。
- `format`（可选）：`wav`（默认）或 `pcm`（16-bit 单声道 24kHz 裸 PCM）。
- `filter_markdown`（可选，默认 true）：是否在读出前剥离 Markdown 格式。

## 音色

只有 2 个：

- `stella`：Stella，女声，默认
- `tide`：Tide，男声

## 限制

- 不支持字级时间戳（需要字幕对齐请改用 `doubao-tts` 或 `minimax-tts`）。
- 不支持语速控制。
- 单次最多返回 30 分钟音频；文本上限 10,000 计费字符。

## 配置

- **API Key（必填）**：`DEEPSEEK_TTS_API_KEY`，在 MCP 设置里为 `deepseek-tts` 填写。DeepSeek 开放平台 → API Keys。
- **默认音色（可选）**：在 MCP 页 `deepseek-tts` 行点「配置」选默认 speaker；保存后调用 `deepseek_tts_synthesize` 不传 `voice_id` 即使用该值。

Key 缺失时工具会返回明确提示，先让用户配置再调用。不要把 Key 写进提示词或对话。

---
name: minimax-tts
description: MiniMax 语音合成（T2A v2）：文本 → mp3/wav/flac 音频，返回字级时间戳，支持语速/音量/音高调节与多语言。
whenToUse: 需要把文本转成语音、做视频配音、生成旁白音频，并希望精细控制语速/音高/音量、或做逐字字幕对齐时使用。
---

# MiniMax 语音合成（minimax-tts）

由 **minimax-tts MCP server** 提供，工具前缀 `minimax_tts_`。

## 工具

| 工具 | 用途 |
| --- | --- |
| `minimax_tts_synthesize` | 文本 → mp3/wav/flac + 字级时间戳 |
| `minimax_tts_list_voices` | 列出内置音色与可用模型版本 |

## 字级时间戳

返回 JSON：

```json
{
  "output_path": "/abs/path/vo.mp3",
  "voice_id": "Chinese (Mandarin)_News_Anchor",
  "model": "speech-2.8-hd",
  "format": "mp3",
  "duration": 5.395,
  "audio_bytes": 87654,
  "usage_characters": 30,
  "trace_id": "…",
  "words": [
    { "word": "你", "startTime": 0.195, "endTime": 0.395 },
    { "word": "好", "startTime": 0.395, "endTime": 0.605 }
  ]
}
```

- `words[i].startTime / endTime` 单位是**秒**。
- `duration` 是最后一个字的 `endTime`；取不到时回落到 `audio_length_ms / 1000`。

## 参数

- `text`（必填）：待合成文本，< 10,000 字符。支持 `<#秒#>` 停顿标记与拼音/IPA 注音。
- `output_path`（必填）：输出音频文件路径。
- `voice_id`（可选）：音色 ID，留空走默认配置。
- `model`（可选）：默认 `speech-2.8-hd`。
- `speed`（可选）：语速 0.5~2.0，默认 1.0。
- `vol`（可选）：音量 0.1~10.0，默认 1.0。
- `pitch`（可选）：音高 -12~12 半音，默认 0。
- `format`（可选）：mp3 / wav / flac，默认 mp3。
- `sample_rate`（可选）：默认 32000。

## 常用音色

调用 `minimax_tts_list_voices` 拿完整注册表。常用：

- `Chinese (Mandarin)_News_Anchor`：新闻播报（默认）
- `Chinese (Mandarin)_Reliable_Executive`：稳重高管
- `Chinese (Mandarin)_Mature_Woman`：成熟女性
- `Chinese (Mandarin)_Sweet_Lady`：甜美淑女
- `Chinese (Mandarin)_Radio_Host`：电台主持
- `English_expressive_narrator`：英文叙事旁白

音色 ID 是自由字符串，也支持复刻音色。

## 配置

- **API Key（必填）**：`MINIMAX_TTS_API_KEY`，在 MCP 设置里为 `minimax-tts` 填写。MiniMax 开放平台 → API Key。
- **默认音色（可选）**：MCP 页 `minimax-tts` 行点「配置」选默认 voice_id。
- **默认模型（可选）**：同一面板里选默认 model（默认 speech-2.8-hd）。

Key 缺失时工具会返回明确提示，先让用户配置再调用。不要把 Key 写进提示词或对话。

---
name: doubao-tts
description: 豆包语音合成（火山引擎 openspeech）：文本 → 旁白 mp3，返回字级时间戳，适合做视频配音、逐字字幕对齐、按旁白时长反推分镜。
whenToUse: 需要把文本转成语音、做视频配音、生成旁白 mp3、做逐字字幕或按语音时长对齐画面时使用。
---

# 豆包语音合成（doubao-tts）

由 **doubao-tts MCP server** 提供能力，工具前缀 `doubao_tts_`。相比 edge-tts，豆包 TTS 音质更好、支持情感/语速控制，且带**字级时间戳**。

## 工具

| 工具 | 用途 |
| --- | --- |
| `doubao_tts_synthesize` | 文本 → mp3 + 字级时间戳 |
| `doubao_tts_list_voices` | 列出内置音色注册表 |

## 字级时间戳

`doubao_tts_synthesize` 返回 JSON：

```json
{
  "output_path": "/abs/path/vo.mp3",
  "speaker": "zh_male_guanggaojieshuo_uranus_bigtts",
  "resource_id": "seed-tts-2.0",
  "duration": 5.395,
  "audio_bytes": 87654,
  "words": [
    { "word": "你", "startTime": 0.195, "endTime": 0.395, "confidence": 1.0 },
    { "word": "好", "startTime": 0.395, "endTime": 0.605, "confidence": 1.0 }
  ]
}
```

- `words[i].startTime / endTime` 是该字的起止秒数。
- `duration` 是最后一个字的 `endTime`，即旁白总时长。

## 推荐工作流

1. **脚本阶段**：确定每段旁白文本。
2. **生成旁白**：`doubao_tts_synthesize(text=..., output_path="vo.mp3")` → 拿到 mp3 + 字级时间戳 + 总时长。
3. **字幕对齐**：用 `words` 生成逐字/逐句字幕文件（SRT/VTT）。
4. **分镜对齐**：用 `duration` 反推分镜时长，再交给视频生成工具。
5. **语速微调**：用 `speech_rate`（-50~100，100=2 倍速）让旁白时长接近目标画面时长。

## 参数

- `text`（必填）：待合成文本。
- `output_path`（必填）：输出 mp3 路径，绝对路径或相对当前工作目录。
- `speaker`（可选）：音色 ID。留空走 MCP 设置里的默认音色；都未设则用内置默认（广告解说 2.0）。
- `speech_rate`（可选，默认 0）：语速 -50~100。
- `loudness_rate`（可选，默认 0）：音量 -50~100。

## 音色选择

调用 `doubao_tts_list_voices` 拿到完整注册表。常用：

- `zh_male_guanggaojieshuo_uranus_bigtts`：广告解说 2.0（默认）
- `zh_female_tuanzi_uranus_bigtts`：团子 2.0
- `zh_male_cixingjieshuonan_uranus_bigtts`：磁性解说男 2.0
- `zh_male_guozhoudege_moon_bigtts`：广州德哥（1.0）
- `zh_male_jingqiangkanye_moon_bigtts`：京腔侃爷（1.0）

音色 ID 是自由字符串，也支持未登记的自定义音色 / 复刻音色。

## 配置

- **API Key（必填）**：`DOUBAO_TTS_API_KEY`，在 MCP 设置里为 `doubao-tts` 填写。获取地址：火山引擎 openspeech 控制台 → API Key 管理（`console.volcengine.com/speech`）。
- **默认音色（可选）**：在「豆包语音」设置页选默认 speaker，或粘贴自定义音色 ID；保存后新调用不再传 `speaker` 即使用该值。

Key 缺失时 `doubao_tts_synthesize` 会返回明确提示，先让用户配置再调用。不要把 Key 写进提示词或对话。

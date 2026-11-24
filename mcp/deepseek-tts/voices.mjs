/**
 * DeepSeek TTS 音色注册表。
 * 官方文档：https://api-docs.deepseek.com/guides/tts
 * 当前只有 2 个音色：stella（女/默认）、tide（男）。
 * 与豆包不同，DeepSeek 音色无需匹配模型代次。
 */

export const VOICES = [
  { id: 'stella', label: 'Stella（女声，默认）' },
  { id: 'tide', label: 'Tide（男声）' },
]

export const DEFAULT_VOICE_ID = 'stella'

export function resolveVoice(...candidates) {
  for (const c of candidates) {
    const v = (c ?? '').trim()
    if (v) return v
  }
  return DEFAULT_VOICE_ID
}

export function listVoices() {
  return VOICES.map((v) => ({ ...v }))
}

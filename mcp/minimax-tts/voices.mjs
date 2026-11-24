/**
 * MiniMax T2A v2 音色注册表（系统音色，按语言/风格分类）。
 * 完整列表见 https://platform.minimax.io/docs/faq/system-voice-id
 * 这里挑一组常用的中文（普通话）音色 + 几个英文音色作为默认下拉；
 * 用户仍可通过「自定义…」粘贴完整 voice_id（含复刻音色）。
 *
 * 注：MiniMax 音色 ID 不需要按模型代次匹配，与豆包不同。
 */

export const VOICES = [
  // 中文（普通话）
  { id: 'Chinese (Mandarin)_News_Anchor', label: '新闻播报（中）' },
  { id: 'Chinese (Mandarin)_Reliable_Executive', label: '稳重高管（中）' },
  { id: 'Chinese (Mandarin)_Mature_Woman', label: '成熟女性（中）' },
  { id: 'Chinese (Mandarin)_Unrestrained_Young_Man', label: '不羁青年（中）' },
  { id: 'Chinese (Mandarin)_Kind-hearted_Antie', label: '热心大姨（中）' },
  { id: 'Chinese (Mandarin)_Gentleman', label: '绅士（中）' },
  { id: 'Chinese (Mandarin)_Warm_Bestie', label: '暖心闺蜜（中）' },
  { id: 'Chinese (Mandarin)_Sweet_Lady', label: '甜美淑女（中）' },
  { id: 'Chinese (Mandarin)_Southern_Young_Man', label: '南方青年（中）' },
  { id: 'Chinese (Mandarin)_Radio_Host', label: '电台主持（中）' },
  { id: 'Chinese (Mandarin)_Lyrical_Voice', label: '抒情嗓音（中）' },
  { id: 'Chinese (Mandarin)_Gentle_Youth', label: '温润少年（中）' },
  { id: 'Chinese (Mandarin)_Warm_Girl', label: '温暖少女（中）' },
  { id: 'Chinese (Mandarin)_Male_Announcer', label: '男播音员（中）' },
  // 英文
  { id: 'English_expressive_narrator', label: '叙事旁白（英）' },
  { id: 'English_radiant_girl', label: '阳光少女（英）' },
  { id: 'English_magnetic_voiced_man', label: '磁性男声（英）' },
  { id: 'English_compelling_lady1', label: '魅力女性（英）' },
  { id: 'English_Trustworth_Man', label: '值得信赖男声（英）' },
  { id: 'English_CalmWoman', label: '冷静女声（英）' },
  { id: 'English_Graceful_Lady', label: '优雅女士（英）' },
  { id: 'English_Whispering_girl', label: '低语少女（英）' },
]

export const DEFAULT_VOICE_ID = 'Chinese (Mandarin)_News_Anchor'

/** 模型版本（model 字段）：价格/质量档位不同，用户可在设置里选。 */
export const MODELS = [
  { id: 'speech-2.8-hd', label: 'speech-2.8-hd（高质量，推荐）' },
  { id: 'speech-2.8-turbo', label: 'speech-2.8-turbo（高速度）' },
  { id: 'speech-2.6-hd', label: 'speech-2.6-hd' },
  { id: 'speech-2.6-turbo', label: 'speech-2.6-turbo' },
  { id: 'speech-02-hd', label: 'speech-02-hd' },
  { id: 'speech-02-turbo', label: 'speech-02-turbo' },
  { id: 'speech-01-hd', label: 'speech-01-hd' },
  { id: 'speech-01-turbo', label: 'speech-01-turbo' },
]

export const DEFAULT_MODEL = 'speech-2.8-hd'

export function resolveVoice(...candidates) {
  for (const c of candidates) {
    const v = (c ?? '').trim()
    if (v) return v
  }
  return DEFAULT_VOICE_ID
}

export function resolveModel(...candidates) {
  for (const c of candidates) {
    const v = (c ?? '').trim()
    if (v) return v
  }
  return DEFAULT_MODEL
}

export function listVoices() {
  return VOICES.map((v) => ({ ...v }))
}
export function listModels() {
  return MODELS.map((m) => ({ ...m }))
}

/**
 * 豆包语音合成音色注册表（单一数据源）
 *
 * - label 是面向用户的中文名称；id 是豆包音色 ID（zh_ 开头）。
 * - resource_id 标记音色所属代次：官方规定音色与 X-Api-Resource-Id 必须同代次，
 *   1.0 音色只能配 seed-tts-1.0，2.0 音色只能配 seed-tts-2.0，混用会鉴权失败。
 * - 新增音色只需在 VOICES 追加一条（含所属 resource_id），工具描述与 UI 下拉会自动同步。
 */

export const RESOURCE_TTS_1_0 = 'seed-tts-1.0'
export const RESOURCE_TTS_2_0 = 'seed-tts-2.0'

export const VOICES = [
  { id: 'zh_male_guanggaojieshuo_uranus_bigtts', label: '广告解说 2.0', resource_id: RESOURCE_TTS_2_0 },
  { id: 'zh_female_mizai_uranus_bigtts', label: '黑猫侦探社咪仔 2.0', resource_id: RESOURCE_TTS_2_0 },
  { id: 'zh_male_dayi_uranus_bigtts', label: '大壹 2.0', resource_id: RESOURCE_TTS_2_0 },
  { id: 'zh_male_m191_uranus_bigtts', label: 'M191 男声 2.0', resource_id: RESOURCE_TTS_2_0 },
  { id: 'zh_female_tuanzi_uranus_bigtts', label: '团子 2.0', resource_id: RESOURCE_TTS_2_0 },
  { id: 'zh_male_cixingjieshuonan_uranus_bigtts', label: '磁性解说男 2.0', resource_id: RESOURCE_TTS_2_0 },
  { id: 'zh_male_yizhipiannan_uranus_bigtts', label: '气质片男 2.0', resource_id: RESOURCE_TTS_2_0 },
  { id: 'zh_male_guozhoudege_moon_bigtts', label: '广州德哥', resource_id: RESOURCE_TTS_1_0 },
  { id: 'zh_male_jingqiangkanye_moon_bigtts', label: '京腔侃爷', resource_id: RESOURCE_TTS_1_0 },
]

export const DEFAULT_VOICE_ID = 'zh_male_guanggaojieshuo_uranus_bigtts'
export const DEFAULT_RESOURCE_ID = RESOURCE_TTS_2_0

/**
 * 按优先级返回第一个非空音色（调用方传入 > 默认配置 > 内置默认）。
 * 音色 ID 是自由字符串（2.0 无枚举限制），不做白名单校验，便于使用未登记的自定义音色。
 */
export function resolveVoice(...candidates) {
  for (const c of candidates) {
    const v = (c ?? '').trim()
    if (v) return v
  }
  return DEFAULT_VOICE_ID
}

/**
 * 返回音色对应的 resource_id（X-Api-Resource-Id），保证音色与模型代次匹配。
 * 未登记的音色（用户自定义 / 复刻音色）回落到默认资源。
 */
export function resolveResource(voiceId) {
  for (const v of VOICES) {
    if (v.id === voiceId) return v.resource_id || DEFAULT_RESOURCE_ID
  }
  return DEFAULT_RESOURCE_ID
}

export function listVoices() {
  return VOICES.map((v) => ({ ...v }))
}

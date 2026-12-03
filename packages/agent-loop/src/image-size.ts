/**
 * 图片像素尺寸探测与请求侧限制。
 *
 * 部分模型服务对单边像素有硬性上限（例如 Anthropic 要求宽高均不超过 8192），
 * 超限图片会让整个请求返回 400；而会话里的图片消息每轮都会重新发给模型，
 * 一旦历史里混入超限图片，后续所有轮次都会失败。请求前先按头部解析尺寸，
 * 超限的图片不发送、改用文字说明，保证对话能继续。
 */

export interface ImageSize {
  width: number
  height: number
}

/** 单边像素上限；取主流服务里最严格的 8192。 */
export const MAX_IMAGE_EDGE = 8192

function u16be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)
}

function u16le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8)
}

function u24le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8) | ((bytes[offset + 2] ?? 0) << 16)
}

function u32be(bytes: Uint8Array, offset: number): number {
  return (((bytes[offset] ?? 0) << 24) >>> 0)
    + ((bytes[offset + 1] ?? 0) << 16)
    + ((bytes[offset + 2] ?? 0) << 8)
    + (bytes[offset + 3] ?? 0)
}

function u32le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0)
    + ((bytes[offset + 1] ?? 0) << 8)
    + ((bytes[offset + 2] ?? 0) << 16)
    + (((bytes[offset + 3] ?? 0) << 24) >>> 0)
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let text = ''
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(bytes[offset + index] ?? 0)
  }
  return text
}

const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3,
  0xc5, 0xc6, 0xc7,
  0xc9, 0xca, 0xcb,
  0xcd, 0xce, 0xcf,
])

function jpegSize(bytes: Uint8Array): ImageSize | undefined {
  let offset = 2
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1
      continue
    }
    const marker = bytes[offset + 1] ?? 0
    if (marker === 0xff) {
      offset += 1
      continue
    }
    // 无长度的独立标记：TEM 与 RST0-RST7。
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    if (marker === 0xd8 || marker === 0xd9) {
      offset += 2
      continue
    }
    const length = u16be(bytes, offset + 2)
    if (length < 2) return undefined
    if (JPEG_SOF_MARKERS.has(marker)) {
      return {
        height: u16be(bytes, offset + 5),
        width: u16be(bytes, offset + 7),
      }
    }
    offset += 2 + length
  }
  return undefined
}

function webpSize(bytes: Uint8Array): ImageSize | undefined {
  const chunk = ascii(bytes, 12, 4)
  if (chunk === 'VP8 ') {
    // 帧标签 3 字节 + 起始码 0x9d 0x01 0x2a，随后是 14 位宽高。
    return { width: u16le(bytes, 26) & 0x3fff, height: u16le(bytes, 28) & 0x3fff }
  }
  if (chunk === 'VP8L') {
    const bits = u32le(bytes, 21)
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
  }
  if (chunk === 'VP8X') {
    return { width: u24le(bytes, 24) + 1, height: u24le(bytes, 27) + 1 }
  }
  return undefined
}

/** 从图片头部解析像素尺寸；格式不支持或数据不足时返回 undefined。 */
export function imageSize(bytes: Uint8Array): ImageSize | undefined {
  if (bytes.length >= 24
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return { width: u32be(bytes, 16), height: u32be(bytes, 20) }
  }
  if (bytes.length >= 10 && ascii(bytes, 0, 4) === 'GIF8') {
    return { width: u16le(bytes, 6), height: u16le(bytes, 8) }
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return jpegSize(bytes)
  }
  if (bytes.length >= 30 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    return webpSize(bytes)
  }
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return { width: Math.abs(u32le(bytes, 18) | 0), height: Math.abs(u32le(bytes, 22) | 0) }
  }
  return undefined
}

/** 尺寸是否超过模型可接受的单边上限。 */
export function exceedsImageLimit(size: ImageSize | undefined): boolean {
  return size !== undefined && (size.width > MAX_IMAGE_EDGE || size.height > MAX_IMAGE_EDGE)
}

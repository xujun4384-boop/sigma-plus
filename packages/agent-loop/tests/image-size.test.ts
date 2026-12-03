import assert from 'node:assert/strict'
import test from 'node:test'
import { exceedsImageLimit, imageSize, MAX_IMAGE_EDGE } from '../src/image-size.ts'

function pngBytes(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  bytes.set([0x49, 0x48, 0x44, 0x52], 12) // IHDR
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return bytes
}

function jpegBytes(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(20)
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08], 0)
  const view = new DataView(bytes.buffer)
  view.setUint16(7, height)
  view.setUint16(9, width)
  return bytes
}

function webpBytes(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30)
  const text = (value: string, offset: number): void => {
    for (let index = 0; index < value.length; index += 1) bytes[offset + index] = value.charCodeAt(index)
  }
  text('RIFF', 0)
  text('WEBP', 8)
  text('VP8X', 12)
  const view = new DataView(bytes.buffer)
  view.setUint32(16, 10, true) // chunk size
  const encode24 = (value: number, offset: number): void => {
    bytes[offset] = value & 0xff
    bytes[offset + 1] = (value >> 8) & 0xff
    bytes[offset + 2] = (value >> 16) & 0xff
  }
  encode24(width - 1, 24)
  encode24(height - 1, 27)
  return bytes
}

test('能从 PNG / JPEG / WebP 头部读出像素尺寸', () => {
  assert.deepEqual(imageSize(pngBytes(9118, 3180)), { width: 9118, height: 3180 })
  assert.deepEqual(imageSize(jpegBytes(4800, 3202)), { width: 4800, height: 3202 })
  assert.deepEqual(imageSize(webpBytes(9000, 100)), { width: 9000, height: 100 })
})

test('单边超过 8192 判定为超限，恰好 8192 不算', () => {
  assert.equal(exceedsImageLimit(imageSize(pngBytes(MAX_IMAGE_EDGE, 100))), false)
  assert.equal(exceedsImageLimit(imageSize(pngBytes(MAX_IMAGE_EDGE + 1, 100))), true)
  assert.equal(exceedsImageLimit(imageSize(pngBytes(100, MAX_IMAGE_EDGE + 1))), true)
  assert.equal(exceedsImageLimit(undefined), false)
})

test('不支持的格式或数据不足时返回 undefined', () => {
  assert.equal(imageSize(new Uint8Array([1, 2, 3])), undefined)
  assert.equal(imageSize(new Uint8Array(40)), undefined)
})

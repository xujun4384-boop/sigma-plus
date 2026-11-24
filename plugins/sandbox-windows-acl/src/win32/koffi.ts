/** 首次执行原生操作时才加载 koffi，避免没有用到沙箱时也拉起原生模块。 */
import { createRequire } from 'node:module'
import type koffi from 'koffi'

export type Koffi = typeof koffi

const require_ = createRequire(import.meta.url)
let cached: Koffi | undefined

export function requireKoffi(): Koffi {
  if (cached !== undefined) return cached
  cached = require_('koffi') as Koffi
  return cached
}

/**
 * Win32 调用失败的可读错误。
 * 保留 API 名与原始错误码，便于排查权限、路径与 ABI 问题。
 */
export const WIN32_ERROR = 'WIN32_ERROR'

export class Win32Error extends Error {
  readonly code = WIN32_ERROR
  readonly api: string
  readonly win32Code: number

  constructor(api: string, win32Code: number, detail?: string) {
    super(`${api} failed (Win32 ${win32Code})${detail === undefined ? '' : `: ${detail}`}`)
    this.name = 'Win32Error'
    this.api = api
    this.win32Code = win32Code
  }
}

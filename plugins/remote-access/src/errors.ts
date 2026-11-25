import { ERROR_CODE } from './protocol.ts'

export class RemoteError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'RemoteError'
    this.code = code
  }
}

export function errorCode(error: unknown): string {
  return error instanceof RemoteError ? error.code : ERROR_CODE.internal
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

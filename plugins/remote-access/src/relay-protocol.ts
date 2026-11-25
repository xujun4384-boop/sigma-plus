/** 电脑端与中转之间的控制协议；业务帧不在这里解析。 */
export const RELAY_PROTOCOL_VERSION = 1

export interface RelayHostInfo {
  name?: string
  platform?: string
  version?: string
}

export interface HostHelloMessage {
  type: 'host/hello'
  hostId: string
  hostKey: string
  protocolVersion: number
  host?: RelayHostInfo
}

export interface HostReadyMessage {
  type: 'host/ready'
  hostId: string
  protocolVersion: number
}

export interface DeviceOpenMessage {
  type: 'device/open'
  channelId: string
  channelToken: string
  protocolVersion: number
}

export interface HostErrorMessage {
  type: 'host/error'
  code: string
  message: string
}

export interface HostPingMessage {
  type: 'host/ping'
}

export interface HostPongMessage {
  type: 'host/pong'
}

export type RelayToHostMessage = HostReadyMessage | DeviceOpenMessage | HostErrorMessage | HostPingMessage
export type HostToRelayMessage = HostHelloMessage | HostPongMessage

export const RELAY_ERROR = {
  unauthorized: 'UNAUTHORIZED',
  badRequest: 'BAD_REQUEST',
  hostOffline: 'HOST_OFFLINE',
  hostBusy: 'HOST_BUSY',
  channelTimeout: 'CHANNEL_TIMEOUT',
  tooManyDevices: 'TOO_MANY_DEVICES',
  frameTooLarge: 'FRAME_TOO_LARGE',
} as const

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

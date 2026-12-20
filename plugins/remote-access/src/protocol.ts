/** 远程访问线路协议：宿主与手机/测试客户端共用。 */
export const PROTOCOL_VERSION = 1

export const HOST_NAME = 'Sigma Plus'

/** 事件主题：客户端按 topic 分发，不依赖具体业务字段。 */
export const TOPIC = {
  agentEvent: 'agent/event',
  agentDelta: 'agent/delta',
  agentStream: 'agent/stream',
  approvalRequest: 'approval/request',
  approvalSettled: 'approval/settled',
  questionRequest: 'question/request',
  questionPending: 'question/pending',
  questionSettled: 'question/settled',
  sessionDeleted: 'session/deleted',
  workspaceChanged: 'workspace/changed',
  llmSelection: 'llm/selection',
  notification: 'notification/arrived',
  artifact: 'artifact/delivered',
} as const

/** 线路错误码：手机端据此决定重试、重新配对或提示。 */
export const ERROR_CODE = {
  unauthorized: 'UNAUTHORIZED',
  badRequest: 'BAD_REQUEST',
  unknownMethod: 'UNKNOWN_METHOD',
  notFound: 'NOT_FOUND',
  sessionBusy: 'SESSION_BUSY',
  agentFailed: 'AGENT_FAILED',
  internal: 'INTERNAL',
} as const

export interface ClientInfo {
  name?: string
  platform?: string
  version?: string
}

export interface HelloMessage {
  type: 'hello'
  id: string
  token: string
  client?: ClientInfo
  /** 断线重连时带上已收到的最后一个事件序号；首次连接不要带。 */
  lastSeq?: number
}

/** 首次连接用一次性配对码换取设备令牌，不需要提前知道主机令牌。 */
export interface PairMessage {
  type: 'pair'
  id: string
  code: string
  client?: ClientInfo
}

export interface RpcMessage {
  type: 'rpc'
  id: string
  method: string
  params?: unknown
}

export interface PingMessage {
  type: 'ping'
  id?: string
}

export interface PongMessage {
  type: 'pong'
  id?: string
}

export type ClientMessage = HelloMessage | PairMessage | RpcMessage | PingMessage | PongMessage

export interface ReadyMessage {
  type: 'ready'
  id: string
  protocolVersion: number
  /**
   * 宿主事件流的实例标识。宿主重启后 seq 会从 1 重新开始，
   * 客户端发现 epoch 变化就必须把本地的 seq 水位清零，否则新事件会被当成重复丢弃。
   */
  epoch?: string
  host: {
    name: string
    version: string
    platform: string
  }
  capabilities: string[]
}

export interface RpcError {
  code: string
  message: string
}

export interface RpcResultMessage {
  type: 'rpcResult'
  id: string
  ok: boolean
  result?: unknown
  error?: RpcError
}

/** 配对结果：成功时只返回一次设备令牌，手机需要持久化保存。 */
export interface PairResultMessage {
  type: 'pairResult'
  id: string
  ok: boolean
  deviceId?: string
  deviceToken?: string
  host?: {
    name: string
    version: string
    platform: string
  }
  protocolVersion?: number
  error?: RpcError
}

export interface EventMessage {
  type: 'event'
  seq: number
  ts: string
  topic: string
  payload: unknown
}

export interface ErrorMessage {
  type: 'error'
  code: string
  message: string
}

export type ServerMessage = ReadyMessage | RpcResultMessage | PairResultMessage | EventMessage | ErrorMessage | PongMessage

/** RPC 方法名：宿主与客户端共用，避免两边写字符串。 */
export const METHOD = {
  status: 'status',
  start: 'server.start',
  stop: 'server.stop',
  pairingInfo: 'pairing.info',
  pairingCreate: 'pairing.create',
  pairingDevices: 'pairing.devices',
  pairingRevoke: 'pairing.revoke',
  modelsList: 'models.list',
  modelsSelection: 'models.selection',
  modelsSetSelection: 'models.setSelection',
  sessionsList: 'sessions.list',
  sessionsRead: 'sessions.read',
  sessionsDelete: 'sessions.delete',
  sessionsMarkRead: 'sessions.markRead',
  workspaceState: 'workspace.state',
  workspaceSelect: 'workspace.select',
  workspaceAddExtra: 'workspace.addExtra',
  workspaceRemoveExtra: 'workspace.removeExtra',
  fsList: 'fs.list',
  fsBrowse: 'fs.browse',
  settingsData: 'settings.data',
  agentRun: 'agent.run',
  agentCancel: 'agent.cancel',
  agentActive: 'agent.active',
  agentSubscribe: 'agent.subscribe',
  approvalsList: 'approvals.list',
  approvalsAnswer: 'approvals.answer',
  questionsList: 'questions.list',
  questionsAnswer: 'questions.answer',
  notificationsPending: 'notifications.pending',
  notificationsAck: 'notifications.ack',
  scheduleList: 'schedule.list',
  scheduleCreate: 'schedule.create',
  scheduleEdit: 'schedule.edit',
  scheduleRun: 'schedule.run',
  artifactsList: 'artifacts.list',
  artifactsRead: 'artifacts.read',
  filesUpload: 'files.upload',
  usageSnapshot: 'usage.snapshot',
} as const

export interface ActiveRunInfo {
  runId: string
  sessionId?: string
  origin: 'desktop' | 'remote'
  startedAt: string
  /** 断线恢复时的流式增量；持久消息仍以 SessionStore 为准。 */
  streamingText?: string
  streamingReasoning?: string
}

/** 设备可拉取的提醒条目；seq 单调递增，设备按它确认水位。 */
export interface NotificationInfo {
  seq: number
  id: string
  title: string
  body: string
  kind: string
  at: string
  taskId?: string
  sessionId?: string
}

/** 工作区目录项：path 是回传给 fs.list 的不透明路径（主目录相对路径 / 附加目录绝对路径）。 */
export interface FileEntryInfo {
  name: string
  path: string
  type: 'file' | 'directory'
}

/** 目标文件夹 + 附加目录；两端共用同一份状态。 */
export interface WorkspaceInfo {
  root: string
  extras: string[]
}

/** 全局模型选择：电脑端、手机、平板与定时任务共用同一份。 */
export interface LlmSelectionInfo {
  provider: string
  model: string
  reasoning?: string
}

/** 全局模型选择插件契约（可选服务；插件未启用时退回旧行为）。 */
export interface LlmSelectionServiceLike {
  get(): LlmSelectionInfo | null
  set(selection: LlmSelectionInfo | null): Promise<LlmSelectionInfo | null>
}

/** 目录选择器的一页：当前目录、上一级、盘符/根，以及可选子目录。 */
export interface BrowseInfo {
  path: string
  parent: string | null
  roots: string[]
  dirs: FileEntryInfo[]
}

/** 桌面宿主注入的工作区能力；插件只通过它改工作区，不自己维护状态。 */
export interface WorkspaceBridge {
  state(): WorkspaceInfo
  select(path: string): Promise<WorkspaceInfo>
  addExtra(path: string): Promise<WorkspaceInfo>
  removeExtra(path: string): Promise<WorkspaceInfo>
  listDir(path: string): Promise<FileEntryInfo[]>
  browse(path: string): Promise<BrowseInfo>
}

/**
 * 桌面宿主注入的阅读位置：手机端与电脑端共用一份，
 * 未读数按同一时间基准算，不各自维护。
 */
export interface UnreadBridge {
  readAt(sessionId: string): string | undefined
  /** 没有单独记录的会话以「未读起点」兜底，升级前的历史不算未读。 */
  unreadSince(): Promise<string>
  markRead(sessionId: string, at?: string): Promise<void>
}

/** 设置页只读快照：技能、MCP 服务、内核工具，全部取自电脑端当前状态。 */
export interface RemoteToolInfo {
  name: string
  description: string
}

export interface RemoteSkillInfo {
  name: string
  description: string
  enabled: boolean
  source?: string
}

export interface RemoteMcpServerInfo {
  id: string
  transport: string
  tools: string[]
  error?: string
}

export interface SettingsSnapshot {
  tools: RemoteToolInfo[]
  skills: RemoteSkillInfo[]
  mcp: RemoteMcpServerInfo[]
}

export interface RemoteRelayStatus {
  enabled: boolean
  url: string
  hostId: string
  connected: boolean
  lastError?: string
}

export interface RemoteStatus {
  running: boolean
  host: string
  port: number
  protocolVersion: number
  tokenConfigured: boolean
  clients: number
  activeRuns: ActiveRunInfo[]
  relay: RemoteRelayStatus
  lastError?: string
}

export interface PairingInfo {
  host: string
  port: number
  url: string
  token: string
  protocolVersion: number
  relay: RemoteRelayStatus
}

/** 一次性配对码：手机扫码后凭 code 换取设备令牌。 */
export interface PairingCodeInfo {
  code: string
  expiresAt: string
  /** 二维码内容，形如 sigma-remote://pair?... */
  payload: string
  /** 电脑名：手机端多主机列表用它区分不同电脑。 */
  hostName: string
  relayUrl?: string
  hostId: string
  protocolVersion: number
}

/** 对外暴露的设备信息，不包含令牌哈希。 */
export interface RemoteDeviceInfo {
  id: string
  name: string
  platform?: string
  createdAt: string
  lastSeenAt?: string
  revoked: boolean
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

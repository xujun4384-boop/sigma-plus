import { randomBytes } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { hostname } from 'node:os'
import { basename, join, resolve } from 'node:path'
import type {
  Agent,
  ApprovalBroker,
  Context,
  CredentialStore,
  JsonSchema,
  KernelPaths,
  LlmMessage,
  LlmRouter,
  PluginRpcRegistry,
  SessionEvent,
  SessionStore,
  ToolRegistry,
  UserQuestionBroker,
  UserQuestionReply,
} from '@sigma-plus/core'
import { AgentBridge, SessionBusyError, type AgentRuntimeEvent, type WorkspaceService } from './agent-bridge.ts'
import type { EventBus } from '@sigma-plus/core'
import { countConversationTurns, countUnreadReplies, replayMessages } from '@sigma-plus/core'
import type { AuthResult, DispatchContext, PairOutcome } from './client-session.ts'
import { RemoteError, errorMessage } from './errors.ts'
import { RemoteHub } from './hub.ts'
import { RelayClient, type RelayStatus } from './relay-client.ts'
import { RemoteServer } from './server.ts'
import { RemoteStateStore } from './store.ts'
import { NotificationStore } from './notify-store.ts'
import { resolveSetting } from './settings.ts'
import { CHUNK_LIMIT, isUploadId, sanitizeFileName, uploadPath, writeUploadChunk } from './uploads.ts'
import {
  ERROR_CODE,
  HOST_NAME,
  METHOD,
  PROTOCOL_VERSION,
  TOPIC,
  isRecord,
  readString,
  type PairingCodeInfo,
  type PairingInfo,
  type RemoteDeviceInfo,
  type RemoteRelayStatus,
  type RemoteStatus,
  type ActiveRunInfo,
  type WorkspaceBridge,
  type WorkspaceInfo,
  type LlmSelectionInfo,
  type LlmSelectionServiceLike,
  type FileEntryInfo,
  type BrowseInfo,
  type SettingsSnapshot,
  type UnreadBridge,
} from './protocol.ts'
import { tokenMatches } from './token.ts'

export interface RemoteAccessConfig {
  autoStart?: boolean
  host?: string
  port?: number
  token?: string
  hostName?: string
  relayUrl?: string
  relayUrlEnv?: string
  relayUrlKey?: string
  hostKey?: string
  hostKeyEnv?: string
  hostKeyKey?: string
}

/** 中转地址与主机密钥的默认凭据引用名；配置里可改，保持与 relay 部署一致。 */
const DEFAULT_RELAY_URL_ENV = 'SIGMA_RELAY_URL'
const DEFAULT_HOST_KEY_ENV = 'SIGMA_RELAY_HOST_KEY'
const HOST_VERSION = '0.1.0'

/** 手机端一轮最多附几张图；base64 长度上限约对应 8MB 原图。 */
const MAX_IMAGES = 8
const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_IMAGE_BASE64 = 11 * 1024 * 1024
/** 分块 base64 上限略高于原始字节上限（base64 膨胀 4/3）。 */
const MAX_UPLOAD_CHUNK_BASE64 = Math.ceil(CHUNK_LIMIT * 4 / 3) + 1024

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    autoStart: {
      type: 'boolean',
      default: true,
      title: '启动时自动开启',
      description: '插件加载后自动启动本地 WebSocket 网关；只监听本机地址时是安全的',
    },
    host: {
      type: 'string',
      default: '127.0.0.1',
      title: '监听地址',
      description: '默认只监听本机；局域网试验时可改为 0.0.0.0，并确保令牌不泄露',
    },
    port: {
      type: 'integer',
      minimum: 0,
      default: 17890,
      title: '监听端口',
      description: '0 表示由系统分配随机端口，实际端口会写入 remote/state.json',
    },
    token: {
      type: 'string',
      default: '',
      title: '访问令牌',
      description: '留空时首次启动自动生成并保存到 remote/state.json',
    },
    hostName: {
      type: 'string',
      default: '',
      title: '电脑名称',
      description: '手机端列表里显示的名字；留空使用系统主机名',
    },
    relayUrl: {
      type: 'string',
      default: '',
      title: '中转地址',
      description: '例如 wss://relay.example.com；留空时按引用从凭据/环境变量读取',
    },
    relayUrlEnv: {
      type: 'string',
      default: DEFAULT_RELAY_URL_ENV,
      title: '中转地址的环境变量名',
      description: '中转地址留空时读取该变量（也读 .env）',
    },
    relayUrlKey: {
      type: 'string',
      default: '',
      title: '中转地址的托管凭据名',
      description: '设置 → 模型/凭据里保存的键名，优先级高于环境变量',
    },
    hostKey: {
      type: 'string',
      default: '',
      title: '中转主机密钥',
      description: '与中转服务 RELAY_HOST_KEY 保持一致；留空时按引用从凭据/环境变量读取',
    },
    hostKeyEnv: {
      type: 'string',
      default: DEFAULT_HOST_KEY_ENV,
      title: '主机密钥的环境变量名',
      description: '主机密钥留空时读取该变量（也读 .env）',
    },
    hostKeyKey: {
      type: 'string',
      default: '',
      title: '主机密钥的托管凭据名',
      description: '设置里保存的键名，优先级高于环境变量',
    },
  },
}

export const inject = [
  'agent',
  'session',
  'llm',
  'approval',
  'questions',
  'workspace',
  'events',
  'paths',
  'credentials',
  'rpc',
]

interface SessionSummary {
  id: string
  title: string
  updatedAt: string
  /** 电脑端按自己的时区格式化好的展示时间，手机直接显示，不再自行换算。 */
  updatedAtLabel: string
  /** 对话轮数：一条用户输入算一轮。 */
  turnCount: number
  /** 兼容旧版手机客户端：与 turnCount 同值（旧版本按「条」展示）。 */
  messageCount: number
  /** 正在运行 / 最近一轮完成 / 中断 / 失败：由运行登记与持久事件共同决定。 */
  status: SessionTurnStatus
  /** 上次看过之后又完成的回合数；0 表示没有未读。 */
  unreadCount: number
  model?: string
  provider?: string
}

type SessionTurnStatus = 'running' | 'completed' | 'interrupted' | 'failed'

export async function apply(ctx: Context, config: RemoteAccessConfig): Promise<void> {
  const paths = ctx.require<KernelPaths>('paths')
  const sessions = ctx.require<SessionStore>('session')
  const llm = ctx.require<LlmRouter>('llm')
  const approval = ctx.require<ApprovalBroker>('approval')
  const questions = ctx.require<UserQuestionBroker>('questions')
  const workspace = ctx.require<WorkspaceService>('workspace')
  const events = ctx.require<EventBus>('events')
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  const agent = ctx.require<Agent>('agent')
  const credentials = ctx.require<CredentialStore>('credentials')
  const logger = ctx.logger

  const store = new RemoteStateStore(join(paths.homeDir, 'remote', 'state.json'))
  await store.load()
  // 提醒队列跟着电脑走：没被手机选中的那台，通知就在这里攒着。
  const notifications = new NotificationStore(join(paths.homeDir, 'remote', 'notifications.json'))
  await notifications.load()

  const hub = new RemoteHub()
  const bridge = new AgentBridge(hub, workspace, logger)
  bridge.bind(agent)

  const syncAgent = (): void => {
    const current = ctx.get<Agent>('agent')
    if (current) bridge.bind(current)
    else bridge.unbind()
  }
  const offService = ctx.onServiceChange(syncAgent)
  ctx.effect(() => () => {
    offService.dispose()
    bridge.unbind()
  })

  const offApprovalRequest = approval.onRequest((request) => {
    hub.publish(TOPIC.approvalRequest, request)
  })
  const offApprovalSettled = approval.events.on('approval/settled', (payload) => {
    hub.publish(TOPIC.approvalSettled, payload)
  })
  const offQuestionRequest = questions.onRequest((request) => {
    hub.publish(TOPIC.questionRequest, request)
  })
  const offQuestionPending = questions.onPending((request) => {
    hub.publish(TOPIC.questionPending, request)
  })
  const offQuestionSettled = questions.onSettled((result) => {
    hub.publish(TOPIC.questionSettled, result)
  })
  ctx.effect(() => () => {
    offApprovalRequest.dispose()
    offApprovalSettled.dispose()
    offQuestionRequest.dispose()
    offQuestionPending.dispose()
    offQuestionSettled.dispose()
  })

  // 工作区（目标文件夹）变化：任何一端改的，另一端都要立刻看到。
  const offWorkspaceChanged = events.on<WorkspaceInfo>(TOPIC.workspaceChanged, (payload) => {
    hub.publish(TOPIC.workspaceChanged, payload)
  })
  ctx.effect(() => () => offWorkspaceChanged.dispose())

  // 全局模型选择变化：任一端（桌面 / 手机 / 平板）修改后广播给所有在线设备。
  const offLlmSelection = events.on<LlmSelectionInfo | null>('llm-selection/changed', (payload) => {
    hub.publish(TOPIC.llmSelection, payload)
  })
  ctx.effect(() => () => offLlmSelection.dispose())

  // 定时任务到点：先入队再广播。设备在线就实时弹，离线则留着等下次拉取。
  const offScheduleFired = events.on<Record<string, unknown>>('schedule/fired', (payload) => {
    if (!isRecord(payload) || payload.notify === false) return
    const title = typeof payload.title === 'string' && payload.title ? payload.title : '定时任务'
    const prompt = typeof payload.prompt === 'string' ? payload.prompt : ''
    void notifications.enqueue({
      title: `定时任务 · ${title}`,
      body: prompt.length > 200 ? `${prompt.slice(0, 200)}…` : prompt,
      kind: 'schedule',
      at: typeof payload.at === 'string' ? payload.at : new Date().toISOString(),
      ...(typeof payload.id === 'string' ? { taskId: payload.id } : {}),
      ...(typeof payload.sessionId === 'string' ? { sessionId: payload.sessionId } : {}),
    }).then((item) => {
      hub.publish(TOPIC.notification, item)
      logger.info(`已排队定时任务提醒: ${title}`)
    }).catch((error: unknown) => {
      logger.warn('写入定时任务提醒失败', error)
    })
  })
  ctx.effect(() => () => offScheduleFired.dispose())

  // 产物交付：在线设备立刻收到卡片，离线则等下次打开会话时再 list。
  const offArtifact = events.on<Record<string, unknown>>(TOPIC.artifact, (payload) => {
    hub.publish(TOPIC.artifact, payload)
  })
  ctx.effect(() => () => offArtifact.dispose())

  let server: RemoteServer | undefined
  let lastError: string | undefined
  let relay: RelayClient | undefined
  let relayError: string | undefined
  const relayUrl = resolveSetting(
    config.relayUrl,
    {
      ...(config.relayUrlKey?.trim() ? { key: config.relayUrlKey.trim() } : {}),
      env: config.relayUrlEnv?.trim() || DEFAULT_RELAY_URL_ENV,
    },
    credentials,
  )
  const hostKey = resolveSetting(
    config.hostKey,
    {
      ...(config.hostKeyKey?.trim() ? { key: config.hostKeyKey.trim() } : {}),
      env: config.hostKeyEnv?.trim() || DEFAULT_HOST_KEY_ENV,
    },
    credentials,
  )
  /** 电脑名同时用于二维码与 ready 帧：手机端多主机列表靠它区分。 */
  const hostName = config.hostName?.trim() || hostname() || HOST_NAME
  const hostInfo = { name: hostName, version: HOST_VERSION, platform: process.platform }
  const PAIRING_TTL_MS = 5 * 60_000
  const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let activePairing: { code: string; expiresAt: number } | undefined

  const onClientAuth = (client: {
    name: string
    platform: string
    connectedAt: string
    deviceId?: string
  }): void => {
    const suffix = client.deviceId ? ` [${client.deviceId}]` : ''
    logger.info(`远程客户端已连接: ${client.name} (${client.platform})${suffix}`)
  }

  const relayState = (): RemoteRelayStatus => {
    const live: RelayStatus | undefined = relay?.status()
    if (live) return live
    return {
      enabled: Boolean(relayUrl),
      url: relayUrl,
      hostId: store.state.hostId,
      connected: false,
      ...(relayError ? { lastError: relayError } : {}),
    }
  }

  const configuredHost = (): string => config.host?.trim() || '127.0.0.1'
  const configuredPort = (): number => (
    typeof config.port === 'number' && Number.isInteger(config.port) && config.port >= 0
      ? config.port
      : 17890
  )
  const effectiveToken = (): string => config.token?.trim() || store.token

  function normalizePairingCode(value: string): string {
    return value.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  }

  function generatePairingCode(): string {
    const bytes = randomBytes(12)
    let raw = ''
    for (const byte of bytes) raw += PAIRING_ALPHABET.charAt(byte % PAIRING_ALPHABET.length)
    return raw.replace(/(.{4})(?=.)/g, '$1-')
  }

  function pairingPayload(code: string): string {
    const params = new URLSearchParams({
      v: String(PROTOCOL_VERSION),
      host: store.state.hostId,
      name: hostName,
      code: normalizePairingCode(code),
    })
    if (relayUrl) params.set('relay', relayUrl)
    return `sigma-remote://pair?${params.toString()}`
  }

  /** 电脑端主令牌拥有管理权限；设备令牌只能使用会话与对话能力。 */
  function verifyToken(token: string): AuthResult | undefined {
    if (token && tokenMatches(effectiveToken(), token)) {
      return { name: 'desktop', platform: 'host', host: true }
    }
    const device = store.findDeviceByToken(token)
    if (!device) return undefined
    return {
      name: device.name,
      platform: device.platform ?? 'android',
      deviceId: device.id,
    }
  }

  function createPairingCode(): PairingCodeInfo {
    const code = generatePairingCode()
    const expiresAt = Date.now() + PAIRING_TTL_MS
    activePairing = { code, expiresAt }
    return {
      code,
      expiresAt: new Date(expiresAt).toISOString(),
      payload: pairingPayload(code),
      hostName,
      ...(relayUrl ? { relayUrl } : {}),
      hostId: store.state.hostId,
      protocolVersion: PROTOCOL_VERSION,
    }
  }

  async function pairDevice(
    code: string,
    client: { name?: string; platform?: string; version?: string },
  ): Promise<PairOutcome> {
    const active = activePairing
    if (
      !active
      || Date.now() > active.expiresAt
      || normalizePairingCode(active.code) !== normalizePairingCode(code)
    ) {
      throw new RemoteError(ERROR_CODE.unauthorized, '配对码无效或已过期')
    }
    const name = client.name?.trim() || 'Android 设备'
    const platform = client.platform?.trim() || 'android'
    const { device, token } = await store.createDevice({ name, platform })
    activePairing = undefined
    logger.info(`设备配对成功: ${name} (${device.id})`)
    return { deviceId: device.id, deviceToken: token, name, platform }
  }

  function listDevices(): RemoteDeviceInfo[] {
    return store.devices().map((device) => ({
      id: device.id,
      name: device.name,
      ...(device.platform ? { platform: device.platform } : {}),
      createdAt: device.createdAt,
      ...(device.lastSeenAt ? { lastSeenAt: device.lastSeenAt } : {}),
      revoked: device.revoked === true,
    }))
  }

  function markDeviceSeen(deviceId: string): void {
    void store.touchDevice(deviceId).catch((error) => {
      logger.warn('更新设备在线时间失败', error)
    })
  }

  async function revokeDevice(params: unknown): Promise<unknown> {
    const data = isRecord(params) ? params : {}
    const id = readString(data.id)
    if (!id) throw new RemoteError(ERROR_CODE.badRequest, '缺少设备 id')
    const revoked = await store.revokeDevice(id)
    if (revoked) hub.closeDevice(id)
    return { ok: revoked }
  }

  function status(): RemoteStatus {
    return {
      running: server?.running === true,
      host: server?.host ?? configuredHost(),
      port: server?.port ?? configuredPort(),
      protocolVersion: PROTOCOL_VERSION,
      tokenConfigured: effectiveToken().length > 0,
      clients: hub.size,
      activeRuns: bridge.activeRuns(),
      relay: relayState(),
      ...(lastError ? { lastError } : {}),
    }
  }

  function pairingInfo(): PairingInfo {
    const host = (server?.host ?? configuredHost()) === '0.0.0.0'
      ? '127.0.0.1'
      : (server?.host ?? configuredHost())
    const port = server?.port ?? (store.state.port > 0 ? store.state.port : configuredPort())
    return {
      host,
      port,
      url: `ws://${host}:${port}/ws`,
      token: effectiveToken(),
      protocolVersion: PROTOCOL_VERSION,
      relay: relayState(),
    }
  }

  async function startServer(): Promise<RemoteStatus> {
    if (server?.running) return status()
    const instance = new RemoteServer({
      host: configuredHost(),
      port: configuredPort(),
      verifyToken,
      hub,
      dispatch,
      logger,
      hostInfo,
      capabilities: ['stream', 'sessions', 'models', 'approvals', 'questions', 'pairing', 'devices'],
      onPair: pairDevice,
      onDeviceSeen: markDeviceSeen,
      onAuth: onClientAuth,
    })
    try {
      const handle = await instance.start()
      await store.setEndpoint(configuredHost(), handle.port)
      server = instance
      lastError = undefined
      return status()
    } catch (error) {
      lastError = errorMessage(error)
      try {
        await instance.stop()
      } catch {
        // 启动失败时关闭残留监听；原始错误更重要。
      }
      if (server === instance) server = undefined
      throw new RemoteError(ERROR_CODE.internal, `启动网关失败: ${lastError}`)
    }
  }

  async function stopServer(): Promise<RemoteStatus> {
    const current = server
    server = undefined
    if (current) {
      try {
        await current.stop()
      } catch (error) {
        lastError = errorMessage(error)
      }
    }
    return status()
  }

  const HOST_ONLY_METHODS = new Set<string>([
    METHOD.start,
    METHOD.stop,
    METHOD.pairingInfo,
    METHOD.pairingCreate,
    METHOD.pairingDevices,
    METHOD.pairingRevoke,
  ])

  async function dispatch(
    method: string,
    params: unknown,
    context: DispatchContext,
  ): Promise<unknown> {
    if (HOST_ONLY_METHODS.has(method) && !context.host) {
      throw new RemoteError(ERROR_CODE.unauthorized, '该操作仅限电脑端')
    }

    switch (method) {
      case METHOD.status:
        return status()
      case METHOD.start:
        return startServer()
      case METHOD.stop:
        return stopServer()
      case METHOD.pairingInfo:
        return pairingInfo()
      case METHOD.pairingCreate:
        return createPairingCode()
      case METHOD.pairingDevices:
        return { items: listDevices() }
      case METHOD.pairingRevoke:
        return revokeDevice(params)
      case METHOD.modelsList:
        return llm.listModels()
      case METHOD.modelsSelection:
        return llmSelectionService(ctx)?.get() ?? null
      case METHOD.modelsSetSelection:
        return setLlmSelection(ctx, params)
      case METHOD.sessionsList:
        return listSessions(sessions, workspace, params, bridge.activeRuns(), ctx.get<UnreadBridge>('unread-bridge'))
      case METHOD.sessionsRead:
        return readSession(sessions, params)
      case METHOD.sessionsMarkRead:
        return markSessionRead(ctx, params)
      case METHOD.sessionsDelete:
        return deleteSession(sessions, hub, params, bridge)
      case METHOD.workspaceState:
        return currentWorkspace(ctx, workspace)
      case METHOD.workspaceSelect:
        return requireWorkspaceBridge(ctx).select(requireDirectoryParam(params))
      case METHOD.workspaceAddExtra:
        return requireWorkspaceBridge(ctx).addExtra(requireDirectoryParam(params))
      case METHOD.workspaceRemoveExtra:
        return requireWorkspaceBridge(ctx).removeExtra(requireDirectoryParam(params))
      case METHOD.fsList:
        return { entries: await requireWorkspaceBridge(ctx).listDir(directoryParam(params)) }
      case METHOD.fsBrowse:
        return requireWorkspaceBridge(ctx).browse(directoryParam(params))
      case METHOD.settingsData:
        return settingsSnapshot(ctx, workspace, rpc)
      case METHOD.agentRun:
        return runAgent(bridge, sessions, params, ctx)
      case METHOD.agentCancel:
        return cancelRun(bridge, params)
      case METHOD.agentActive:
        return bridge.activeRuns()
      case METHOD.agentSubscribe:
        return subscribeAgentEvents(bridge, events, params)
      case METHOD.approvalsList:
        return approval.pending()
      case METHOD.approvalsAnswer:
        return answerApproval(approval, params)
      case METHOD.questionsList:
        return questions.pending()
      case METHOD.questionsAnswer:
        return answerQuestion(questions, params)
      case METHOD.notificationsPending:
        return { items: notifications.pending(requireDeviceId(context), readLimit(params)) }
      case METHOD.notificationsAck:
        return ackNotifications(notifications, requireDeviceId(context), params)
      case METHOD.scheduleList:
        return rpc.invoke('schedule', 'list', params ?? {}, ctx)
      case METHOD.scheduleCreate:
        return rpc.invoke('schedule', 'create', params ?? {}, ctx)
      case METHOD.scheduleEdit:
        return rpc.invoke('schedule', 'edit', params ?? {}, ctx)
      case METHOD.scheduleRun:
        return rpc.invoke('schedule', 'run', params ?? {}, ctx)
      case METHOD.artifactsList:
        return rpc.invoke('tool-deliver', 'list', params ?? {}, ctx)
      case METHOD.artifactsRead:
        return rpc.invoke('tool-deliver', 'read', params ?? {}, ctx)
      case METHOD.filesUpload:
        return uploadAttachment(paths, params)
      case METHOD.usageSnapshot:
        return usageSnapshot(rpc, ctx)
      default:
        throw new RemoteError(ERROR_CODE.unknownMethod, `未知方法: ${method}`)
    }
  }

  const register = (operation: string, description: string): void => {
    ctx.effect(() => rpc.register(ctx, operation, {
      description,
      execute: (payload: unknown) => dispatch(operation, payload, { host: true }),
    }))
  }

  register(METHOD.status, '查看远程访问网关状态')
  register(METHOD.start, '启动远程访问网关')
  register(METHOD.stop, '停止远程访问网关')
  register(METHOD.pairingInfo, '读取配对信息与访问令牌')
  register(METHOD.pairingCreate, '生成一次性配对码')
  register(METHOD.pairingDevices, '列出已配对设备')
  register(METHOD.pairingRevoke, '吊销已配对设备')
  register(METHOD.modelsList, '列出可用模型')
  register(METHOD.modelsSelection, '读取全局模型选择')
  register(METHOD.modelsSetSelection, '修改全局模型选择（与电脑端及其他设备同步）')
  register(METHOD.sessionsList, '列出当前工作区的会话')
  register(METHOD.sessionsRead, '读取一个会话的完整事件')
  register(METHOD.sessionsMarkRead, '把一个会话标记为已读到最新')
  register(METHOD.sessionsDelete, '删除会话并通知所有已连接设备')
  register(METHOD.workspaceState, '读取当前目标文件夹与附加目录')
  register(METHOD.workspaceSelect, '切换目标文件夹（与电脑端同步）')
  register(METHOD.workspaceAddExtra, '添加附加目录')
  register(METHOD.workspaceRemoveExtra, '移除附加目录')
  register(METHOD.fsList, '列出一个工作区目录的内容')
  register(METHOD.fsBrowse, '在电脑上浏览目录，用于选择目标文件夹')
  register(METHOD.settingsData, '读取技能 / MCP / 内核工具的只读快照')
  register(METHOD.agentRun, '发起或续写一轮对话')
  register(METHOD.agentCancel, '中止一轮远程对话')
  register(METHOD.agentActive, '查看正在运行的对话')
  register(METHOD.agentSubscribe, '订阅电脑与手机共享的实时运行事件')
  register(METHOD.approvalsList, '列出等待中的审批')
  register(METHOD.approvalsAnswer, '回答一次审批')
  register(METHOD.questionsList, '列出等待中的提问')
  register(METHOD.questionsAnswer, '回答一次提问')
  register(METHOD.filesUpload, '接收手机端上传的附件（分块 base64）')
  register(METHOD.usageSnapshot, '读取厂商余额 / 配额快照')

  ctx.effect(() => () => {
    void stopServer()
    relay?.stop()
  })

  if (relayUrl) {
    if (!hostKey) {
      relayError = '已配置中转地址但缺少 hostKey'
      logger.warn(relayError)
    } else {
      relay = new RelayClient({
        relayUrl,
        hostId: store.state.hostId,
        hostKey,
        verifyToken,
        hub,
        dispatch,
        logger,
        host: hostInfo,
        capabilities: ['stream', 'sessions', 'models', 'approvals', 'questions', 'pairing', 'devices'],
        onPair: pairDevice,
        onDeviceSeen: markDeviceSeen,
        onAuth: onClientAuth,
        onStatus: (relayStatus) => {
          relayError = relayStatus.lastError
          void store.setRelay(relayUrl, relayStatus.connected).catch((error) => {
            logger.warn('保存中转状态失败', error)
          })
        },
      })
      relay.start()
      await store.setRelay(relayUrl, false)
    }
  }

  if (config.autoStart !== false) {
    try {
      await startServer()
    } catch (error) {
      lastError = errorMessage(error)
      logger.error('远程访问网关自动启动失败', errorMessage(error))
    }
  }

  logger.info(`远程访问插件已就绪，状态文件: ${store.file}`)
}

function llmSelectionService(ctx: Context): LlmSelectionServiceLike | undefined {
  return ctx.get<LlmSelectionServiceLike>('llm-selection')
}

async function setLlmSelection(ctx: Context, params: unknown): Promise<unknown> {
  const data = isRecord(params) ? params : {}
  const provider = readString(data.provider)
  const model = readString(data.model)
  if (!provider || !model) throw new RemoteError(ERROR_CODE.badRequest, '缺少 provider 或 model')
  const reasoning = typeof data.reasoning === 'string' ? data.reasoning : undefined
  const service = llmSelectionService(ctx)
  if (!service) throw new RemoteError(ERROR_CODE.unknownMethod, '电脑端未启用全局模型选择插件')
  return service.set({
    provider,
    model,
    ...(reasoning === undefined ? {} : { reasoning }),
  })
}

async function runAgent(
  bridge: AgentBridge,
  sessions: SessionStore,
  params: unknown,
  ctx: Context,
): Promise<unknown> {
  const data = isRecord(params) ? params : {}
  const prompt = typeof data.prompt === 'string' ? data.prompt.trim() : ''
  if (!prompt) throw new RemoteError(ERROR_CODE.badRequest, '缺少 prompt')

  const sessionId = readString(data.sessionId)
  if (sessionId) {
    assertSessionId(sessionId)
    const events = await sessions.read(sessionId)
    if (events.length === 0) throw new RemoteError(ERROR_CODE.notFound, '会话不存在')
  }

  const runId = readString(data.runId)
  // 普通会话统一跟随全局模型选择；客户端传来的路由只在电脑端没有全局选择时兜底。
  const global = llmSelectionService(ctx)?.get()
  const provider = global?.provider ?? readString(data.provider)
  const model = global?.model ?? readString(data.model)
  const reasoning = global ? (global.reasoning ?? '') : readString(data.reasoning)
  const mode = readString(data.mode)
  if (mode !== undefined && mode !== 'agent' && mode !== 'creator') {
    throw new RemoteError(ERROR_CODE.badRequest, 'mode 仅支持 agent / creator')
  }
  const images = readImages(data.images)

  try {
    const result = await bridge.runRemote({
      ...(runId ? { runId } : {}),
      ...(sessionId ? { sessionId } : {}),
      prompt,
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(reasoning ? { reasoning } : {}),
      ...(mode ? { mode } : {}),
      ...(images.length > 0 ? { images } : {}),
    })
    return {
      runId: result.runId,
      sessionId: result.sessionId,
      text: result.text,
      stopReason: result.stopReason,
      ...(result.usage ? { usage: result.usage } : {}),
      ...(result.failure ? { failure: result.failure } : {}),
    }
  } catch (error) {
    if (error instanceof SessionBusyError) {
      throw new RemoteError(ERROR_CODE.sessionBusy, error.message)
    }
    throw new RemoteError(ERROR_CODE.agentFailed, errorMessage(error))
  }
}

/** 宿主通过插件 RPC 接入同一个事件源，避免为桌面复制一套 Agent 业务。 */
function subscribeAgentEvents(bridge: AgentBridge, events: EventBus, params: unknown): { active: ActiveRunInfo[] } {
  const data = isRecord(params) ? params : {}
  const subscribe = data.subscribe === true
  if (subscribe) {
    bridge.setListener((event: AgentRuntimeEvent) => {
      events.emit('remote-access/agent', event)
    })
  } else {
    bridge.setListener(undefined)
  }
  return { active: bridge.activeRuns() }
}

/** 图片入参：与桌面端同一套 image parts，只接受白名单 MIME 与有上限的 base64。 */
function readImages(value: unknown): Array<{ mediaType: string; data: string; name?: string }> {
  if (!Array.isArray(value) || value.length === 0) return []
  if (value.length > MAX_IMAGES) {
    throw new RemoteError(ERROR_CODE.badRequest, `一次最多发送 ${MAX_IMAGES} 张图片`)
  }
  const images: Array<{ mediaType: string; data: string; name?: string }> = []
  for (const raw of value) {
    if (!isRecord(raw)) continue
    const mediaType = readString(raw.mediaType)
    const data = readString(raw.data)
    if (!mediaType || !data) continue
    if (!IMAGE_MEDIA_TYPES.has(mediaType)) {
      throw new RemoteError(ERROR_CODE.badRequest, `不支持的图片类型: ${mediaType}`)
    }
    if (data.length > MAX_IMAGE_BASE64) {
      throw new RemoteError(ERROR_CODE.badRequest, '图片过大，请压缩后再发送')
    }
    const name = readString(raw.name)
    images.push({ mediaType, data, ...(name ? { name } : {}) })
  }
  return images
}

/** 手机端分块上传：路径由 uploadId + 文件名推导，因此不需要服务端保存上传状态。 */
async function uploadAttachment(paths: KernelPaths, params: unknown): Promise<unknown> {
  const data = isRecord(params) ? params : {}
  const uploadId = data.uploadId
  if (!isUploadId(uploadId)) {
    throw new RemoteError(ERROR_CODE.badRequest, '缺少有效的 uploadId')
  }
  const name = sanitizeFileName(data.name)
  const offset = typeof data.offset === 'number' && Number.isFinite(data.offset)
    ? Math.max(0, Math.trunc(data.offset))
    : 0
  const encoded = readString(data.data) ?? ''
  if (!encoded) throw new RemoteError(ERROR_CODE.badRequest, '缺少分块数据')
  if (encoded.length > MAX_UPLOAD_CHUNK_BASE64) {
    throw new RemoteError(ERROR_CODE.badRequest, '单个分块过大')
  }
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length > CHUNK_LIMIT) {
    throw new RemoteError(ERROR_CODE.badRequest, '单个分块超过上限')
  }
  const file = uploadPath(paths.homeDir, uploadId, name)
  try {
    const { size } = await writeUploadChunk(file, offset, bytes)
    return {
      path: file,
      name,
      offset: offset + bytes.length,
      size,
      done: data.done === true,
    }
  } catch (error) {
    throw new RemoteError(ERROR_CODE.badRequest, errorMessage(error))
  }
}

function cancelRun(bridge: AgentBridge, params: unknown): unknown {  const data = isRecord(params) ? params : {}
  const runId = readString(data.runId)
  if (!runId) throw new RemoteError(ERROR_CODE.badRequest, '缺少 runId')
  return { cancelled: bridge.cancel(runId) }
}

function answerApproval(approval: ApprovalBroker, params: unknown): unknown {
  const data = isRecord(params) ? params : {}
  const id = readString(data.id)
  if (!id || typeof data.allow !== 'boolean') {
    throw new RemoteError(ERROR_CODE.badRequest, '缺少审批 id 或 allow')
  }
  approval.settle(id, data.allow ? 'allowed-once' : 'rejected')
  return { ok: true }
}

function answerQuestion(questions: UserQuestionBroker, params: unknown): unknown {
  const data = isRecord(params) ? params : {}
  const requestId = readString(data.requestId)
  const reply = parseQuestionReply(data.reply)
  if (!requestId || !reply) {
    throw new RemoteError(ERROR_CODE.badRequest, '缺少 requestId 或回答格式不合法')
  }
  try {
    return { ok: questions.answer(requestId, reply) }
  } catch (error) {
    throw new RemoteError(ERROR_CODE.badRequest, errorMessage(error))
  }
}

function parseQuestionReply(value: unknown): UserQuestionReply | undefined {
  if (!isRecord(value)) return undefined
  if (value.cancelled === true) return { cancelled: true }
  if (!Array.isArray(value.answers)) return undefined
  const answers: Array<{ id: string; selected: string[]; custom?: string }> = []
  for (const row of value.answers) {
    if (!isRecord(row)) return undefined
    const id = typeof row.id === 'string' ? row.id : ''
    if (!id || !Array.isArray(row.selected)) return undefined
    const selected = row.selected.filter((item): item is string => typeof item === 'string')
    if (selected.length !== row.selected.length) return undefined
    answers.push({
      id,
      selected,
      ...(typeof row.custom === 'string' ? { custom: row.custom } : {}),
    })
  }
  return { answers }
}

/**
 * 会话列表的静态部分（与「谁在看」「是否有未读」无关）按文件 mtime 缓存。
 *
 * 手机端每收到一轮 turn/end 都会 refreshSessions()，而这里要扫上百个会话文件；
 * 每次全量 read + replayMessages 会让「列表刷新」比「打开会话」还慢。
 * 只缓存能由日志本身决定、不随运行状态变化的部分；状态与未读每次现算。
 */
interface SessionListCacheEntry {
  mtimeMs: number
  size: number
  meta: SessionMetaLike
  title: string
  updatedAt: string
  turnCount: number
  /** 最近一轮的判定结果来自事件本身，运行中与否在缓存之外叠加。 */
  status: SessionTurnStatus
  /** 上次算未读时用的阅读位置；位置没变就不用重读会话。 */
  unreadAt?: string
  unreadCount: number
}

/** 列表只需要 meta 的这几个字段；其余字段原样忽略。 */
interface SessionMetaLike {
  cwd?: unknown
  model?: unknown
  provider?: unknown
  parentSessionId?: unknown
  title?: unknown
}

const sessionListCache = new Map<string, SessionListCacheEntry>()
const SESSION_LIST_CACHE_LIMIT = 800

async function listSessions(
  sessions: SessionStore,
  workspace: WorkspaceService,
  params: unknown,
  activeRuns: readonly ActiveRunInfo[] = [],
  unread?: UnreadBridge,
): Promise<{ items: SessionSummary[]; total: number }> {
  const data = isRecord(params) ? params : {}
  const limit = clampInt(data.limit, 50, 1, 100)
  const offset = clampInt(data.offset, 0, 0, 10_000)
  const roots = workspace.roots().map(pathKey)
  const runningSessions = new Set(activeRuns.map((run) => run.sessionId).filter(Boolean))
  const unreadSince = unread ? await unread.unreadSince() : undefined
  const ids = await sessions.list()
  const items: SessionSummary[] = []
  const cacheDir = sessions.dir

  for (const id of ids.slice(0, 400)) {
    const file = join(cacheDir, `${id}.jsonl`)
    let signature: { mtimeMs: number; size: number }
    try {
      const info = await stat(file)
      signature = { mtimeMs: info.mtimeMs, size: info.size }
    } catch {
      sessionListCache.delete(file)
      continue
    }
    let entry = sessionListCache.get(file)
    if (!entry || entry.mtimeMs !== signature.mtimeMs || entry.size !== signature.size) {
      let events: SessionEvent[]
      try {
        events = await sessions.read(id)
      } catch {
        continue
      }
      if (events.length === 0) continue
      const meta = sessionMeta(events)
      if (!meta) continue
      const last = events[events.length - 1]
      entry = {
        mtimeMs: signature.mtimeMs,
        size: signature.size,
        meta: meta as SessionMetaLike,
        title: sessionTitle(events),
        updatedAt: last?.ts ?? events[0]?.ts ?? new Date().toISOString(),
        turnCount: countTurns(events),
        status: sessionTurnStatus(events),
        unreadCount: 0,
      }
      sessionListCache.set(file, entry)
    }
    const meta = entry.meta
    const cwd = meta.cwd
    if (typeof cwd !== 'string' || !cwd) continue
    if (!roots.some((root) => pathKey(cwd) === root)) continue
    if (typeof meta.parentSessionId === 'string' && meta.parentSessionId) continue
    const readAt = unread ? unread.readAt(id) ?? unreadSince : undefined
    // 未读数只在 readAt 变化时才需要重算：readAt 没变时直接沿用上次结果，
    // 否则每刷新一次列表又要重读全部会话。
    let unreadCount = 0
    if (readAt !== undefined) {
      if (entry.unreadAt === readAt) {
        unreadCount = entry.unreadCount
      } else {
        try {
          unreadCount = countUnreadReplies(await sessions.read(id), readAt)
        } catch {
          unreadCount = 0
        }
        entry.unreadAt = readAt
        entry.unreadCount = unreadCount
      }
    }
    items.push({
      id,
      title: entry.title,
      updatedAt: entry.updatedAt,
      updatedAtLabel: formatSessionTime(entry.updatedAt),
      turnCount: entry.turnCount,
      messageCount: entry.turnCount,
      status: runningSessions.has(id) ? 'running' : entry.status,
      unreadCount,
      ...(typeof meta.model === 'string' ? { model: meta.model } : {}),
      ...(typeof meta.provider === 'string' ? { provider: meta.provider } : {}),
    })
  }
  // 缓存不能无限长：会话删掉 / 换工作区后旧条目要能被淘汰。
  if (sessionListCache.size > SESSION_LIST_CACHE_LIMIT) {
    const keep = new Set(ids.slice(0, 400).map((id) => join(cacheDir, `${id}.jsonl`)))
    for (const key of [...sessionListCache.keys()]) {
      if (!keep.has(key)) sessionListCache.delete(key)
    }
  }

  // 运行中的会话置顶，其余按更新时间：并行的任务不会被翻页挤掉。
  items.sort((left, right) => (
    Number(right.status === 'running') - Number(left.status === 'running')
    || right.updatedAt.localeCompare(left.updatedAt)
  ))
  return { items: items.slice(offset, offset + limit), total: items.length }
}

/** 手机端打开 / 正在看的会话：与电脑端共用同一份阅读位置。 */
async function markSessionRead(ctx: Context, params: unknown): Promise<{ ok: boolean; id: string }> {
  const data = isRecord(params) ? params : {}
  const id = readString(data.sessionId) ?? readString(data.id)
  if (!id) throw new RemoteError(ERROR_CODE.badRequest, '缺少 sessionId')
  assertSessionId(id)
  const at = readString(data.at)
  await ctx.get<UnreadBridge>('unread-bridge')?.markRead(id, at)
  return { ok: true, id }
}

async function readSession(sessions: SessionStore, params: unknown): Promise<unknown> {
  const data = isRecord(params) ? params : {}
  const id = readString(data.sessionId)
  if (!id) throw new RemoteError(ERROR_CODE.badRequest, '缺少 sessionId')
  assertSessionId(id)
  const events = await sessions.read(id)
  if (events.length === 0) throw new RemoteError(ERROR_CODE.notFound, '会话不存在')
  const limitTurns = clampInt(data.limitTurns, 0, 0, 200)
  // 旧版手机端不传 limitTurns：保持原样返回全部事件，行为不变。
  if (limitTurns <= 0) return { id, events }
  return { id, ...sliceSessionEvents(id, events, limitTurns, typeof data.beforeSeq === 'number' ? data.beforeSeq : undefined) }
}

/**
 * 按「轮」裁剪会话事件，供手机端分页加载。
 *
 * 轮界是「人类输入那条 message 事件」：loop 先写 user 消息再写 turn/start，
 * 所以从它切才不会把一轮拆开（工具结果、过程旁白都跟在后面）。
 * 头部永远带上 session/meta 与 system 消息，标题、cwd、上下文窗口靠它们。
 */
export function sliceSessionEvents(
  id: string,
  events: readonly SessionEvent[],
  limitTurns: number,
  beforeSeq?: number,
): { events: SessionEvent[]; hasMore: boolean; oldestSeq: number; totalTurns: number } {
  const head: SessionEvent[] = []
  const turnStarts: number[] = []
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    if (!event) continue
    if (event.type === 'session/meta') {
      head.push(event)
      continue
    }
    if (event.type === 'message') {
      const message = (event.data as { message?: LlmMessage } | undefined)?.message
      if (message?.role === 'system') {
        head.push(event)
        continue
      }
      if (message && isHumanMessage(message)) turnStarts.push(index)
    }
  }

  const totalTurns = turnStarts.length
  // 没有人类轮次（只有系统注入）时退回「全部事件」，不至于给手机一张空屏。
  if (totalTurns === 0) {
    return { events: [...events], hasMore: false, oldestSeq: events[0]?.seq ?? 0, totalTurns: 0 }
  }

  // beforeSeq 指向「已加载的最早一条事件」，只取它之前的轮；不传表示取最新的。
  // 它之前已经没有完整轮（游标越界或就在第一轮）时返回最新一页，不返回空页。
  let endTurn = totalTurns
  if (beforeSeq !== undefined) {
    const index = turnStarts.findIndex((start) => (events[start]?.seq ?? 0) >= beforeSeq)
    if (index > 0) endTurn = index
  }
  const startTurn = Math.max(0, endTurn - limitTurns)
  const firstIndex = turnStarts[startTurn]
  const endIndex = endTurn < totalTurns ? turnStarts[endTurn] : events.length
  const body = firstIndex === undefined ? [] : events.slice(firstIndex, endIndex)
  const headSeq = new Set(head.map((event) => event.seq))
  const merged = [...head, ...body.filter((event) => !headSeq.has(event.seq))]
  return {
    events: merged,
    hasMore: startTurn > 0,
    oldestSeq: body[0]?.seq ?? events[0]?.seq ?? 0,
    totalTurns,
  }
}

/** loop 写进日志的用户消息：宿主注入的（摘要、预算、回执）不算一轮。 */
function isHumanMessage(message: LlmMessage): boolean {
  if (message.role !== 'user') return false
  if (message.source?.kind !== undefined) return false
  const text = typeof message.content === 'string' ? message.content : ''
  if (!text.trim()) return false
  return !/^\s*\[(?:后台命令已结束|命令已结束)\]/u.test(text)
}

/** 删除会话后广播：任何一端删的，另一端列表都要立刻同步。 */
async function deleteSession(
  sessions: SessionStore,
  hub: RemoteHub,
  params: unknown,
  bridge: AgentBridge,
): Promise<{ ok: boolean; id: string }> {
  const data = isRecord(params) ? params : {}
  const id = readString(data.sessionId) ?? readString(data.id)
  if (!id) throw new RemoteError(ERROR_CODE.badRequest, '缺少 sessionId')
  assertSessionId(id)
  // 运行中的会话不能删：桌面端也有同样的守卫，这里避免手机绕过。
  if (bridge.activeRuns().some((run) => run.sessionId === id)) {
    throw new RemoteError(ERROR_CODE.sessionBusy, '会话正在运行，不能删除')
  }
  await sessions.remove(id)
  hub.publish(TOPIC.sessionDeleted, { id })
  return { ok: true, id }
}

function assertSessionId(id: string): void {
  if (basename(id) !== id || id === '.' || id === '..') {
    throw new RemoteError(ERROR_CODE.badRequest, '会话 id 不合法')
  }
}

/** 桌面宿主提供的工作区能力：改工作区、读目录都由宿主完成，插件只做转发。 */
function requireWorkspaceBridge(ctx: Context): WorkspaceBridge {
  const service = ctx.get<WorkspaceBridge>('workspace-bridge')
  if (!service) {
    throw new RemoteError(ERROR_CODE.internal, '工作区服务未就绪（请重启电脑端 Sigma Plus）')
  }
  return service
}

/** 没有桌面桥时退化为内核工作区快照，至少让列表与文件树可读。 */
function currentWorkspace(ctx: Context, workspace: WorkspaceService): WorkspaceInfo {
  const service = ctx.get<WorkspaceBridge>('workspace-bridge')
  if (service) return service.state()
  return { root: workspace.root(), extras: workspace.extras() }
}

/** 文件路径参数：空串表示目标文件夹根目录。 */
function directoryParam(params: unknown): string {
  const data = isRecord(params) ? params : {}
  return typeof data.path === 'string' ? data.path : ''
}

function requireDirectoryParam(params: unknown): string {
  const path = directoryParam(params).trim()
  if (!path) throw new RemoteError(ERROR_CODE.badRequest, '缺少目录路径')
  return path
}

/** 提醒队列按设备确认水位：没有设备身份就无法判断「哪些还没看过」。 */
function requireDeviceId(context: DispatchContext): string {
  if (!context.deviceId) {
    throw new RemoteError(ERROR_CODE.unauthorized, '该操作需要设备身份')
  }
  return context.deviceId
}

function readLimit(params: unknown): number {
  const data = isRecord(params) ? params : {}
  return clampInt(data.limit, 50, 1, 200)
}

async function ackNotifications(
  store: NotificationStore,
  deviceId: string,
  params: unknown,
): Promise<{ ok: boolean; seq: number }> {
  const data = isRecord(params) ? params : {}
  const seq = typeof data.seq === 'number' ? data.seq : Number(data.seq)
  if (!Number.isFinite(seq)) throw new RemoteError(ERROR_CODE.badRequest, '缺少有效的 seq')
  const next = await store.ack(deviceId, seq)
  return { ok: true, seq: next }
}

/**
 * 设置页只读快照：技能、MCP、内核工具都以电脑端当前状态为准。
 * 两项都通过插件 RPC 读取，未安装对应插件时只是空列表，不影响其它区块。
 */
async function settingsSnapshot(
  ctx: Context,
  workspace: WorkspaceService,
  rpc: PluginRpcRegistry,
): Promise<SettingsSnapshot> {
  const tools = (ctx.get<ToolRegistry>('tools')?.list() ?? []).map((tool) => ({
    name: tool.name,
    description: tool.description ?? '',
  }))

  let skills: SettingsSnapshot['skills'] = []
  try {
    const entries = await rpc.invoke('skill-filesystem', 'list', { cwd: workspace.root() }, ctx)
    if (Array.isArray(entries)) {
      skills = entries.flatMap((raw) => {
        if (!isRecord(raw)) return []
        const name = readString(raw.name)
        if (!name) return []
        return [{
          name,
          description: typeof raw.description === 'string' ? raw.description : '',
          enabled: raw.enabled !== false,
          ...(typeof raw.source === 'string' ? { source: raw.source } : {}),
        }]
      })
    }
  } catch {
    skills = []
  }

  let mcp: SettingsSnapshot['mcp'] = []
  try {
    const state = await rpc.invoke('mcp-client', 'state', {}, ctx)
    if (isRecord(state) && Array.isArray(state.servers)) {
      mcp = state.servers.flatMap((raw) => {
        if (!isRecord(raw)) return []
        const id = readString(raw.id)
        if (!id) return []
        const toolNames = Array.isArray(raw.tools)
          ? raw.tools.filter((item): item is string => typeof item === 'string')
          : []
        return [{
          id,
          transport: typeof raw.transport === 'string' ? raw.transport : 'stdio',
          tools: toolNames,
          ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
        }]
      })
    }
  } catch {
    mcp = []
  }

  return { tools, skills, mcp }
}

/** 把 provider-usage 插件的余额 / 配额结果透传给手机端。 */
async function usageSnapshot(rpc: PluginRpcRegistry, ctx: Context): Promise<unknown> {
  try {
    // provider-usage 的操作名是 query；refresh 交给它自己的缓存策略决定。
    const result = await rpc.invoke('provider-usage', 'query', {}, ctx)
    return result ?? { items: [], fetchedAt: new Date().toISOString() }
  } catch {
    // provider-usage 插件未安装或未启用时返回空清单，手机端显示「暂无数据」。
    return { items: [], fetchedAt: new Date().toISOString() }
  }
}

function sessionMeta(events: readonly SessionEvent[]): Record<string, unknown> | undefined {
  for (const event of events) {
    if (event.type !== 'session/meta' || !isRecord(event.data)) continue
    return event.data
  }
  return undefined
}

function sessionTitle(events: readonly SessionEvent[]): string {
  const meta = sessionMeta(events)
  const explicit = meta && typeof meta.title === 'string' ? meta.title.trim() : ''
  if (explicit) return explicit
  for (const event of events) {
    if (event.type !== 'message' || !isRecord(event.data)) continue
    const message = event.data.message
    if (!isRecord(message) || message.role !== 'user') continue
    // 与桌面 sessionTitleFromEvents 同一口径：带 source 的注入消息（压缩摘要、回合预算、
    // 后台回执）不是人类输入，不能当标题；否则被压缩过的会话标题都会变成 [对话摘要]。
    const source = message.source
    if (isRecord(source) && typeof source.kind === 'string' && source.kind !== 'user') continue
    const text = messageText(message)
    if (text && !/^\s*\[(?:后台命令已结束|命令已结束)\]/u.test(text)) return truncate(text, 80)
  }
  return '新会话'
}

function messageText(message: Record<string, unknown>): string | undefined {
  if (typeof message.content === 'string') return message.content.trim() || undefined
  if (!Array.isArray(message.content)) return undefined
  const parts: string[] = []
  for (const block of message.content) {
    if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue
    parts.push(block.text)
  }
  const text = parts.join('\n').trim()
  return text || undefined
}

/** 与桌面会话列表同一套口径：一条用户输入算一轮，不含模型的过程旁白。 */
function countTurns(events: readonly SessionEvent[]): number {
  return countConversationTurns(replayMessages(events))
}

/**
 * 最近一轮的结果：完成 / 中断（取消、超步数、未收尾）/ 失败。
 * 与桌面会话列表同一套判定，手机据此显示状态图标。
 */
function sessionTurnStatus(events: readonly SessionEvent[]): SessionTurnStatus {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (!event) continue
    if (event.type === 'turn/end') {
      const reason = isRecord(event.data) ? event.data.reason : undefined
      if (reason === 'error') return 'failed'
      if (reason === 'aborted' || reason === 'max-iterations') return 'interrupted'
      return 'completed'
    }
    // 有开始没有收尾：会话在运行中被关掉或崩溃。
    if (event.type === 'turn/start') return 'interrupted'
  }
  return 'interrupted'
}

function truncate(text: string, max: number): string {
  const singleLine = text.replace(/\s+/g, ' ').trim()
  return singleLine.length > max ? `${singleLine.slice(0, max)}…` : singleLine
}

/**
 * 会话列表时间统一由电脑端计算：手机可能在不同时区或没校准，
 * 「今天/今年」的边界只有电脑端最清楚，这里算好后手机原样展示。
 */
function formatSessionTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
  if (sameDay) return time
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${time}`
  }
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

function pathKey(path: string): string {
  const resolved = resolve(path)
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLowerCase()
    : resolved
}

import { createRelayServer } from './index.ts'

async function main(): Promise<void> {
  const hostKey = process.env.RELAY_HOST_KEY
  if (!hostKey) {
    console.error('缺少 RELAY_HOST_KEY 环境变量')
    process.exit(1)
  }
  const port = Number(process.env.RELAY_PORT ?? 8787)
  const host = process.env.RELAY_HOST ?? '0.0.0.0'
  // 单帧上限（MB）：设备拉取大会话历史时是一整帧回包，太小会直接把通道判死。
  const maxFrameMb = Number(process.env.RELAY_MAX_FRAME_MB ?? 32)
  const maxFrameBytes = Number.isFinite(maxFrameMb) && maxFrameMb > 0
    ? Math.trunc(maxFrameMb * 1024 * 1024)
    : undefined
  const server = await createRelayServer({
    host,
    port,
    hostKey,
    ...(maxFrameBytes ? { maxFrameBytes } : {}),
  })
  console.log(`Sigma Plus Relay: ${server.url}`)
  const stop = (): void => {
    void server.close().then(() => process.exit(0))
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})

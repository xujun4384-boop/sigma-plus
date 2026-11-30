import type { UiPluginDefinition } from '@sigma-plus/ui'
import qrcode from './vendor/qrcode.mjs'

const STYLE = `
.remote-settings { display: flex; flex-direction: column; gap: 12px; font-size: 13px; color: var(--text); }
.remote-status { margin: 0; font-size: 14px; font-weight: 600; }
.remote-status[data-running="true"] { color: var(--brand-text); }
.remote-line { margin: 0; color: var(--text-muted); font-size: 12px; word-break: break-all; }
.remote-address { margin: 0; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px;
  background: var(--surface-muted); font: 12px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace;
  word-break: break-all; }
.remote-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.remote-actions button, .remote-device button { height: 30px; padding: 0 14px; border: 1px solid var(--border);
  border-radius: 8px; background: var(--surface-muted); color: var(--text); font: inherit; cursor: pointer; }
.remote-actions button[data-primary="true"] { border-color: var(--brand); color: var(--brand-text); }
.remote-actions button:disabled, .remote-device button:disabled { opacity: 0.5; cursor: default; }
.remote-info { margin: 0; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px;
  background: var(--surface-muted); font: 12px/1.6 ui-monospace, monospace; white-space: pre-wrap;
  word-break: break-all; max-height: 220px; overflow: auto; }
.remote-hint { margin: 0; color: var(--text-muted); font-size: 12px; line-height: 1.6; }
.remote-section-title { margin: 6px 0 0; font-size: 13px; font-weight: 600; }
.remote-qr { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 12px;
  border: 1px solid var(--border); border-radius: 12px; background: #fff; align-self: flex-start; }
.remote-qr svg { width: 220px; height: 220px; display: block; }
.remote-code { font: 18px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace; letter-spacing: 2px;
  color: #111; }
.remote-expire { margin: 0; color: var(--text-muted); font-size: 12px; }
.remote-devices { display: flex; flex-direction: column; gap: 8px; }
.remote-device { display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-muted); }
.remote-device-name { font-size: 13px; font-weight: 600; }
.remote-device-meta { color: var(--text-muted); font-size: 12px; margin-top: 2px; }
`

interface ActiveRun {
  runId: string
  sessionId?: string
  origin: string
  startedAt: string
}

interface RemoteRelayStatus {
  enabled: boolean
  url: string
  hostId: string
  connected: boolean
  lastError?: string
}

interface RemoteStatus {
  running: boolean
  host: string
  port: number
  protocolVersion: number
  tokenConfigured: boolean
  clients: number
  activeRuns: ActiveRun[]
  relay?: RemoteRelayStatus
  lastError?: string
}

interface PairingInfo {
  host: string
  port: number
  url: string
  token: string
  protocolVersion: number
  relay?: RemoteRelayStatus
}

interface PairingCode {
  code: string
  expiresAt: string
  payload: string
  relayUrl?: string
  hostId: string
  protocolVersion: number
}

interface DeviceInfo {
  id: string
  name: string
  platform?: string
  createdAt: string
  lastSeenAt?: string
  revoked: boolean
}

interface DeviceList {
  items: DeviceInfo[]
}

const plugin: UiPluginDefinition = {
  id: 'ui-remote-access',
  name: '远程访问',
  settingsPages: [{
    id: 'remote-access',
    title: '远程访问',
    order: 40,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      const bridge = context.bridge
      let disposed = false
      let timer: ReturnType<typeof setInterval> | undefined
      let countdownTimer: ReturnType<typeof setInterval> | undefined
      let currentPairing: PairingCode | undefined

      const root = document.createElement('div')
      root.className = 'remote-settings'

      const status = document.createElement('p')
      status.className = 'remote-status'
      status.dataset.running = 'false'
      status.textContent = '正在读取状态…'

      const address = document.createElement('p')
      address.className = 'remote-address'
      address.textContent = '尚未启动'

      const detail = document.createElement('p')
      detail.className = 'remote-line'

      const relayLine = document.createElement('p')
      relayLine.className = 'remote-line'
      relayLine.textContent = '中转：未配置'

      const actions = document.createElement('div')
      actions.className = 'remote-actions'
      const start = document.createElement('button')
      start.type = 'button'
      start.textContent = '启动'
      start.dataset.primary = 'true'
      const stop = document.createElement('button')
      stop.type = 'button'
      stop.textContent = '停止'
      const copy = document.createElement('button')
      copy.type = 'button'
      copy.textContent = '复制连接信息'
      actions.append(start, stop, copy)

      const info = document.createElement('pre')
      info.className = 'remote-info'
      info.hidden = true

      const hint = document.createElement('p')
      hint.className = 'remote-hint'
      hint.textContent = '连接信息包含访问令牌，请只发给自己。手机或 Pad 优先使用下面的配对二维码。'

      const pairingTitle = document.createElement('h3')
      pairingTitle.className = 'remote-section-title'
      pairingTitle.textContent = '设备配对'

      const pairingActions = document.createElement('div')
      pairingActions.className = 'remote-actions'
      const pairButton = document.createElement('button')
      pairButton.type = 'button'
      pairButton.textContent = '生成配对码'
      pairButton.dataset.primary = 'true'
      const copyPairLink = document.createElement('button')
      copyPairLink.type = 'button'
      copyPairLink.textContent = '复制配对链接'
      copyPairLink.disabled = true
      pairingActions.append(pairButton, copyPairLink)

      const pairingHint = document.createElement('p')
      pairingHint.className = 'remote-hint'
      pairingHint.textContent = '配对码 5 分钟内有效，只能使用一次；手机或 Pad 扫码后会自动完成配对。'

      const qrBox = document.createElement('div')
      qrBox.className = 'remote-qr'
      qrBox.hidden = true

      const codeLine = document.createElement('div')
      codeLine.className = 'remote-code'
      codeLine.hidden = true

      const expireLine = document.createElement('p')
      expireLine.className = 'remote-expire'
      expireLine.hidden = true

      const deviceTitle = document.createElement('h3')
      deviceTitle.className = 'remote-section-title'
      deviceTitle.textContent = '已配对设备'

      const deviceList = document.createElement('div')
      deviceList.className = 'remote-devices'

      const deviceEmpty = document.createElement('p')
      deviceEmpty.className = 'remote-hint'
      deviceEmpty.textContent = '暂无已配对设备'

      root.append(
        status,
        address,
        detail,
        relayLine,
        actions,
        info,
        hint,
        pairingTitle,
        pairingActions,
        pairingHint,
        qrBox,
        codeLine,
        expireLine,
        deviceTitle,
        deviceList,
        deviceEmpty,
      )
      mount.append(root)

      const cleanup = (): void => {
        disposed = true
        if (timer !== undefined) clearInterval(timer)
        if (countdownTimer !== undefined) clearInterval(countdownTimer)
        removeStyle()
        mount.replaceChildren()
      }

      if (!bridge) {
        status.textContent = '浏览器预览模式：未连接内核'
        start.disabled = true
        stop.disabled = true
        copy.disabled = true
        pairButton.disabled = true
        return cleanup
      }

      const call = <T>(operation: string, payload?: unknown): Promise<T> => (
        bridge.invokePlugin('remote-access', operation, payload) as Promise<T>
      )

      const setStatus = (text: string): void => {
        status.textContent = text
      }

      const renderQr = (pairing: PairingCode): void => {
        try {
          const qr = qrcode(0, 'M')
          qr.addData(pairing.payload)
          qr.make()
          qrBox.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true })
          qrBox.hidden = false
          codeLine.textContent = pairing.code
          codeLine.hidden = false
          expireLine.hidden = false
          pairingHint.textContent = pairing.relayUrl
            ? '手机或 Pad 扫码后会自动配对；配对码 5 分钟内有效，只能使用一次。'
            : '当前未配置中转，手机或 Pad 需要与电脑在同一局域网；建议先在插件配置里填写中转地址。'
        } catch (error) {
          if (disposed) return
          setStatus(`生成二维码失败：${messageOf(error)}`)
        }
      }

      const updateExpiry = (): void => {
        if (!currentPairing) return
        const left = new Date(currentPairing.expiresAt).getTime() - Date.now()
        if (left <= 0) {
          currentPairing = undefined
          qrBox.hidden = true
          codeLine.hidden = true
          copyPairLink.disabled = true
          expireLine.textContent = '配对码已过期，请重新生成'
          return
        }
        const minutes = Math.max(1, Math.ceil(left / 60_000))
        expireLine.textContent = `剩余约 ${minutes} 分钟 · 配对码只能使用一次`
      }

      const renderQrExpiry = (): void => {
        void updateExpiry()
      }

      const renderDevices = async (): Promise<void> => {
        try {
          const data = await call<DeviceList>('pairing.devices')
          if (disposed) return
          deviceList.replaceChildren()
          if (data.items.length === 0) {
            deviceEmpty.hidden = false
            return
          }
          deviceEmpty.hidden = true
          for (const device of data.items) {
            const row = document.createElement('div')
            row.className = 'remote-device'

            const meta = document.createElement('div')
            const name = document.createElement('div')
            name.className = 'remote-device-name'
            name.textContent = device.name
            const detailLine = document.createElement('div')
            detailLine.className = 'remote-device-meta'
            detailLine.textContent = [
              device.platform ?? 'unknown',
              device.lastSeenAt ? `最后在线 ${formatTime(device.lastSeenAt)}` : '尚未连接',
              ...(device.revoked ? ['已吊销'] : []),
            ].join(' · ')
            meta.append(name, detailLine)
            row.append(meta)

            if (!device.revoked) {
              const revoke = document.createElement('button')
              revoke.type = 'button'
              revoke.textContent = '吊销'
              revoke.addEventListener('click', () => {
                revoke.disabled = true
                void runAction(() => call('pairing.revoke', { id: device.id }), '吊销设备')
              })
              row.append(revoke)
            }
            deviceList.append(row)
          }
        } catch (error) {
          if (disposed) return
          deviceEmpty.textContent = `读取设备失败：${messageOf(error)}`
          deviceEmpty.hidden = false
        }
      }

      const render = async (): Promise<void> => {
        try {
          const data = await call<RemoteStatus>('status')
          if (disposed) return
          const displayHost = data.host === '0.0.0.0' ? '127.0.0.1' : data.host
          status.dataset.running = data.running ? 'true' : 'false'
          setStatus(data.running ? `运行中 · ${data.clients} 个客户端已连接` : '未启动')
          address.textContent = `ws://${displayHost}:${data.port}/ws`
          detail.textContent = [
            `协议 v${data.protocolVersion}`,
            `活动运行 ${data.activeRuns.length}`,
            ...(data.lastError ? [`错误：${data.lastError}`] : []),
          ].join(' · ')
          const relay = data.relay
          relayLine.textContent = relay?.enabled
            ? [
              `中转：${relay.connected ? '已连接' : '未连接'}`,
              relay.url,
              `hostId ${relay.hostId}`,
              ...(relay.lastError ? [`错误：${relay.lastError}`] : []),
            ].join(' · ')
            : '中转：未配置'
          start.disabled = data.running
          stop.disabled = !data.running
        } catch (error) {
          if (disposed) return
          setStatus(`读取状态失败：${messageOf(error)}`)
          start.disabled = false
          stop.disabled = true
        }
      }

      const runAction = async (action: () => Promise<unknown>, label: string): Promise<void> => {
        try {
          await action()
          await render()
          await renderDevices()
        } catch (error) {
          if (disposed) return
          setStatus(`${label}失败：${messageOf(error)}`)
        }
      }

      start.addEventListener('click', () => {
        void runAction(() => call('server.start'), '启动')
      })
      stop.addEventListener('click', () => {
        void runAction(() => call('server.stop'), '停止')
      })
      copy.addEventListener('click', () => {
        void (async () => {
          try {
            const pairing = await call<PairingInfo>('pairing.info')
            const relay = pairing.relay
            const text = JSON.stringify({
              token: pairing.token,
              protocolVersion: pairing.protocolVersion,
              direct: pairing.url,
              ...(relay?.enabled
                ? {
                  relay: {
                    url: relay.url,
                    hostId: relay.hostId,
                    connected: relay.connected,
                    deviceUrl: `${relay.url}/device?hostId=${encodeURIComponent(relay.hostId)}`,
                  },
                }
                : {}),
            }, null, 2)
            info.hidden = false
            info.textContent = text
            if (bridge.writeClipboard) {
              await bridge.writeClipboard(text)
              setStatus('连接信息已复制到剪贴板')
            } else {
              setStatus('当前环境不支持自动复制，请手动复制下面的连接信息')
            }
          } catch (error) {
            if (disposed) return
            setStatus(`读取连接信息失败：${messageOf(error)}`)
          }
        })()
      })
      pairButton.addEventListener('click', () => {
        void (async () => {
          pairButton.disabled = true
          try {
            const pairing = await call<PairingCode>('pairing.create')
            if (disposed) return
            currentPairing = pairing
            renderQr(pairing)
            updateExpiry()
            copyPairLink.disabled = false
            setStatus('配对码已生成，可以扫码或复制配对链接')
          } catch (error) {
            if (disposed) return
            setStatus(`生成配对码失败：${messageOf(error)}`)
          } finally {
            pairButton.disabled = false
          }
        })()
      })
      copyPairLink.addEventListener('click', () => {
        void (async () => {
          const pairing = currentPairing
          if (!pairing) return
          if (bridge.writeClipboard) {
            await bridge.writeClipboard(pairing.payload)
            setStatus('配对链接已复制，请粘贴到手机或 Pad')
          } else {
            info.hidden = false
            info.textContent = pairing.payload
            setStatus('当前环境不支持自动复制，请手动复制下面的配对链接')
          }
        })()
      })

      void render()
      void renderDevices()
      countdownTimer = setInterval(renderQrExpiry, 1000)
      timer = setInterval(() => {
        void render()
        void renderDevices()
      }, 2000)

      return cleanup
    },
  }],
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

export default plugin

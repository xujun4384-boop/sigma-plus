import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** 登录页的四种状态；页面靠 meta refresh 自动刷新，插件在状态变化时重写文件。 */
export type LoginPageState = 'waiting' | 'scanned' | 'success' | 'expired' | 'error'

const STATE_TEXT: Record<LoginPageState, string> = {
  waiting: '等待扫码：请用手机微信扫描上方二维码',
  scanned: '已扫码：请在手机上确认登录',
  success: '登录成功：可以关闭本页，返回 Sigma Plus',
  expired: '二维码已过期：请回到 Sigma Plus 重新发起登录',
  error: '登录失败：请查看 Sigma Plus 日志后重试',
}

export interface LoginPageOptions {
  file: string
  state: LoginPageState
  /** 二维码图片 data URL；过期或成功后可以不再展示。 */
  qrcodeImage?: string
  /** 额外提示，例如失败原因。 */
  message?: string
}

/** 生成自包含的登录页：不引用任何外部资源，每 3 秒自动刷新。 */
export async function writeLoginPage(options: LoginPageOptions): Promise<void> {
  const stateClass = options.state
  const image = options.qrcodeImage
    ? `<img src="${options.qrcodeImage}" alt="微信登录二维码" width="320" height="320">`
    : '<div class="placeholder">二维码已失效</div>'
  const message = options.message
    ? `<p class="message">${escapeHtml(options.message)}</p>`
    : ''
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="3">
<title>Sigma Plus 微信通道登录</title>
<style>
  :root { color-scheme: light dark; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
    background: #f5f6f8; color: #1f2329;
  }
  main {
    width: 420px; padding: 32px; border-radius: 16px; background: #fff;
    box-shadow: 0 12px 40px rgba(0,0,0,.08); text-align: center;
  }
  h1 { font-size: 20px; margin: 0 0 8px; }
  .hint { color: #646a73; font-size: 13px; margin: 0 0 20px; }
  .qr { display: flex; justify-content: center; margin-bottom: 16px; }
  .qr img { border-radius: 8px; background: #fff; }
  .placeholder {
    width: 320px; height: 320px; border-radius: 8px; border: 1px dashed #c9cdd4;
    display: flex; align-items: center; justify-content: center; color: #8f959e; font-size: 14px;
  }
  .state { font-size: 15px; font-weight: 600; margin: 0 0 8px; }
  .waiting { color: #3370ff; }
  .scanned { color: #ff8800; }
  .success { color: #2ea121; }
  .expired, .error { color: #f54a45; }
  .tip { color: #8f959e; font-size: 12px; margin: 0; }
  .message { color: #f54a45; font-size: 12px; margin: 8px 0 0; word-break: break-all; }
  @media (prefers-color-scheme: dark) {
    body { background: #17181a; color: #e6e6e6; }
    main { background: #232426; box-shadow: none; }
    .hint, .tip { color: #9a9ea6; }
  }
</style>
</head>
<body>
  <main>
    <h1>微信通道登录</h1>
    <p class="hint">用手机微信扫描下方二维码；扫码后按手机提示确认即可完成绑定。</p>
    <div class="qr">${image}</div>
    <p class="state ${stateClass}">${STATE_TEXT[options.state]}</p>
    ${message}
    <p class="tip">本页面每 3 秒自动刷新。登录成功后可以关闭，返回 Sigma Plus。</p>
  </main>
</body>
</html>`
  await mkdir(dirname(options.file), { recursive: true })
  await writeFile(options.file, html, 'utf8')
}

/** 用系统默认程序打开本地文件；打不开时由调用方打印路径兜底。 */
export function openLocalFile(file: string): void {
  try {
    if (process.platform === 'win32') {
      execFile('cmd', ['/c', 'start', '', file], () => undefined)
    } else if (process.platform === 'darwin') {
      execFile('open', [file], () => undefined)
    } else {
      execFile('xdg-open', [file], () => undefined)
    }
  } catch {
    // 打开失败不阻断登录流程，日志里会给出文件路径。
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

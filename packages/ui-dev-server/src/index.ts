import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  bundleEntry,
  loadUiPlugins,
  renderShellHtml,
} from '@sigma-plus/ui-bundler'

export interface UiDevServerOptions {
  root: string
  profilePath: string
  port?: number
  host?: string
}

export interface UiDevServerHandle {
  url: string
  port: number
  close(): Promise<void>
}

const DEFAULT_PORT = 5199

/** 纯 Web 开发宿主：与 Electron 共用同一套插件加载与 HTML 壳。 */
export async function createUiDevServer(options: UiDevServerOptions): Promise<UiDevServerHandle> {
  const root = resolve(options.root)
  const plugins = await loadUiPlugins(root, resolve(options.profilePath))
  const runtimeEntry = join(root, 'packages', 'ui', 'src', 'browser.ts')
  /** 与 Electron 宿主相同的界面静态资源目录。 */
  const assetsDir = join(root, 'apps', 'desktop', 'assets')
  const bundleCache = new Map<string, string>()

  const getBundle = async (entry: string): Promise<string> => {
    const cached = bundleCache.get(entry)
    if (cached !== undefined) return cached
    const code = await bundleEntry(entry)
    bundleCache.set(entry, code)
    return code
  }

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://localhost')
      const pathname = decodeURIComponent(url.pathname)

      if (pathname === '/' || pathname === '/index.html') {
        send(response, 200, 'text/html; charset=utf-8', renderShellHtml(plugins))
        return
      }

      if (pathname === '/runtime.js') {
        send(response, 200, 'text/javascript; charset=utf-8', await getBundle(runtimeEntry))
        return
      }

      if (pathname.startsWith('/assets/')) {
        const file = resolve(assetsDir, pathname.slice('/assets/'.length))
        const rel = relative(assetsDir, file)
        if (rel.startsWith('..') || isAbsolute(rel)) {
          send(response, 404, 'text/plain; charset=utf-8', 'Not Found')
          return
        }
        const mime = ASSET_MIME[extname(file).toLowerCase()]
        if (!mime) {
          send(response, 404, 'text/plain; charset=utf-8', 'Not Found')
          return
        }
        send(response, 200, mime, await readFile(file))
        return
      }

      if (pathname.startsWith('/plugins/') && pathname.endsWith('.js')) {
        const id = pathname.slice('/plugins/'.length, -'.js'.length)
        const plugin = plugins.find((item) => item.id === id)
        if (!plugin) {
          send(response, 404, 'text/plain; charset=utf-8', `未找到 UI 插件: ${id}`)
          return
        }
        send(response, 200, 'text/javascript; charset=utf-8', await getBundle(plugin.entry))
        return
      }

      if (pathname === '/favicon.ico') {
        response.writeHead(204)
        response.end()
        return
      }

      send(response, 404, 'text/plain; charset=utf-8', 'Not Found')
    } catch (error) {
      send(response, 500, 'text/plain; charset=utf-8', error instanceof Error ? error.message : String(error))
    }
  })

  const port = options.port ?? DEFAULT_PORT
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(port, options.host ?? '127.0.0.1', () => resolveListen())
  })

  const address = server.address()
  const actualPort = typeof address === 'object' && address !== null ? address.port : port

  return {
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    close: () => new Promise<void>((resolveClose) => {
      server.close(() => resolveClose())
    }),
  }
}

/** 静态资源按扩展名分发；只暴露图片，避免把目录里的其它文件带出去。 */
const ASSET_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
}

function send(
  response: import('node:http').ServerResponse,
  status: number,
  type: string,
  body: string | Buffer,
): void {
  response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
  response.end(body)
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const root = process.cwd()
  let profilePath = join(root, 'profiles', 'ui.json')
  let port = DEFAULT_PORT

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--profile') {
      const value = args[index + 1]
      if (value) {
        profilePath = resolve(root, value)
        index += 1
      }
    } else if (arg === '--port') {
      const value = Number(args[index + 1])
      if (Number.isInteger(value) && value > 0) {
        port = value
        index += 1
      }
    }
  }

  const server = await createUiDevServer({ root, profilePath, port })
  console.log(`Sigma Plus UI: ${server.url}`)
  process.once('SIGINT', () => {
    void server.close().then(() => process.exit(0))
  })
}

const invokedDirectly = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href === import.meta.url
  : false

if (invokedDirectly) {
  void main().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}

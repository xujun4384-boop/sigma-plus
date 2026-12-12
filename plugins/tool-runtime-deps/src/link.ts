import { access, lstat, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

/**
 * 把共享目录里已安装的包链接进目标工作区。
 *
 * 只做文件系统操作，不碰网络，便于单测：
 * - 包本身用 junction / 目录符号链接，Node 会按真实路径解析，传递依赖不用逐个链接；
 * - 顺带按 package.json 的 bin 生成 .bin 入口，`npx <tool>` 也能直接找到。
 */
export interface LinkOutcome {
  /** 本次新建立的链接（包名）。 */
  linked: string[]
  /** 工作区已有同名包，保持原样。 */
  skipped: string[]
  /** 共享目录里没有安装的包。 */
  missing: string[]
  /** 新生成的 .bin 入口名。 */
  bins: string[]
}

export async function linkPackages(
  sharedNodeModules: string,
  workspace: string,
  packages: readonly string[],
): Promise<LinkOutcome> {
  const outcome: LinkOutcome = { linked: [], skipped: [], missing: [], bins: [] }
  const workspaceModules = join(workspace, 'node_modules')
  for (const name of packages) {
    const source = join(sharedNodeModules, name)
    if (!(await exists(source))) {
      outcome.missing.push(name)
      continue
    }
    const target = join(workspaceModules, name)
    const parent = dirname(target)
    await mkdir(parent, { recursive: true })
    if (await exists(target)) {
      const same = await realpath(target).then(
        (real) => samePath(real, source),
        () => false,
      )
      if (!same) {
        outcome.skipped.push(name)
        continue
      }
      // 已经是同一个共享目录：补一次 .bin 入口（可能被清理过），其余不动。
      outcome.bins.push(...await linkBins(source, workspaceModules, name))
      continue
    }
    await symlink(source, target, process.platform === 'win32' ? 'junction' : 'dir')
    outcome.linked.push(name)
    outcome.bins.push(...await linkBins(source, workspaceModules, name))
  }
  return outcome
}

/** 按包的 bin 声明在 <workspace>/node_modules/.bin 下生成入口。 */
async function linkBins(packageDir: string, workspaceModules: string, name: string): Promise<string[]> {
  const manifest = await readManifest(packageDir)
  const bin = manifest?.bin
  if (bin === undefined) return []
  let entries: Array<[string, string]>
  if (typeof bin === 'string') {
    entries = [[lastSegment(name), bin]]
  } else if (typeof bin === 'object' && bin !== null) {
    entries = Object.entries(bin).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  } else {
    return []
  }
  if (entries.length === 0) return []

  const binDir = join(workspaceModules, '.bin')
  await mkdir(binDir, { recursive: true })
  const created: string[] = []
  for (const [command, relative] of entries) {
    const script = resolve(packageDir, relative)
    if (!(await exists(script))) continue
    const created_ = await writeShim(binDir, command, script)
    if (created_) created.push(command)
  }
  return created
}

async function writeShim(binDir: string, command: string, script: string): Promise<boolean> {
  if (process.platform === 'win32') {
    const file = join(binDir, `${command}.cmd`)
    if (await exists(file)) return false
    await writeFile(file, `@ECHO OFF\r\nnode "${script}" %*\r\n`, 'utf8')
    return true
  }
  const file = join(binDir, command)
  if (await exists(file)) return false
  await writeFile(file, `#!/bin/sh\nexec node "${script}" "$@"\n`, { encoding: 'utf8', mode: 0o755 })
  return true
}

async function readManifest(packageDir: string): Promise<{ bin?: unknown } | undefined> {
  try {
    return JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8')) as { bin?: unknown }
  } catch {
    return undefined
  }
}

function lastSegment(name: string): string {
  const parts = name.split('/').filter(Boolean)
  return parts[parts.length - 1] ?? name
}

function samePath(left: string, right: string): boolean {
  const normalize = (value: string): string => {
    const resolved = resolve(value)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  return normalize(left) === normalize(right)
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    // junction 在 Windows 上 access 正常；这里只表示路径不存在。
    try {
      await lstat(path)
      return true
    } catch {
      return false
    }
  }
}

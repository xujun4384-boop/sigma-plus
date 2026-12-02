import { readdir, readFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import {
  applyDefaults,
  deepMerge,
  manifestEntry,
  readManifest,
  type JsonSchema,
  type PluginManifest,
} from '@sigma-plus/core'
import { build } from 'esbuild'

export interface UiRuntimePlugin {
  id: string
  name?: string
  version?: string
  kind?: string
  description?: string
  entry: string
  permissions: string[]
  /** 由 profile 默认值与 schema 默认值合并出的有效配置（不含用户覆盖）。 */
  config: Record<string, unknown>
  configSchema?: JsonSchema
  locked?: boolean
}

interface UiProfile {
  plugins?: Array<{ id: string; path: string; config?: Record<string, unknown> }>
}

/**
 * 有效插件配置：profile 默认值 → 用户覆盖，最后补 schema 默认值。
 * 桌面、Web 预览与保存校验共用这一个规则，避免各端自行拼接。
 */
export function resolvePluginConfig(
  configSchema: JsonSchema | undefined,
  baseConfig: Record<string, unknown> | undefined,
  overrideConfig?: Record<string, unknown>,
): Record<string, unknown> {
  const merged = deepMerge(
    deepMerge({}, baseConfig ?? {}),
    overrideConfig ?? {},
  ) as Record<string, unknown>
  return (configSchema ? applyDefaults(configSchema, merged) : merged) as Record<string, unknown>
}

function asConfig(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/**
 * 读取 UI profile，并按 manifest 解析每个插件的浏览器入口。
 * extraDirs 用于扫描市场安装目录：显式 profile 条目优先，同 id 不重复加载。
 */
export async function loadUiPlugins(
  root: string,
  profilePath: string,
  extraDirs: readonly string[] = [],
): Promise<UiRuntimePlugin[]> {
  const profile = JSON.parse(await readFile(profilePath, 'utf8')) as UiProfile
  const plugins: UiRuntimePlugin[] = []

  for (const entry of profile.plugins ?? []) {
    const dir = isAbsolute(entry.path) ? entry.path : resolve(root, entry.path)
    const manifest = await readManifest(dir)
    if (manifest.kind !== 'ui' || manifest.runtime !== 'browser') {
      throw new Error(`UI profile 中只能放 kind=ui、runtime=browser 的插件: ${entry.id}`)
    }
    if (manifest.id !== entry.id) {
      throw new Error(`UI 插件 id 不一致: profile=${entry.id} manifest=${manifest.id}`)
    }
    plugins.push({
      id: manifest.id,
      ...(manifest.name ? { name: manifest.name } : {}),
      ...(manifest.version ? { version: manifest.version } : {}),
      ...(manifest.kind ? { kind: manifest.kind } : {}),
      ...(manifest.description ? { description: manifest.description } : {}),
      entry: resolve(dir, manifestEntry(manifest)),
      permissions: [...(manifest.permissions ?? [])],
      config: resolvePluginConfig(manifest.configSchema, asConfig(entry.config)),
      ...(manifest.configSchema ? { configSchema: manifest.configSchema } : {}),
      ...(manifest.locked ? { locked: true } : {}),
    })
  }

  // 市场安装的 UI 插件：只认 kind=ui、runtime=browser 的合法清单。
  const seen = new Set(plugins.map((plugin) => plugin.id))
  for (const extra of extraDirs) {
    const dir = isAbsolute(extra) ? extra : resolve(root, extra)
    let names: string[]
    try {
      const items = await readdir(dir, { withFileTypes: true })
      names = items.filter((item) => item.isDirectory() && !item.name.startsWith('.')).map((item) => item.name)
    } catch {
      // 安装目录在首次安装前不存在是常态。
      continue
    }
    for (const name of names.sort()) {
      const pluginDir = join(dir, name)
      let manifest: PluginManifest
      try {
        manifest = await readManifest(pluginDir)
      } catch {
        continue
      }
      if (manifest.kind !== 'ui' || manifest.runtime !== 'browser' || seen.has(manifest.id)) continue
      seen.add(manifest.id)
      plugins.push({
        id: manifest.id,
        ...(manifest.name ? { name: manifest.name } : {}),
        ...(manifest.version ? { version: manifest.version } : {}),
        ...(manifest.description ? { description: manifest.description } : {}),
        entry: resolve(pluginDir, manifestEntry(manifest)),
        permissions: [...(manifest.permissions ?? [])],
        config: resolvePluginConfig(manifest.configSchema, undefined),
        ...(manifest.configSchema ? { configSchema: manifest.configSchema } : {}),
        ...(manifest.locked ? { locked: true } : {}),
      })
    }
  }

  return plugins
}

/** 把一个浏览器入口打包成单文件 ESM。 */
export async function bundleEntry(entry: string): Promise<string> {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    logLevel: 'silent',
    loader: {
      '.css': 'text',
      '.woff': 'dataurl',
      '.woff2': 'dataurl',
      '.ttf': 'dataurl',
      '.svg': 'dataurl',
      '.png': 'dataurl',
      '.jpg': 'dataurl',
      '.gif': 'dataurl',
    },
  })
  return result.outputFiles?.[0]?.text ?? ''
}

export interface ShellOptions {
  /** Web 宿主把配置内联进 HTML；Electron 由 preload 注入，设为 false。 */
  includeConfigScript?: boolean
  /** 首屏主题：宿主已知外观模式时直接写进 HTML，避免先画深色再切换。 */
  theme?: 'dark' | 'light'
}

/** 统一的 HTML 壳：插槽占位符 + 基础布局 + 可选配置注入。 */
export function renderShellHtml(plugins: UiRuntimePlugin[], options: ShellOptions = {}): string {
  const config = {
    activeLayoutId: null as string | null,
    plugins: plugins.map((plugin) => ({
      id: plugin.id,
      ...(plugin.name ? { name: plugin.name } : {}),
      url: `/plugins/${plugin.id}.js`,
      enabled: true,
      locked: plugin.locked === true,
      config: plugin.config,
    })),
  }
  const json = JSON.stringify(config).replace(/</gu, '\\u003c')
  const configScript = options.includeConfigScript === false
    ? ''
    : `<script>window.__SIGMA_UI__ = ${json};</script>`

  return `<!doctype html>
<html lang="zh-CN" data-theme="${options.theme ?? 'dark'}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Sigma Plus UI</title>
<style>
:root {
  color-scheme: dark;
  --bg: #1a1b1e;
  --surface: #202124;
  --surface-muted: #282a2d;
  --text: #e8eaed;
  --text-muted: #9aa0a6;
  --border: #3a3d42;
  --brand: #4fc3f7;
  --brand-soft: rgba(79, 195, 247, 0.15);
  --brand-text: #4fc3f7;
}
:root[data-theme="light"] {
  color-scheme: light;
  --bg: #ffffff;
  --surface: #f7f7f8;
  --surface-muted: #eeeeee;
  --text: #1a1a1a;
  --text-muted: #6b7280;
  --border: #d0d0d0;
  --brand: #0288d1;
  --brand-soft: rgba(2, 136, 209, 0.12);
  --brand-text: #0288d1;
}
* { box-sizing: border-box; }
html, body { height: 100%; }
body {
  margin: 0;
  overflow: hidden;
  background: var(--bg);
  color: var(--text);
  font: 13px/20px "SF Pro Text", "PingFang SC", system-ui, -apple-system, "Segoe UI", sans-serif;
}
#ui-root { height: 100vh; position: relative; }
#ui-root > .ui-layout { height: 100%; }
/* 浮层层：覆盖整个布局区，让浮层元素能跨栏位自由拖动。 */
.ui-overlay-layer {
  position: absolute;
  inset: 0;
  /* 压过所有普通面板（最高 1250），但让位给模态框（9000+）。 */
  z-index: 2000;
  pointer-events: none;
}
.ui-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.ui-overlay-error { color: #e8463a; padding: 8px; }
.ui-layout-error { padding: 20px; color: #e8463a; }
.ui-panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px;
  margin-bottom: 10px;
}
.ui-panel-title {
  margin: 0 0 8px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.02em;
}
.ui-panel-body { color: var(--text); }
.ui-panel-error { border-color: #e8463a; }
.ui-panel-error .ui-panel-body { color: #e8463a; }
.ui-inline { display: flex; align-items: center; }
/* 栏位切换条：同一栏位里的多个面板只显示一个，靠右侧竖排按钮切换。 */
[data-ui-slot][data-ui-slot-rail] {
  flex-direction: row;
  align-items: stretch;
}
.ui-slot-body {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.ui-slot-body > .ui-panel {
  flex: 1;
  min-height: 0;
  margin: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  display: flex;
  flex-direction: column;
}
.ui-slot-body > .ui-panel > .ui-panel-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.ui-slot-body > .ui-panel[hidden] { display: none; }
.ui-slot-rail {
  flex: 0 0 34px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 8px 0;
  border-left: 1px solid var(--border);
  background: var(--surface);
}
.ui-slot-tab {
  writing-mode: vertical-rl;
  background: none;
  border: 0;
  border-left: 2px solid transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 12px;
  letter-spacing: 0.06em;
  padding: 10px 4px;
  cursor: pointer;
}
.ui-slot-tab:hover { color: var(--text); }
.ui-slot-tab[data-active="true"] {
  color: var(--brand-text);
  border-left-color: var(--brand);
}
.ui-list { margin: 0; padding-left: 16px; color: var(--text-muted); }
.ui-list li { margin: 3px 0; }
.ui-button {
  margin-top: 8px;
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface-muted);
  color: var(--text);
  cursor: pointer;
  font: inherit;
}
.ui-button:hover { border-color: var(--brand); color: var(--brand); }
.ui-badge {
  display: inline-block;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--brand-soft);
  color: var(--brand-text);
  font-size: 12px;
}
</style>
</head>
<body>
  <div id="ui-root"></div>
  ${configScript}
  <script type="module" src="/runtime.js"></script>
</body>
</html>`
}

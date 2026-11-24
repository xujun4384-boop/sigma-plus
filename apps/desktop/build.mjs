import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const here = fileURLToPath(new URL('.', import.meta.url))

await build({
  entryPoints: [join(here, 'src', 'main.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: join(here, 'dist', 'main.cjs'),
  external: ['electron', 'esbuild', 'node-pptx-png-v2', 'skia-canvas'],
  sourcemap: true,
  logLevel: 'info',
})

await build({
  entryPoints: [join(here, 'src', 'preload.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: join(here, 'dist', 'preload.cjs'),
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
})

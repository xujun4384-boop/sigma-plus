import { pathToFileURL } from 'node:url'

/**
 * 以 strip-only 方式逐个导入插件入口。
 * Electron 主进程就是这样加载 .ts 的：参数属性、enum、namespace 等
 * 需要生成代码的语法会直接拒绝导入，本探针在 CI 里提前暴露。
 */
const targets = process.argv.slice(2)
let failed = 0
for (const target of targets) {
  try {
    await import(pathToFileURL(target).href)
  } catch (error) {
    failed += 1
    console.log(`${target} :: ${error instanceof Error ? error.message : String(error)}`)
  }
}
if (failed > 0) process.exitCode = 1

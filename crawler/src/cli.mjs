#!/usr/bin/env node
/**
 * sigma-crawler CLI
 *
 * 用法：
 *   crawler run <pipeline.yaml> [--out <输出文件>]   执行管线，输出 JSON 结果
 *   crawler list                                     列出 pipelines/ 下所有管线
 *   crawler validate <pipeline.yaml>                  校验 YAML 结构（不执行）
 *   crawler status                                   检查 bridge 控制端点状态
 *
 * 退出码：0 成功；1 执行/连接失败；2 用法错误。
 */

import { readdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BridgeClient } from './bridge-client.mjs'
import { loadPipeline, runPipeline, bindExtractClient } from './pipeline.mjs'
import { saveResult } from './result-store.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PIPELINES_DIR = path.join(ROOT, 'pipelines')
const OUTPUT_DIR = path.join(ROOT, 'output')

function usage() {
  console.error(`sigma-crawler —— 基于 networkbridge 的确定性网页采集管线

用法:
  crawler run <pipeline.yaml> [--out <输出文件>]   执行管线，输出 JSON 结果
  crawler list                                     列出 pipelines/ 下所有管线
  crawler validate <pipeline.yaml>                  校验 YAML 结构（不执行）
  crawler status                                   检查 bridge 控制端点状态
`)
}

function parseArgs(argv) {
  const args = { _: [], out: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--out') args.out = argv[++i]
    else if (arg.startsWith('--')) { console.error(`未知参数: ${arg}`); process.exit(2) }
    else args._.push(arg)
  }
  return args
}

async function cmdRun(args) {
  const file = args._[0]
  if (!file) { usage(); process.exit(2) }
  const pipelinePath = path.resolve(file)
  if (!existsSync(pipelinePath)) { console.error(`管线文件不存在: ${pipelinePath}`); process.exit(1) }

  const pipeline = await loadPipeline(pipelinePath)
  console.log(`[crawler] 管线: ${pipeline.name}（${pipelinePath}）`)

  const client = new BridgeClient()
  await client.connect()
  bindExtractClient(client)
  try {
    const result = await runPipeline(pipeline, {
      client,
      onStep: (entry) => {
        const detail = entry.success ? '' : ` ← ${entry.error || entry.action}`
        console.log(`  step ${entry.index}: ${entry.action} ${entry.success ? 'OK' : 'FAIL'}${detail}`)
      },
    })

    const target = args.out
      ? path.resolve(args.out)
      : await saveResult(result, { pipelinePath, outputDir: OUTPUT_DIR })

    for (const [name, extract] of Object.entries(result.extracts)) {
      console.log(`[crawler] 提取 ${name}: ${extract.count} 条`)
    }
    console.log(`[crawler] 结果: ${target}`)
    if (!result.ok) {
      console.error(`[crawler] 失败于 step ${result.error.step} (${result.error.action}): ${result.error.error}`)
      process.exit(1)
    }
  } finally {
    client.close()
  }
}

async function cmdList() {
  if (!existsSync(PIPELINES_DIR)) { console.log('pipelines/ 目录不存在'); return }
  const files = (await readdir(PIPELINES_DIR)).filter((f) => f.endsWith('.yaml'))
  if (files.length === 0) { console.log('暂无管线'); return }
  for (const file of files) {
    try {
      const pipeline = await loadPipeline(path.join(PIPELINES_DIR, file))
      const steps = pipeline.steps.length + (pipeline.url ? 1 : 0)
      console.log(`${pipeline.name}\t${file}\t${steps} 步`)
    } catch (error) {
      console.log(`${file}\t[校验失败] ${error.message}`)
    }
  }
}

async function cmdValidate(args) {
  const file = args._[0]
  if (!file) { usage(); process.exit(2) }
  try {
    const pipeline = await loadPipeline(path.resolve(file))
    console.log(`OK: ${pipeline.name}（${pipeline.steps.length} 步）`)
  } catch (error) {
    console.error(`校验失败: ${error.message}`)
    process.exit(1)
  }
}

async function cmdStatus() {
  const client = new BridgeClient()
  try {
    await client.connect()
    const status = await client.status()
    console.log(JSON.stringify(status, null, 2))
    client.close()
  } catch (error) {
    console.error(`控制端点不可用: ${error.message}`)
    process.exit(1)
  }
}

const [cmd, ...rest] = process.argv.slice(2)
const args = parseArgs(rest)

const runners = { run: cmdRun, list: cmdList, validate: cmdValidate, status: cmdStatus }
const run = runners[cmd]
if (!run) { usage(); process.exit(2) }
run(args).catch((error) => {
  console.error(`[crawler] 错误: ${error.message}`)
  process.exit(1)
})

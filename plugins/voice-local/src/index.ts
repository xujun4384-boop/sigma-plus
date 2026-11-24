import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, rmSync } from 'node:fs'
import { finished } from 'node:stream/promises'
import { createRequire } from 'node:module'
import { isAbsolute, join, resolve } from 'node:path'
import type { Context, JsonSchema, KernelPaths } from '@sigma-plus/core'

/**
 * 本地语音识别后端：sherpa-onnx 的中文流式 zipformer 模型。
 *
 * - 麦克风由 ffmpeg 采集成 16kHz 单声道 PCM，边采边送入识别器；
 * - 首次使用自动下载并解压模型（约 70MB，模型文件约 24MB）；
 * - 通过 `poll` 暴露实时快照，界面可以边说话边显示文字。
 */
interface LocalVoiceConfig {
  /** 模型存放根目录；默认 <home>/models。 */
  modelDir?: string
  /** 模型压缩包地址。 */
  modelUrl?: string
  /** 模型压缩包 sha256；留空表示不校验。 */
  modelSha256?: string
  /** ffmpeg 可执行文件路径。 */
  ffmpegPath?: string
  /** 指定麦克风设备名；省略时自动选第一个音频输入。 */
  device?: string
  /** CPU 线程数。 */
  numThreads?: number
  /** 句尾静音多久判定为一句（秒）。 */
  endpointSilenceSec?: number
  /** 是否允许自动下载模型。 */
  download?: boolean
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    modelDir: {
      type: 'string',
      description: '模型存放根目录；默认是 <home>/models',
    },
    modelUrl: {
      type: 'string',
      default: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/'
        + 'sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23.tar.bz2',
      description: '模型压缩包地址（tar.bz2）',
    },
    modelSha256: {
      type: 'string',
      default: '2cbd71b640d9c37d3784f29367333a4577b0398b62e9deeed418170b081cba8b',
      description: '模型压缩包 sha256；留空表示不校验',
    },
    ffmpegPath: {
      type: 'string',
      default: 'ffmpeg',
      description: 'ffmpeg 可执行文件路径',
    },
    device: {
      type: 'string',
      description: '麦克风设备名；省略时自动选择第一个音频输入',
    },
    numThreads: {
      type: 'integer',
      minimum: 1,
      default: 2,
      description: 'CPU 线程数',
    },
    endpointSilenceSec: {
      type: 'number',
      minimum: 0.3,
      default: 2.4,
      description: '句尾静音多久判定为一句（秒）',
    },
    download: {
      type: 'boolean',
      default: true,
      description: '模型缺失时是否自动下载',
    },
  },
}

const MODEL_NAME = 'sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23'
const MODEL_FILES = [
  'encoder-epoch-99-avg-1.int8.onnx',
  'decoder-epoch-99-avg-1.int8.onnx',
  'joiner-epoch-99-avg-1.int8.onnx',
  'tokens.txt',
]

interface SherpaStream {
  acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void
  inputFinished(): void
}

interface SherpaRecognizer {
  createStream(): SherpaStream
  isReady(stream: SherpaStream): boolean
  decode(stream: SherpaStream): void
  getResult(stream: SherpaStream): { text: string }
  isEndpoint(stream: SherpaStream): boolean
  reset(stream: SherpaStream): void
}

interface SherpaModule {
  OnlineRecognizer: new (config: unknown) => SherpaRecognizer
}

interface VoiceServiceLike {
  registerProvider(provider: {
    id: string
    platform?: string
    start(): Promise<void>
    stop(): Promise<{ text: string }>
    cancel(): Promise<void>
    status(): { recording: boolean }
    snapshot?(): {
      recording: boolean
      final: string
      partial: string
      preview: string
      preparing?: boolean
      progress?: number
      error?: string
    }
  }): () => void
}

const require = createRequire(import.meta.url)

export function apply(ctx: Context, config: LocalVoiceConfig = {}): void {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return
  const paths = ctx.require<KernelPaths>('paths')
  const service = ctx.require<VoiceServiceLike>('voice-input')

  const modelRoot = config.modelDir
    ? (isAbsolute(config.modelDir) ? config.modelDir : resolve(paths.homeDir, config.modelDir))
    : join(paths.homeDir, 'models')
  const modelDir = join(modelRoot, MODEL_NAME)
  const ffmpegPath = config.ffmpegPath ?? 'ffmpeg'
  const numThreads = config.numThreads ?? 2
  const endpointSilence = config.endpointSilenceSec ?? 2.4
  const allowDownload = config.download !== false
  const sha256 = config.modelSha256?.trim() ?? ''

  let sherpa: SherpaModule | undefined
  let recognizer: SherpaRecognizer | undefined
  let stream: SherpaStream | undefined
  let capture: ChildProcessWithoutNullStreams | undefined
  let download: AbortController | undefined

  let finals: string[] = []
  let currentText = ''
  let recording = false
  let preparing = false
  let progress = 0
  let lastError: string | undefined
  let preparePromise: Promise<void> | undefined
  let pcmRemainder: Buffer<ArrayBufferLike> = Buffer.alloc(0)

  const hasModel = (): boolean => MODEL_FILES.every((file) => existsSync(join(modelDir, file)))

  const loadSherpa = (): SherpaModule => {
    if (sherpa) return sherpa
    try {
      sherpa = require('sherpa-onnx-node') as SherpaModule
      return sherpa
    } catch (error) {
      throw new Error(`缺少本地语音运行时 sherpa-onnx-node: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const ensureRecognizer = (): SherpaRecognizer => {
    if (recognizer) return recognizer
    const module = loadSherpa()
    recognizer = new module.OnlineRecognizer({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        transducer: {
          encoder: join(modelDir, 'encoder-epoch-99-avg-1.int8.onnx'),
          decoder: join(modelDir, 'decoder-epoch-99-avg-1.int8.onnx'),
          joiner: join(modelDir, 'joiner-epoch-99-avg-1.int8.onnx'),
        },
        tokens: join(modelDir, 'tokens.txt'),
        numThreads,
        provider: 'cpu',
        debug: 0,
      },
      decodingMethod: 'greedy_search',
      enableEndpoint: true,
      rule1MinTrailingSilence: endpointSilence,
      rule2MinTrailingSilence: Math.max(0.3, endpointSilence / 2),
      rule3MinUtteranceLength: 20,
    })
    return recognizer
  }

  const runCommand = (command: string, args: string[]): Promise<void> => new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { windowsHide: true })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on('error', (error) => reject(new Error(`无法执行 ${command}: ${error.message}`)))
    child.on('close', (code) => {
      if (code === 0) resolveRun()
      else reject(new Error(`${command} 退出（code ${code}）${stderr.trim() ? `: ${stderr.trim()}` : ''}`))
    })
  })

  const downloadModel = async (): Promise<void> => {
    if (!allowDownload) throw new Error('本地语音模型不存在，请先手动放入模型目录或开启自动下载')
    const controller = new AbortController()
    download = controller
    preparing = true
    progress = 0
    lastError = undefined
    try {
      mkdirSync(modelRoot, { recursive: true })
      const archive = join(modelRoot, `${MODEL_NAME}.tar.bz2`)
      const response = await fetch(config.modelUrl ?? '', { signal: controller.signal })
      if (!response.ok) throw new Error(`模型下载失败: HTTP ${response.status}`)
      const total = Number(response.headers.get('content-length') ?? 0)
      const body = response.body
      if (!body) throw new Error('模型下载失败：响应没有内容')
      const output = createWriteStream(archive)
      const hash = createHash('sha256')
      const reader = body.getReader()
      let received = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        const chunk = Buffer.from(value)
        hash.update(chunk)
        output.write(chunk)
        received += chunk.length
        if (total > 0) progress = Math.min(99, Math.round((received / total) * 100))
      }
      output.end()
      await finished(output)
      if (sha256 && hash.digest('hex') !== sha256) {
        rmSync(archive, { force: true })
        throw new Error('模型校验失败（sha256 不匹配）')
      }
      await runCommand('tar', ['-xjf', archive, '-C', modelRoot])
      rmSync(archive, { force: true })
      if (!hasModel()) throw new Error('模型解压后文件不完整')
      progress = 100
    } finally {
      download = undefined
      preparing = false
    }
  }

  const ensureModel = (): Promise<void> => {
    if (hasModel()) return Promise.resolve()
    if (!preparePromise) {
      preparePromise = downloadModel().catch((error) => {
        preparePromise = undefined
        if (error instanceof Error && error.name === 'AbortError') {
          lastError = undefined
          throw new Error('已取消')
        }
        lastError = error instanceof Error ? error.message : String(error)
        throw error
      })
    }
    return preparePromise
  }

  const listAudioDevice = (): Promise<string | undefined> => new Promise((resolveList) => {
    const child = spawn(ffmpegPath, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], {
      windowsHide: true,
    })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    const done = (): void => {
      const matches = [...stderr.matchAll(/"([^"]+)"\s*\(audio\)/gu)]
      resolveList(matches[0]?.[1])
    }
    child.on('error', () => resolveList(undefined))
    child.on('close', done)
  })

  const feed = (buffer: Buffer): void => {
    if (!stream || !recognizer) return
    const merged = pcmRemainder.length > 0 ? Buffer.concat([pcmRemainder, buffer]) : buffer
    const usable = merged.length - (merged.length % 2)
    pcmRemainder = merged.subarray(usable)
    if (usable === 0) return

    const samples = new Float32Array(usable / 2)
    for (let index = 0; index < samples.length; index += 1) {
      samples[index] = merged.readInt16LE(index * 2) / 32768
    }
    stream.acceptWaveform({ samples, sampleRate: 16000 })
    while (recognizer.isReady(stream)) recognizer.decode(stream)

    const text = recognizer.getResult(stream).text
    if (recognizer.isEndpoint(stream)) {
      if (text) finals.push(text)
      recognizer.reset(stream)
      currentText = ''
      return
    }
    currentText = text
  }

  const waitClose = (child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<boolean> => new Promise((resolveWait) => {
    let settled = false
    const finish = (closed: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.removeListener('close', onClose)
      resolveWait(closed)
    }
    const onClose = (): void => finish(true)
    const timer = setTimeout(() => finish(false), timeoutMs)
    child.once('close', onClose)
  })

  const start = async (): Promise<void> => {
    if (recording) return
    await ensureModel()
    ensureRecognizer()
    finals = []
    currentText = ''
    pcmRemainder = Buffer.alloc(0)
    lastError = undefined

    const device = config.device?.trim()
      || (process.platform === 'win32' ? await listAudioDevice() : ':0')
    if (!device) {
      throw new Error('没有找到可用的麦克风；请确认系统已连接麦克风，或在插件设置里指定设备名')
    }

    const input = process.platform === 'win32'
      ? ['-f', 'dshow', '-i', `audio=${device}`]
      : ['-f', 'avfoundation', '-i', device]
    const child = spawn(ffmpegPath, [
      '-hide_banner',
      '-loglevel',
      'error',
      ...input,
      '-ar',
      '16000',
      '-ac',
      '1',
      '-f',
      's16le',
      '-',
    ], { windowsHide: true })
    capture = child
    stream = recognizer?.createStream()
    let stderr = ''

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on('error', (error) => {
      lastError = `无法启动麦克风采集: ${error.message}`
      recording = false
    })
    child.on('close', () => {
      if (capture === child) capture = undefined
      recording = false
    })
    child.stdout.on('data', (chunk: Buffer) => {
      feed(chunk)
    })

    const first = await new Promise<boolean>((resolveFirst) => {
      const timer = setTimeout(() => resolveFirst(false), 1500)
      child.stdout.once('data', () => {
        clearTimeout(timer)
        resolveFirst(true)
      })
    })
    if (!first) {
      try {
        child.kill()
      } catch {
        // 进程可能已经退出。
      }
      if (capture === child) capture = undefined
      stream = undefined
      const detail = stderr.trim()
      throw new Error(detail
        ? `麦克风没有输出音频: ${detail}`
        : '麦克风没有输出音频；请检查系统录音权限或换一个输入设备')
    }
    recording = true
  }

  const stopCapture = async (): Promise<void> => {
    const child = capture
    capture = undefined
    recording = false
    if (!child) return
    try {
      child.stdin.write('q')
    } catch {
      // stdin 可能已经关闭。
    }
    const closed = await waitClose(child, 1200)
    if (!closed) {
      try {
        child.kill()
      } catch {
        // 进程可能已经退出。
      }
    }
  }

  const flushStream = (): void => {
    if (!stream || !recognizer) return
    try {
      stream.inputFinished()
      while (recognizer.isReady(stream)) recognizer.decode(stream)
      const tail = recognizer.getResult(stream).text
      // currentText 只在句尾端点时才进入 finals，这里补上最后一段。
      if (tail) finals.push(tail)
    } catch {
      // 收尾解码失败时保留已经拿到的文本。
    }
    stream = undefined
    currentText = ''
    pcmRemainder = Buffer.alloc(0)
  }

  const stop = async (): Promise<{ text: string }> => {
    if (!capture && !stream) return { text: finals.join('') }
    await stopCapture()
    flushStream()
    const text = finals.join('').trim()
    if (!text && lastError) throw new Error(lastError)
    return { text }
  }

  const cancel = async (): Promise<void> => {
    download?.abort()
    download = undefined
    preparePromise = undefined
    preparing = false
    progress = 0
    await stopCapture()
    stream = undefined
    finals = []
    currentText = ''
    pcmRemainder = Buffer.alloc(0)
    lastError = undefined
  }

  const snapshot = (): {
    recording: boolean
    final: string
    partial: string
    preview: string
    preparing: boolean
    progress: number
    error?: string
  } => {
    const final = finals.join('')
    return {
      recording,
      final,
      partial: currentText,
      preview: `${final}${currentText}`,
      preparing,
      progress,
      ...(lastError ? { error: lastError } : {}),
    }
  }

  ctx.effect(() => service.registerProvider({
    id: 'local-sherpa',
    platform: process.platform,
    start,
    stop,
    cancel,
    status: () => ({ recording }),
    snapshot,
  }))

  ctx.effect(() => () => {
    download?.abort()
    void stopCapture()
    stream = undefined
  })
}

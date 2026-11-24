import { watch, type FSWatcher } from 'chokidar'

/**
 * 不值得监听的目录。除了版本库/依赖，还包括常见构建输出：
 * 这些目录动辄上万个文件（例如 Rust 的 target 有上万文件、数千目录），
 * 构建时会瞬间产生海量事件，把主进程和文件树拖到卡顿。
 */
const IGNORED_NAMES = new Set([
  '.git', '.sigma-plus', '.sigma2.0', '.build-temp', '.electron-user-data',
  'node_modules', 'dist',
  // 构建 / 缓存产物
  'target', 'build', 'out', 'coverage', '.next', '.nuxt', '.cache',
  '.turbo', '.parcel-cache', '__pycache__', '.venv', 'venv', '.gradle',
  'obj', '.pytest_cache', '.mypy_cache',
])

/** 单个文件的原始变化；界面据此汇总「本轮改了哪些文件」。 */
export type WorkspaceFileEventKind = 'add' | 'change' | 'unlink'

export interface WorkspaceFileEvent {
  path: string
  kind: WorkspaceFileEventKind
}

/**
 * 工作区文件监听：增删/重命名用于刷新文件树，内容变化单独通知预览自动重载。
 * 事件合并 250ms 后一次性通知宿主，避免编辑器一次保存打出十几个事件。
 */
export class WorkspaceWatcher {
  readonly #onChange: (paths: string[]) => void
  readonly #onContent: ((paths: string[]) => void) | undefined
  /** 逐文件的细粒度事件（带 add/change/unlink），给「本轮文件改动」用。 */
  readonly #onFiles: ((events: WorkspaceFileEvent[]) => void) | undefined
  readonly #pending = new Set<string>()
  readonly #contentPending = new Set<string>()
  readonly #fileEvents = new Map<string, WorkspaceFileEventKind>()
  #watcher: FSWatcher | undefined
  #timer: NodeJS.Timeout | undefined

  constructor(
    onChange: (paths: string[]) => void,
    onContent?: (paths: string[]) => void,
    onFiles?: (events: WorkspaceFileEvent[]) => void,
  ) {
    this.#onChange = onChange
    this.#onContent = onContent
    this.#onFiles = onFiles
  }

  start(roots: readonly string[]): void {
    this.stop()
    const paths = [...new Set(roots.filter(Boolean))]
    if (paths.length === 0) return

    this.#watcher = watch(paths, {
      ignored: (path: string) => path.split(/[\\/]/u).some((segment) => IGNORED_NAMES.has(segment)),
      ignoreInitial: true,
      persistent: true,
      depth: 99,
      followSymlinks: false,
      awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 },
    })
    this.#watcher.on('all', (event, path) => {
      if (event === 'change') this.#contentPending.add(path)
      else this.#pending.add(path)
      if (event === 'add' || event === 'change' || event === 'unlink') {
        // 同一批里先 add 再 change 时保留 add（文件是新建的）；unlink 覆盖其它状态。
        const previous = this.#fileEvents.get(path)
        const next: WorkspaceFileEventKind = event === 'unlink'
          ? 'unlink'
          : previous === 'add'
            ? 'add'
            : event
        this.#fileEvents.set(path, next)
      }
      this.#schedule()
    })
    this.#watcher.on('error', () => undefined)
  }

  stop(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer)
    this.#timer = undefined
    this.#pending.clear()
    this.#contentPending.clear()
    void this.#watcher?.close()
    this.#watcher = undefined
    this.#fileEvents.clear()
  }

  /** 立即把已收集的变更交给宿主：回合结束时用，避免再等合并窗口。 */
  flush(): void {
    if (this.#timer === undefined) return
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#dispatch()
  }

  #schedule(): void {
    if (this.#timer !== undefined) return
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      this.#dispatch()
    }, 250)
    this.#timer.unref()
  }

  #dispatch(): void {
    const paths = [...this.#pending]
    const changed = [...this.#contentPending]
    const files: WorkspaceFileEvent[] = [...this.#fileEvents].map(([path, kind]) => ({ path, kind }))
    this.#pending.clear()
    this.#contentPending.clear()
    this.#fileEvents.clear()
    if (paths.length > 0) this.#onChange(paths)
    if (changed.length > 0) this.#onContent?.(changed)
    if (files.length > 0) this.#onFiles?.(files)
  }
}

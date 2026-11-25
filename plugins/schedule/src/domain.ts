import { parseCron, nextCronOccurrence } from './cron.ts'

/** 支持的时间规则；每种只保留自己的字段。 */
export type ScheduleTiming =
  | { kind: 'at'; at: string }
  | { kind: 'every'; everySeconds: number; anchor: string }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; time: string; weekdays: number[] }
  | { kind: 'cron'; expression: string }

/** 到点后把指令投递到哪里。 */
export type ScheduleTarget =
  | { kind: 'session'; sessionId: string }
  | { kind: 'new_once'; sessionId: string; cwd?: string }
  | { kind: 'new'; cwd?: string }

export interface ScheduleLastRun {
  at: string
  ok: boolean
  error?: string
  sessionId?: string
  /** 本次执行对应的计划发生时点；用于识别并跳过重复投递。 */
  occurrence?: string
}

export interface ScheduleTask {
  id: string
  title: string
  prompt: string
  timing: ScheduleTiming
  target: ScheduleTarget
  status: 'active' | 'paused' | 'ended'
  /** 下一次发生时刻（ISO）；结束或暂停后保留最后值。 */
  nextRun: string | null
  createdAt: string
  updatedAt: string
  lastRun?: ScheduleLastRun
  /** 到点是否推送提醒；缺省按 true 处理，兼容早期没有该字段的任务。 */
  notify?: boolean
  /** 创建时沿用的模型路由，避免后台执行退到默认适配器。 */
  provider?: string
  model?: string
  reasoning?: string
}

export const MAX_TITLE_LENGTH = 120
export const MIN_EVERY_SECONDS = 60

/** 创建时接受的时间规则：比存储形态少一个 `anchor`。 */
export type TimingInput =
  | { kind: 'at'; at: string }
  | { kind: 'every'; everySeconds: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; time: string; weekdays: number[] }
  | { kind: 'cron'; expression: string }

/**
 * 校验并规范化一条时间规则。
 * @param input - 调用方给出的规则。
 * @param now - 当前时刻，用于固定间隔锚点与检查未来发生时点。
 * @returns 可写入存储的规则。
 */
export function normalizeTiming(input: TimingInput, now: Date): ScheduleTiming {
  if (!input || typeof input !== 'object') throw new Error('缺少 timing')
  switch (input.kind) {
    case 'at': {
      const time = Date.parse(input.at)
      if (!Number.isFinite(time)) throw new Error(`at 不是合法时间: ${input.at}`)
      if (time <= now.getTime()) throw new Error('at 必须晚于当前时间')
      return { kind: 'at', at: new Date(time).toISOString() }
    }
    case 'every': {
      const seconds = Math.trunc(input.everySeconds)
      if (!Number.isFinite(seconds) || seconds < MIN_EVERY_SECONDS) {
        throw new Error(`固定间隔至少 ${MIN_EVERY_SECONDS} 秒`)
      }
      return { kind: 'every', everySeconds: seconds, anchor: now.toISOString() }
    }
    case 'daily': {
      parseClock(input.time)
      return { kind: 'daily', time: normalizeClock(input.time) }
    }
    case 'weekly': {
      parseClock(input.time)
      const weekdays = [...new Set(input.weekdays.map((day) => Math.trunc(day)))].sort((a, b) => a - b)
      if (weekdays.length === 0) throw new Error('weekly 至少要选一天')
      if (weekdays.some((day) => day < 1 || day > 7)) throw new Error('weekdays 只能是 1-7（周一为 1）')
      return { kind: 'weekly', time: normalizeClock(input.time), weekdays }
    }
    case 'cron': {
      const expression = input.expression.trim()
      const fields = parseCron(expression)
      if (!nextCronOccurrence(fields, now)) throw new Error(`Cron 没有未来发生时点: ${expression}`)
      return { kind: 'cron', expression }
    }
    default:
      throw new Error(`未知的时间规则: ${String((input as { kind?: unknown }).kind)}`)
  }
}

/**
 * 计算严格晚于 `after` 的下一次发生时点。
 * @param timing - 已规范化的规则。
 * @param after - 起始时刻。
 * @returns 下一次发生时刻；一次性任务已过期或规则耗尽时返回 undefined。
 */
export function nextOccurrence(timing: ScheduleTiming, after: Date): Date | undefined {
  switch (timing.kind) {
    case 'at': {
      const time = Date.parse(timing.at)
      return Number.isFinite(time) && time > after.getTime() ? new Date(time) : undefined
    }
    case 'every': {
      const anchor = Date.parse(timing.anchor)
      if (!Number.isFinite(anchor)) return undefined
      const interval = timing.everySeconds * 1000
      if (after.getTime() < anchor) return new Date(anchor)
      const steps = Math.floor((after.getTime() - anchor) / interval) + 1
      return new Date(anchor + steps * interval)
    }
    case 'daily': {
      const { hour, minute, second } = parseClock(timing.time)
      for (let offset = 0; offset <= 1; offset += 1) {
        const candidate = new Date(
          after.getFullYear(), after.getMonth(), after.getDate() + offset, hour, minute, second, 0,
        )
        if (candidate.getTime() > after.getTime()) return candidate
      }
      return undefined
    }
    case 'weekly': {
      const { hour, minute, second } = parseClock(timing.time)
      for (let offset = 0; offset <= 7; offset += 1) {
        const day = new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset)
        const isoWeekday = day.getDay() === 0 ? 7 : day.getDay()
        if (!timing.weekdays.includes(isoWeekday)) continue
        const candidate = new Date(
          day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, second, 0,
        )
        if (candidate.getTime() > after.getTime()) return candidate
      }
      return undefined
    }
    case 'cron':
      return nextCronOccurrence(parseCron(timing.expression), after)
    default:
      return undefined
  }
}

/** 校验并拆分 `HH:mm` 或 `HH:mm:ss`。 */
export function parseClock(raw: string): { hour: number; minute: number; second: number } {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/u.exec(raw.trim())
  if (!match) throw new Error(`时间必须是 HH:mm 或 HH:mm:ss: ${raw}`)
  const hour = Number(match[1])
  const minute = Number(match[2])
  const second = match[3] === undefined ? 0 : Number(match[3])
  if (hour > 23 || minute > 59 || second > 59) throw new Error(`时间超出范围: ${raw}`)
  return { hour, minute, second }
}

function normalizeClock(raw: string): string {
  const { hour, minute, second } = parseClock(raw)
  return `${pad(hour)}:${pad(minute)}:${pad(second)}`
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** 任务标题与指令的公共校验。 */
export function normalizeTitle(raw: unknown): string {
  const title = typeof raw === 'string' ? raw.trim() : ''
  if (!title) throw new Error('标题不能为空')
  if (title.length > MAX_TITLE_LENGTH) throw new Error(`标题最多 ${MAX_TITLE_LENGTH} 个字符`)
  return title
}

export function normalizePrompt(raw: unknown): string {
  const prompt = typeof raw === 'string' ? raw.trim() : ''
  if (!prompt) throw new Error('指令不能为空')
  return prompt
}

/** 校验存储里的任务形状；损坏的行整体跳过，不影响其它任务。 */
export function isScheduleTask(value: unknown): value is ScheduleTask {
  if (value === null || typeof value !== 'object') return false
  const task = value as Record<string, unknown>
  if (typeof task.id !== 'string' || !task.id) return false
  if (typeof task.title !== 'string' || !task.title) return false
  if (typeof task.prompt !== 'string' || !task.prompt) return false
  if (typeof task.status !== 'string' || !['active', 'paused', 'ended'].includes(task.status)) return false
  if (task.nextRun !== null && typeof task.nextRun !== 'string') return false
  if (typeof task.createdAt !== 'string' || typeof task.updatedAt !== 'string') return false
  if (task.notify !== undefined && typeof task.notify !== 'boolean') return false
  for (const key of ['provider', 'model', 'reasoning'] as const) {
    if (task[key] !== undefined && typeof task[key] !== 'string') return false
  }

  const timing = task.timing as Record<string, unknown> | undefined
  if (!timing) return false
  try {
    switch (timing.kind) {
      case 'at':
        if (typeof timing.at !== 'string' || !Number.isFinite(Date.parse(timing.at))) return false
        break
      case 'every':
        if (typeof timing.everySeconds !== 'number' || timing.everySeconds < MIN_EVERY_SECONDS) return false
        if (typeof timing.anchor !== 'string' || !Number.isFinite(Date.parse(timing.anchor))) return false
        break
      case 'daily':
        if (typeof timing.time !== 'string') return false
        parseClock(timing.time)
        break
      case 'weekly':
        if (typeof timing.time !== 'string') return false
        parseClock(timing.time)
        if (!Array.isArray(timing.weekdays) || timing.weekdays.length === 0) return false
        if (timing.weekdays.some((day) => typeof day !== 'number' || day < 1 || day > 7)) return false
        break
      case 'cron':
        if (typeof timing.expression !== 'string') return false
        parseCron(timing.expression)
        break
      default:
        return false
    }
  } catch {
    return false
  }

  const target = task.target as Record<string, unknown> | undefined
  if (!target) return false
  if (target.kind === 'session' || target.kind === 'new_once') {
    if (typeof target.sessionId !== 'string' || !target.sessionId) return false
  } else if (target.kind !== 'new') {
    return false
  }
  return true
}

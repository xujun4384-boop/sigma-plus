export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface LogRecord {
  time: string
  level: LogLevel
  scope: string
  message: string
  data?: unknown
}

export type LogSink = (record: LogRecord) => void

export interface Logger {
  debug(message: string, data?: unknown): void
  info(message: string, data?: unknown): void
  warn(message: string, data?: unknown): void
  error(message: string, data?: unknown): void
  child(scope: string): Logger
}

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
}

function defaultSink(record: LogRecord): void {
  const suffix = record.data === undefined ? '' : ` ${safeJson(record.data)}`
  const line = `${record.time} ${record.level.toUpperCase().padEnd(5)} [${record.scope}] ${record.message}${suffix}`
  if (record.level === 'error' || record.level === 'warn') {
    console.error(line)
  } else {
    console.log(line)
  }
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export interface LoggerOptions {
  minLevel?: LogLevel
  sink?: LogSink
}

export function createLogger(scope = 'sigma', options: LoggerOptions = {}): Logger {
  const minLevel = options.minLevel ?? 'info'
  const sink = options.sink ?? defaultSink

  const write = (level: LogLevel, message: string, data?: unknown): void => {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[minLevel]) return
    sink({
      time: new Date().toISOString(),
      level,
      scope,
      message,
      ...(data === undefined ? {} : { data }),
    })
  }

  return {
    debug: (message, data) => write('debug', message, data),
    info: (message, data) => write('info', message, data),
    warn: (message, data) => write('warn', message, data),
    error: (message, data) => write('error', message, data),
    child: (childScope) => createLogger(`${scope}:${childScope}`, { minLevel, sink }),
  }
}

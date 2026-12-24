import { execFile } from 'node:child_process'

export interface InputAudioDevice {
  index: number
  name: string
  hostapi: number
  channels: number
  defaultSampleRate: number
  isDefault: boolean
}

const MARKER = 'SKYDIVE_DEVICES_JSON:'

const SCRIPT = [
  'import json, sounddevice as sd',
  'devs = sd.query_devices()',
  'try:',
  '    dinfo = sd.query_devices(kind="input")',
  'except Exception:',
  '    dinfo = None',
  'out = []',
  'for i, d in enumerate(devs):',
  '    if int(d.get("max_input_channels", 0) or 0) <= 0:',
  '        continue',
  '    same = bool(isinstance(dinfo, dict) and d.get("name") == dinfo.get("name") and d.get("hostapi") == dinfo.get("hostapi"))',
  '    out.append({"index": i, "name": str(d.get("name", "")), "hostapi": int(d.get("hostapi", 0) or 0), "channels": int(d.get("max_input_channels", 0) or 0), "defaultSampleRate": float(d.get("default_samplerate", 0) or 0), "isDefault": same})',
  'print("SKYDIVE_DEVICES_JSON:" + json.dumps(out))',
].join('\n')

/** 解析 venv python 输出的输入设备列表（容错：从输出里找带标记的那一行）。 */
export function parseInputDevicesOutput(stdout: string): InputAudioDevice[] {
  const line = stdout
    .split(/\r?\n/u)
    .map((item) => item.trim())
    .filter((item) => item.startsWith(MARKER))
    .pop()
  if (!line) throw new Error('设备列表输出缺少标记行')
  const parsed = JSON.parse(line.slice(MARKER.length)) as unknown
  if (!Array.isArray(parsed)) throw new Error('设备列表格式不正确')
  const devices: InputAudioDevice[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const index = Number(record.index)
    const name = typeof record.name === 'string' ? record.name : ''
    if (!Number.isFinite(index) || !name) continue
    devices.push({
      index,
      name,
      hostapi: Number(record.hostapi ?? 0),
      channels: Number(record.channels ?? 0),
      defaultSampleRate: Number(record.defaultSampleRate ?? 0),
      isDefault: record.isDefault === true,
    })
  }
  return devices
}

/** 用 MiniSkydive 的 venv python 枚举可录音输入设备（sounddevice / PortAudio）。 */
export function listInputDevices(
  pythonPath: string,
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs = 10_000,
): Promise<InputAudioDevice[]> {
  return new Promise((resolve, reject) => {
    execFile(
      pythonPath,
      ['-c', SCRIPT],
      {
        env: { ...process.env, ...env, PYTHONIOENCODING: 'utf-8' },
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr?.trim() || error.message))
          return
        }
        try {
          resolve(parseInputDevicesOutput(stdout))
        } catch (parseError) {
          reject(parseError instanceof Error ? parseError : new Error(String(parseError)))
        }
      },
    )
  })
}

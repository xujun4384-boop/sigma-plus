import { createApp } from './sigma-app.mjs'

const app = createApp()
let count = 0
let running = false

app.state(() => ({ count, running }))

app.command('status', () => ({ count, running }))

app.command('run', async ({ size = 1 } = {}) => {
  if (running) return { skipped: true, reason: 'already running' }
  running = true
  try {
    count += Number(size) || 1
    await app.wake('task_finished', { count }, `task-${count}`)
    return { count }
  } finally {
    running = false
  }
})

// 长任务示例（需要时取消注释）：
// 1. 在 app.json 里给命令加 "async": true，并把完成事件写进 events.types；
// 2. 提交后立即返回 taskId，真正结束时再 app.wake，Operator 会在同一条会话里被唤醒。
// app.command('long-task', () => {
//   const taskId = `task-${Date.now()}`
//   setTimeout(() => {
//     void app.wake('long-task-finished', { taskId, ok: true }, taskId)
//   }, 5_000).unref?.()
//   return { accepted: true, taskId }
// })

setInterval(() => {
  void app.log('info', 'heartbeat', { count, running })
}, 60_000).unref()

app.start()

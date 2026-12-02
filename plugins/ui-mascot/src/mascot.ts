/**
 * Sigma Plus 吉祥物 —— 把 logo 变成会动的机器人。
 *
 * 设计约束
 *  1. 造型完全沿用 logo：横向机壳 + 圆形卷盘眼 + Σ 嘴 + 底部凹口里的梯形键帽。
 *     只在轮廓之外加天线与手臂，让它读起来是「机器人」而不是「图标」。
 *  2. 颜色全部走 CSS 变量（--brand / --bg / --text），随 Sigma Plus 主题切换；
 *     浅色主题下用深一档的蓝色保证对比度。
 *  3. 驱动方式与 apps/desktop/assets/splash.html 一致：确定性时间轴 render(t)，
 *     帧号由外部给，便于录帧、导出精灵图、复现同一画面。
 *  4. 纯矢量 SVG：任意尺寸都清晰，文件体积小，可直接嵌进 Electron 渲染进程。
 *
 * 状态不由 LLM 自报，而是由宿主事件流推导（见 mascot-state.js）。
 */

/** 吉祥物需要的 CSS 变量：在容器上注入，随主题变化。 */
export const MASCOT_CSS = `
.sm-root {
  --sm-brand: var(--brand, #4FC3F7);
  --sm-bg: var(--bg, #1A1B1E);
  --sm-alert: #FF6B6B;
  --sm-success: #34D399;
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 0;
  user-select: none;
  -webkit-user-drag: none;
}
:root[data-theme="light"] .sm-root {
  --sm-brand: #0288D1;
  --sm-alert: #E5484D;
  --sm-success: #059669;
}
.sm-root .sm-svg { width: 100%; height: auto; display: block; overflow: visible; }
.sm-root .sm-shell { fill: var(--sm-brand); }
.sm-root .sm-window,
.sm-root .sm-notch { fill: var(--sm-bg); }
.sm-root .sm-key { fill: var(--sm-brand); }
.sm-root .sm-reel { fill: none; stroke: var(--sm-brand); }
.sm-root .sm-pupil { fill: var(--sm-brand); }
.sm-root .sm-sigma,
.sm-root .sm-smile path { fill: none; stroke: var(--sm-brand); }
.sm-root .sm-alert-mark path { stroke: var(--sm-brand); }
.sm-root .sm-alert-mark circle { fill: var(--sm-brand); }
.sm-root .sm-dot { fill: var(--sm-brand); }
.sm-root .sm-spark { fill: var(--sm-brand); }
.sm-root .sm-antenna-stem { stroke: var(--sm-brand); }
.sm-root .sm-antenna-ball { fill: var(--sm-brand); }
.sm-root .sm-arm-part { fill: var(--sm-brand); }
.sm-root .sm-shadow { fill: #000; }
`

const SVG_NS = 'http://www.w3.org/2000/svg'

export const MASCOT_STATES = ['idle', 'thinking', 'typing', 'success', 'alert', 'waiting']

export const STATE_META = {
  idle: { label: '待机', desc: '呼吸、眨眼、轻微摇摆' },
  waiting: { label: '等待', desc: '安静待机，偶尔眨一下' },
  thinking: { label: '思考', desc: '眼神上移、Σ 摆动、冒思考点' },
  typing: { label: '干活', desc: '双臂交替敲击、底部键帽下沉' },
  success: { label: '完成', desc: '跳跃、笑眼、星星迸发' },
  alert: { label: '告警', desc: '警示符号、天线红色脉冲' },
}

type Attrs = Record<string, string | number>

function el(name: string, attrs?: Attrs): SVGElement {
  const node = document.createElementNS(SVG_NS, name)
  for (const [key, value] of Object.entries(attrs ?? {})) node.setAttribute(key, String(value))
  return node
}

/** 围绕 (ox, oy) 做平移 + 旋转 + 缩放，避免 transform-origin 在各端表现不一致。 */
function tr(tx: number, ty: number, rot: number, sx: number, sy: number, ox = 60, oy = 60): string {
  return `translate(${tx} ${ty}) rotate(${rot} ${ox} ${oy}) `
    + `translate(${ox} ${oy}) scale(${sx} ${sy}) translate(${-ox} ${-oy})`
}

/**
 * 造一棵吉祥物 SVG，并返回需要逐帧驱动的节点引用。
 */
export interface MascotNodes {
  glow: SVGElement
  shadow: SVGElement
  body: SVGElement
  eyes: SVGElement
  reels: SVGElement
  pupilL: SVGElement
  pupilR: SVGElement
  sigma: SVGElement
  smile: SVGElement
  alertMark: SVGElement
  dots: SVGElement
  dotNodes: SVGElement[]
  sparks: SVGElement
  sparkNodes: SVGElement[]
  armL: SVGElement
  armR: SVGElement
  antennaBall: SVGElement
  key: SVGElement
  stem: SVGElement
}

export function buildMascotSvg(): { svg: SVGElement; nodes: MascotNodes } {
  const svg = el('svg', {
    xmlns: SVG_NS,
    viewBox: '-18 0 150 112',
    class: 'sm-svg',
    role: 'img',
    'aria-label': 'Sigma Plus',
  })

  const defs = el('defs')
  const clip = el('clipPath', { id: 'sm-win-clip' })
  clip.append(el('rect', { x: 16, y: 38, width: 88, height: 44, rx: 7 }))
  defs.append(clip)
  svg.append(defs)

  // 状态光晕（成功泛绿、告警泛红）
  const glow = el('ellipse', { cx: 60, cy: 56, rx: 52, ry: 40, fill: 'currentColor', opacity: 0 })
  glow.setAttribute('class', 'sm-glow')
  svg.append(glow)

  // 地面阴影
  const shadow = el('ellipse', { cx: 60, cy: 99, rx: 32, ry: 4.5, fill: '#000', opacity: 0.35 })
  shadow.setAttribute('class', 'sm-shadow')
  svg.append(shadow)

  const float = el('g', { class: 'sm-float' })
  svg.append(float)

  // 天线
  const antenna = el('g', { class: 'sm-antenna' })
  const stem = el('line', {
    x1: 60, y1: 30, x2: 60, y2: 13,
    'stroke-width': 4, 'stroke-linecap': 'round',
  })
  stem.setAttribute('class', 'sm-antenna-stem')
  const antennaBall = el('circle', { cx: 60, cy: 9, r: 5.5 })
  antennaBall.setAttribute('class', 'sm-antenna-ball')
  antenna.append(stem, antennaBall)
  float.append(antenna)

  // 手臂：肩关节在机壳外缘之外，整条手臂露在轮廓外。
  const armL = el('g', { class: 'sm-arm' })
  const armR = el('g', { class: 'sm-arm' })
  const buildArm = (cx: number): SVGElement => {
    const g = el('g')
    g.append(el('circle', { cx, cy: 52, r: 5.5 }))
    g.append(el('rect', { x: cx - 4.5, y: 50, width: 9, height: 24, rx: 4.5 }))
    g.append(el('circle', { cx, cy: 74, r: 5.5 }))
    g.append(el('circle', { cx, cy: 80, r: 3.6 }))
    for (const node of Array.from(g.children)) node.setAttribute('class', 'sm-arm-part')
    return g
  }
  armL.append(buildArm(2))
  armR.append(buildArm(118))

  // 机壳本体：与 logo 完全一致的路径
  const body = el('g', { class: 'sm-body' })
  const shell = el('path', {
    d: 'M7 36 a8 8 0 0 1 8-8 h90 a8 8 0 0 1 8 8 v48 a8 8 0 0 1-8 8 H15 a8 8 0 0 1-8-8 Z',
  })
  shell.setAttribute('class', 'sm-shell')
  body.append(shell)

  // 窗口挖空（用底色叠加，形成冲压效果）
  const winHole = el('rect', { x: 16, y: 38, width: 88, height: 44, rx: 7 })
  winHole.setAttribute('class', 'sm-window')
  body.append(winHole)

  // 底部带路凹口
  const notch = el('path', { d: 'M52 85 h16 v7 h-4.5 l-1.5-4 h-4 l-1.5 4 H52 Z' })
  notch.setAttribute('class', 'sm-notch')
  body.append(notch)

  // 键帽：上窄下宽的梯形，完全落在凹口内（干活时被按下去）
  const key = el('path', { d: 'M56.5 86 L63.5 86 L66 90.5 L54 90.5 Z' })
  key.setAttribute('class', 'sm-key')
  body.append(key)

  // 窗口内：卷盘眼 / 瞳孔 / Σ / 笑弧 / 警示符
  const win = el('g', { 'clip-path': 'url(#sm-win-clip)' })

  const eyes = el('g', { class: 'sm-eyes' })
  const reels = el('g', { 'stroke-width': 4.5 })
  reels.setAttribute('class', 'sm-reel')
  reels.append(el('circle', { cx: 30, cy: 60, r: 8 }))
  reels.append(el('circle', { cx: 90, cy: 60, r: 8 }))
  const pupilL = el('circle', { cx: 30, cy: 60, r: 2.8 })
  const pupilR = el('circle', { cx: 90, cy: 60, r: 2.8 })
  pupilL.setAttribute('class', 'sm-pupil')
  pupilR.setAttribute('class', 'sm-pupil')
  eyes.append(reels, pupilL, pupilR)
  win.append(eyes)

  const sigma = el('path', {
    'stroke-width': 5.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    d: 'M72 49 H48 L60 60 L48 71 H72',
  })
  sigma.setAttribute('class', 'sm-sigma')
  win.append(sigma)

  // 笑眼：两条向上弯的月牙，比圆弧更像「笑」
  const smile = el('g', { class: 'sm-smile', opacity: 0 })
  smile.append(el('path', {
    'stroke-width': 5, 'stroke-linecap': 'round',
    d: 'M40 62 Q47 54 54 62',
  }))
  smile.append(el('path', {
    'stroke-width': 5, 'stroke-linecap': 'round',
    d: 'M66 62 Q73 54 80 62',
  }))
  win.append(smile)

  // 警示符：落在两眼之间偏下，不与卷盘眼抢位置
  const alertMark = el('g', { class: 'sm-alert-mark', opacity: 0 })
  const alertStem = el('path', { d: 'M60 52 v8', 'stroke-width': 5, 'stroke-linecap': 'round' })
  const alertDot = el('circle', { cx: 60, cy: 66, r: 2.8 })
  alertMark.append(alertStem, alertDot)
  win.append(alertMark)

  body.append(win)
  float.append(body)

  // 思考点
  const dots = el('g', { class: 'sm-dots', opacity: 0 })
  const dotNodes = [
    { cx: 80, cy: 20, r: 3 },
    { cx: 90, cy: 14, r: 3.6 },
    { cx: 101, cy: 20, r: 3 },
  ].map((item) => {
    const node = el('circle', { cx: item.cx, cy: item.cy, r: item.r })
    node.setAttribute('class', 'sm-dot')
    node.dataset.baseY = String(item.cy)
    return node
  })
  dots.append(...dotNodes)
  float.append(dots)

  // 星星
  const starPath = 'M0 -9 L2.6 -2.6 L9 0 L2.6 2.6 L0 9 L-2.6 2.6 L-9 0 L-2.6 -2.6 Z'
  const sparks = el('g', { class: 'sm-sparks', opacity: 0 })
  const sparkNodes = [
    { x: 14, y: 22, r: 1 },
    { x: 104, y: 16, r: 0.9 },
    { x: 118, y: 52, r: 0.8 },
    { x: 6, y: 58, r: 0.85 },
  ].map((item) => {
    const node = el('path', { d: starPath })
    node.setAttribute('class', 'sm-spark')
    node.dataset.scale = String(item.r)
    node.dataset.x = String(item.x)
    node.dataset.y = String(item.y)
    return node
  })
  sparks.append(...sparkNodes)
  float.append(sparks)

  // 手臂最后追加，覆盖在机壳边缘之上
  float.append(armL, armR)

  return {
    svg,
    nodes: {
      glow, shadow, body, eyes, reels, pupilL, pupilR, sigma, smile, alertMark,
      dots, dotNodes, sparks, sparkNodes, armL, armR, antennaBall, key, stem,
    },
  }
}

/**
 * 渲染第 t 秒的一帧。纯函数：同样的 (t, state) 永远得到同样的画面。
 */
export function renderFrame(nodes: MascotNodes, t: number, state: string): void {
  const TAU = Math.PI * 2
  const wave = (period: number): number => Math.sin((t * TAU) / period)

  let bodyY = 0
  let bodyRot = 0
  let sx = 1
  let sy = 1
  let armL = 0
  let armR = 0
  let pupilX = 0
  let pupilY = 0
  let pupilScale = 1
  let eyeScaleY = 1
  let sigmaOpacity = 1
  let sigmaRot = 0
  let sigmaScaleY = 1
  let smileOpacity = 0
  let alertOpacity = 0
  let dotsOpacity = 0
  let sparksOpacity = 0
  let antennaColor = null
  let antennaPulse = 0.7
  let glowColor = null
  let glowOpacity = 0
  let keyY = 0

  // 眨眼：约每 4.6 秒一次
  const blinkPhase = (t % 4.6) / 4.6
  let blink = 1
  if (blinkPhase > 0.9 && blinkPhase < 0.975) {
    const k = (blinkPhase - 0.9) / 0.075
    blink = Math.abs(Math.cos(k * Math.PI))
  }

  switch (state) {
    case 'thinking': {
      bodyY = wave(2.8) * 1.2
      bodyRot = wave(3.3) * 2
      armL = 26 + wave(2.2) * 4
      armR = -14 - wave(3) * 3
      pupilX = wave(1.7) * 1.4
      pupilY = -2.2 + wave(2.1) * 0.5
      sigmaRot = wave(2) * 4
      dotsOpacity = 1
      antennaPulse = 0.5 + 0.5 * (0.5 + 0.5 * wave(1.4))
      eyeScaleY = blink
      break
    }
    case 'typing': {
      const beat = (t * TAU) / 0.42
      const hit = Math.max(0, Math.sin(beat))
      bodyY = -hit * 1.8
      sy = 1 + hit * 0.012
      armL = 16 + Math.sin(beat) * 16
      armR = -16 - Math.sin(beat) * 16
      pupilX = wave(1.1) * 2.8
      pupilY = wave(1.7) * 0.4
      sigmaScaleY = 1 + Math.sin(beat * 2) * 0.07
      keyY = hit * 2.2
      antennaPulse = 0.6 + 0.4 * (0.5 + 0.5 * wave(0.84))
      eyeScaleY = blink
      break
    }
    case 'success': {
      const phase = (t % 1.6) / 1.6
      const jump = Math.pow(Math.sin(phase * Math.PI), 1.2) * 15
      bodyY = -jump
      sy = 1 + jump * 0.01
      sx = 1 - jump * 0.006
      armL = 100 + wave(1.6) * 10
      armR = -100 - wave(1.6) * 10
      eyeScaleY = 0.34
      sigmaOpacity = 0
      smileOpacity = 1
      sparksOpacity = 1
      glowColor = 'var(--sm-success)'
      glowOpacity = 0.18 + 0.16 * (0.5 + 0.5 * wave(1.6))
      antennaPulse = 1
      break
    }
    case 'alert': {
      bodyRot = wave(1.5) * 4.5
      bodyY = Math.abs(wave(2.6)) * 1.6
      armL = 34
      armR = -34
      pupilScale = 1.35
      sigmaOpacity = 0
      alertOpacity = 1
      antennaColor = 'var(--sm-alert)'
      antennaPulse = 0.45 + 0.55 * (0.5 + 0.5 * wave(0.7))
      glowColor = 'var(--sm-alert)'
      glowOpacity = 0.16 + 0.14 * (0.5 + 0.5 * wave(0.7))
      eyeScaleY = blink
      break
    }
    case 'waiting': {
      // 等待审批/等用户：几乎不动，只是偶尔眨一下并轻微呼吸。
      bodyY = wave(4.2) * 0.9
      sy = 1 + wave(4.2) * 0.008
      armL = 4
      armR = -4
      antennaPulse = 0.4 + 0.2 * (0.5 + 0.5 * wave(1.1))
      eyeScaleY = blink
      break
    }
    default: {
      bodyY = wave(3.4) * 2.2
      sy = 1 + wave(3.4) * 0.014
      sx = 1 - wave(3.4) * 0.006
      bodyRot = wave(5.1) * 1.2
      armL = 8 + wave(3.8) * 5
      armR = -8 - wave(3.8) * 5
      pupilX = wave(5.7) * 0.9
      pupilY = wave(4.3) * 0.6
      antennaPulse = 0.55 + 0.45 * (0.5 + 0.5 * wave(2.6))
      eyeScaleY = blink
      break
    }
  }

  // ── 应用到 DOM ──
  nodes.body.setAttribute('transform', tr(0, bodyY, bodyRot, sx, sy))
  nodes.eyes.setAttribute('transform', `translate(60 60) scale(1 ${eyeScaleY}) translate(-60 -60)`)
  nodes.pupilL.setAttribute('cx', String(30 + pupilX))
  nodes.pupilL.setAttribute('cy', String(60 + pupilY))
  nodes.pupilL.setAttribute('r', String(2.8 * pupilScale))
  nodes.pupilR.setAttribute('cx', String(90 + pupilX))
  nodes.pupilR.setAttribute('cy', String(60 + pupilY))
  nodes.pupilR.setAttribute('r', String(2.8 * pupilScale))
  nodes.sigma.setAttribute('opacity', String(sigmaOpacity))
  nodes.sigma.setAttribute('transform', tr(0, 0, sigmaRot, 1, sigmaScaleY))
  nodes.smile.setAttribute('opacity', String(smileOpacity))
  nodes.alertMark.setAttribute('opacity', String(alertOpacity))
  nodes.dots.setAttribute('opacity', String(dotsOpacity))
  nodes.sparks.setAttribute('opacity', String(sparksOpacity))
  nodes.antennaBall.setAttribute('fill', antennaColor ?? 'var(--sm-brand)')
  nodes.antennaBall.setAttribute('opacity', String(antennaPulse))
  nodes.glow.setAttribute('fill', glowColor ?? 'var(--sm-brand)')
  nodes.glow.setAttribute('opacity', String(glowOpacity))
  nodes.key.setAttribute('transform', `translate(0 ${keyY})`)
  nodes.armL.setAttribute('transform', `rotate(${armL} 2 52)`)
  nodes.armR.setAttribute('transform', `rotate(${armR} 118 52)`)

  // 影子随高度收缩、变淡
  const height = Math.abs(bodyY)
  nodes.shadow.setAttribute('rx', String(Math.max(8, 32 - height * 0.55)))
  nodes.shadow.setAttribute('opacity', String(Math.max(0.08, 0.35 - height * 0.012)))

  // 思考点：依次点亮并上浮
  nodes.dotNodes.forEach((dot: SVGElement, index: number) => {
    const phase = (t * 1.6 + index * 0.33) % 1
    dot.setAttribute('opacity', String(dotsOpacity * (0.22 + 0.78 * phase)))
    dot.setAttribute('cy', String(Number(dot.dataset.baseY) - phase * 2))
  })

  // 星星：依次迸发并缩放
  nodes.sparkNodes.forEach((spark: SVGElement, index: number) => {
    const phase = (t * 0.9 + index * 0.25) % 1
    const scale = phase < 0.4 ? phase / 0.4 : 1 - (phase - 0.4) / 0.6
    const base = Number(spark.dataset.scale)
    const x = Number(spark.dataset.x)
    const y = Number(spark.dataset.y)
    const s = base * (0.35 + scale * 0.9)
    spark.setAttribute('opacity', String(sparksOpacity * Math.max(0, scale)))
    spark.setAttribute('transform', `translate(${x} ${y}) scale(${s}) translate(${-x} ${-y})`)
  })

}

/**
 * 创建一个会动的吉祥物实例。
 *
 * @param {HTMLElement} target 容器
 * @param {{ state?: string, autoPlay?: boolean, width?: number }} options
 */
export interface MascotOptions {
  state?: string
  /** 默认 true；录帧时传 false，改为逐帧 render(t)。 */
  autoPlay?: boolean
  /** 固定宽度（px）；不传则由容器决定。 */
  width?: number
}

/** 内部控制器：含动画循环用的可变字段。 */
interface MascotControllerInternal {
  state: string
  playing: boolean
  rafId: number | null
  startTime: number
  pausedAt: number
  /** SVG 根节点：外部要挂载、改尺寸或取尺寸时用。 */
  svg: SVGElement
  /** 承载 SVG 的容器（已带 sm-root 类）。 */
  host: HTMLElement
  play(): MascotControllerInternal
  pause(): MascotControllerInternal
  setState(state: string): MascotControllerInternal
  /** 渲染指定秒数的单帧。 */
  render(t: number): MascotControllerInternal
  destroy(): void
}

export interface MascotController {
  state: string
  playing: boolean
  svg: SVGElement
  host: HTMLElement
  play(): MascotController
  pause(): MascotController
  setState(state: string): MascotController
  render(t: number): MascotController
  destroy(): void
}

export function createMascot(target: HTMLElement | string, options: MascotOptions = {}): MascotController {
  const host = typeof target === 'string' ? document.querySelector<HTMLElement>(target) : target
  if (!host) throw new Error('吉祥物容器不存在')

  // 样式只注入一次
  if (!document.getElementById('sm-style')) {
    const style = document.createElement('style')
    style.id = 'sm-style'
    style.textContent = MASCOT_CSS
    document.head.append(style)
  }

  host.classList.add('sm-root')
  const { svg, nodes } = buildMascotSvg()
  host.append(svg)

  const controller: MascotControllerInternal = {
    state: options.state ?? 'idle',
    playing: false,
    rafId: null,
    startTime: 0,
    pausedAt: 0,
    /** SVG 根节点：外部要挂载、改尺寸或取尺寸时用。 */
    svg,
    /** 承载 SVG 的容器（已带上 sm-root 类）。 */
    host,
    play() { return controller },
    pause() { return controller },
    setState(state: string) { controller.state = state; return controller },
    render(t: number) { draw(t); return controller },
    destroy() { controller.pause(); svg.remove(); host.classList.remove('sm-root') },
  }

  const width = options.width
  if (width) {
    host.style.width = `${width}px`
    svg.setAttribute('width', String(width))
  }

  const draw = (t: number): void => {
    renderFrame(nodes, t, controller.state)
  }

  const tick = (now: number): void => {
    if (controller.startTime === 0) controller.startTime = now
    const t = (now - controller.startTime) / 1000 + controller.pausedAt
    draw(t)
    controller.rafId = requestAnimationFrame(tick)
  }

  controller.play = () => {
    if (controller.playing) return controller
    controller.playing = true
    controller.startTime = 0
    controller.rafId = requestAnimationFrame(tick)
    return controller
  }

  controller.pause = () => {
    if (!controller.playing) return controller
    controller.playing = false
    if (controller.rafId !== null) cancelAnimationFrame(controller.rafId)
    controller.rafId = null
    return controller
  }

  controller.setState = (state: string) => {
    if (!MASCOT_STATES.includes(state)) throw new Error(`未知状态: ${state}`)
    controller.state = state
    return controller
  }

  /** 渲染指定秒数的单帧（录帧 / 导出精灵图用）。 */
  controller.render = (t: number) => {
    draw(t)
    return controller
  }

  controller.destroy = () => {
    controller.pause()
    svg.remove()
    host.classList.remove('sm-root')
  }

  draw(0)
  if (options.autoPlay !== false) controller.play()
  return controller
}

export default createMascot

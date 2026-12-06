import {
  BRAND_META,
  MONO,
  NEURAL_PALETTE,
  SANS,
  TAU,
  clamp,
  isAskStatus,
  mixHex,
  neuralStatusText,
  prng,
  rgba,
  statusColor,
  type NeuralNode,
  type Sprite,
} from './types'

const spriteCache = new Map<string, Sprite>()
const labelSpriteCache = new Map<string, Sprite>()
let measureCtx: CanvasRenderingContext2D | null = null

function getMeasureCtx(): CanvasRenderingContext2D {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')!
  return measureCtx
}

export function measure(text: string, font: string): number {
  const m = getMeasureCtx()
  m.font = font
  return m.measureText(text).width
}

export function fitText(text: string, font: string, maxW: number): string {
  const m = getMeasureCtx()
  m.font = font
  if (m.measureText(text).width <= maxW) return text
  let lo = 0, hi = text.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (m.measureText(`${text.slice(0, mid)}…`).width <= maxW) lo = mid
    else hi = mid - 1
  }
  return `${text.slice(0, lo).trimEnd()}…`
}

export function roundRectPath(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath()
  g.moveTo(x + r, y)
  g.arcTo(x + w, y, x + w, y + h, r)
  g.arcTo(x + w, y + h, x, y + h, r)
  g.arcTo(x, y + h, x, y, r)
  g.arcTo(x, y, x + w, y, r)
  g.closePath()
}

export function offscreenSprite(key: string, w: number, h: number, dpr: number, paint: (g: CanvasRenderingContext2D, w: number, h: number) => void): Sprite {
  const fullKey = `${key}|${dpr}`
  const cached = spriteCache.get(fullKey)
  if (cached) return cached
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.ceil(w * dpr))
  c.height = Math.max(1, Math.ceil(h * dpr))
  const g = c.getContext('2d')!
  g.scale(c.width / w, c.height / h)
  paint(g, w, h)
  const out = { c, w, h }
  if (spriteCache.size > 400) spriteCache.clear()
  spriteCache.set(fullKey, out)
  return out
}

export function glowS(color: string, dpr: number): Sprite {
  const sprite = offscreenSprite(`g:${color}`, 128, 128, dpr, (g, s) => {
    const r = s / 2
    const gr = g.createRadialGradient(r, r, 0, r, r, r)
    gr.addColorStop(0, rgba(mixHex(color, '#ffffff', 0.45), 0.85))
    gr.addColorStop(0.1, rgba(color, 0.45))
    gr.addColorStop(0.28, rgba(color, 0.14))
    gr.addColorStop(0.58, rgba(color, 0.035))
    gr.addColorStop(1, rgba(color, 0))
    g.fillStyle = gr
    g.fillRect(0, 0, s, s)
  })
  softSprites.add(sprite)
  return sprite
}

export function pinS(color: string, dpr: number): Sprite {
  return offscreenSprite(`p:${color}`, 20, 20, dpr, (g, s) => {
    const r = s / 2
    const gr = g.createRadialGradient(r, r, 0, r, r, r)
    gr.addColorStop(0, rgba('#ffffff', 1))
    gr.addColorStop(0.16, rgba(mixHex(color, '#ffffff', 0.55), 0.95))
    gr.addColorStop(0.32, rgba(color, 0.48))
    gr.addColorStop(0.6, rgba(color, 0.08))
    gr.addColorStop(1, rgba(color, 0))
    g.fillStyle = gr
    g.fillRect(0, 0, s, s)
  })
}

export function rayS(color: string, dpr: number): Sprite {
  return offscreenSprite(`ray:${color}`, 220, 220, dpr, (g, s) => {
    const c = s / 2, R = prng(42)
    g.lineCap = 'round'
    for (let i = 0; i < 36; i++) {
      const ang = (i / 36) * TAU + (R() - 0.5) * 0.09
      const maj = i % 3 === 0
      const len = c * (maj ? 0.78 + R() * 0.2 : 0.42 + R() * 0.32)
      const dx = Math.cos(ang), dy = Math.sin(ang)
      const gr = g.createLinearGradient(c, c, c + dx * len, c + dy * len)
      gr.addColorStop(0, rgba('#fff7df', maj ? 0.88 : 0.52))
      gr.addColorStop(0.35, rgba(color, maj ? 0.38 : 0.18))
      gr.addColorStop(1, rgba(color, 0))
      g.strokeStyle = gr
      g.lineWidth = maj ? 1.15 : 0.7
      g.beginPath()
      g.moveTo(c, c)
      g.lineTo(c + dx * len, c + dy * len)
      g.stroke()
    }
  })
}

export function labelSprite(n: NeuralNode, narrow: boolean, dpr: number): Sprite {
  const ask = isAskStatus(n.status)
  const lead = n.kind === 'lead'
  const statusStr = neuralStatusText(n)
  const key = `${n.id}|${n.name}|${n.brand}|${n.status}|${statusStr}|${narrow}|${dpr}`
  const cached = labelSpriteCache.get(key)
  if (cached) return cached

  const bMeta = BRAND_META[n.brand]
  const col = n.kind === 'dust'
    ? (n.status === 'failed' ? NEURAL_PALETTE.fail : n.brand !== 'generic' ? bMeta.primary : NEURAL_PALETTE.settle)
    : lead
    ? bMeta.primary
    : statusColor(n.status)
  const fName = `600 ${narrow ? 10.5 : 11}px ${SANS}`
  const fStat = `600 ${narrow ? 7.5 : 8.5}px ${MONO}`
  const maxW = lead ? (narrow ? 160 : 220) : narrow ? 116 : 168

  const name = fitText(n.name, fName, maxW)
  const brandTag = n.brand !== 'generic' ? `${bMeta.shortLabel} · ` : ''
  const prefix = lead ? `◆ ${brandTag}` : ask ? '▲ ' : n.status === 'failed' ? '× ' : `● ${brandTag}`
  const st = (prefix + statusStr).toUpperCase()
  const nw = measure(name, fName)
  const sw = measure(st, fStat)
  const stW = ask ? sw + 14 : sw
  const w = Math.ceil(Math.max(nw, stW)) + 16
  const h = ask ? 39 : 34

  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.ceil(w * dpr))
  c.height = Math.max(1, Math.ceil(h * dpr))
  const g = c.getContext('2d')!
  g.scale(c.width / w, c.height / h)
  g.textBaseline = 'alphabetic'

  g.fillStyle = 'rgba(12, 14, 13, 0.93)'
  roundRectPath(g, 0.5, 0.5, w - 1, h - 1, 4)
  g.fill()
  g.strokeStyle = rgba(col, ask ? 0.8 : 0.48)
  g.lineWidth = 1
  g.stroke()

  g.fillStyle = rgba(col, ask ? 0.95 : 0.72)
  roundRectPath(g, 1.5, 4, 2, h - 8, 1)
  g.fill()

  g.font = fName
  g.textAlign = 'left'
  g.fillStyle = NEURAL_PALETTE.ivory
  g.fillText(name, 8, 14)

  g.font = fStat
  if (ask) {
    const py = 19, ph = 15, pw = Math.ceil(sw + 10)
    g.fillStyle = NEURAL_PALETTE.ask
    roundRectPath(g, 8, py, pw, ph, 3)
    g.fill()
    g.fillStyle = '#171105'
    g.fillText(st, 13, py + 10.5)
  } else {
    g.fillStyle = mixHex(col, '#ffffff', 0.18)
    g.fillText(st, 8, 27)
  }

  const out = { c, w, h }
  if (labelSpriteCache.size > 500) labelSpriteCache.clear()
  labelSpriteCache.set(key, out)
  return out
}

/** Wide soft glow sprites; a keyline pass defers them so they never cast a dark silhouette. */
const softSprites = new WeakSet<Sprite>()
export interface DeferredBlit { s: Sprite; x: number; y: number; size: number; alpha: number; transform: DOMMatrix; op: GlobalCompositeOperation }
let deferredSoft: DeferredBlit[] | null = null
/** While a list is set, soft glow blits are recorded into it instead of painted. Pass null to stop. */
export function deferSoftBlits(list: DeferredBlit[] | null): void { deferredSoft = list }
/** Paint recorded soft glows with the transform and blend they were issued with. */
export function replayDeferredBlits(ctx: CanvasRenderingContext2D, list: readonly DeferredBlit[]): void {
  ctx.save()
  for (const b of list) {
    ctx.setTransform(b.transform)
    ctx.globalCompositeOperation = b.op
    ctx.globalAlpha = b.alpha
    ctx.drawImage(b.s.c, b.x - b.size / 2, b.y - b.size / 2, b.size, b.size)
  }
  ctx.restore()
}

export function blit(ctx: CanvasRenderingContext2D, s: Sprite, x: number, y: number, size: number, alpha: number): void {
  if (alpha <= 0.003) return
  if (deferredSoft && softSprites.has(s)) {
    deferredSoft.push({ s, x, y, size, alpha: clamp(alpha, 0, 1), transform: ctx.getTransform(), op: ctx.globalCompositeOperation })
    return
  }
  ctx.globalAlpha = clamp(alpha, 0, 1)
  ctx.drawImage(s.c, x - size / 2, y - size / 2, size, size)
}

/** Paint static obsidian backdrop, micro-dot matrix, reticle and faint orbit guides onto an OFFSCREEN canvas. */
export function paintNeuralBackdrop(
  g: CanvasRenderingContext2D,
  width: number,
  height: number,
  cx: number,
  cy: number,
  shellR: number,
  _rx: number,
  _ry: number,
  _solo: boolean,
  _hasSubLeads: boolean,
  _narrow: boolean,
  leadBrandColor: string = NEURAL_PALETTE.lead,
): void {
  const M = Math.max(width, height)
  const bg = g.createLinearGradient(0, 0, 0, height)
  bg.addColorStop(0, NEURAL_PALETTE.bgTop)
  bg.addColorStop(0.55, NEURAL_PALETTE.bgMid)
  bg.addColorStop(1, NEURAL_PALETTE.bgBot)
  g.fillStyle = bg
  g.fillRect(0, 0, width, height)

  const auraRad = Math.max(shellR * 2.15, 110)
  const aura = g.createRadialGradient(cx, cy, 4, cx, cy, auraRad)
  aura.addColorStop(0, rgba(leadBrandColor, 0.08))
  aura.addColorStop(0.55, rgba(leadBrandColor, 0.02))
  aura.addColorStop(1, 'rgba(0,0,0,0)')
  g.fillStyle = aura
  g.beginPath()
  g.arc(cx, cy, auraRad, 0, TAU)
  g.fill()

  const step = 24
  for (let y = 18; y < height - 10; y += step) {
    for (let x = 18; x < width - 10; x += step) {
      const d = Math.hypot((x - cx) / Math.max(1, width * 0.55), (y - cy) / Math.max(1, height * 0.55))
      const a = Math.max(0, 0.036 * (1 - d * 0.55))
      if (a <= 0.005) continue
      g.fillStyle = rgba('#ebe0c6', a)
      g.fillRect(x, y, 1, 1)
    }
  }

  // Faint centered reticle & cross-axis lines (3D tilted orbital rings are rendered dynamically per hemisphere)
  g.strokeStyle = rgba('#ebe0c6', 0.045)
  g.lineWidth = 0.8
  g.beginPath()
  g.arc(cx, cy, shellR * 1.15, 0, TAU)
  g.stroke()

  const axLen = shellR * 1.32
  const hxGr = g.createLinearGradient(cx - axLen, cy, cx + axLen, cy)
  hxGr.addColorStop(0, rgba('#ebe0c6', 0))
  hxGr.addColorStop(0.5, rgba('#ebe0c6', 0.07))
  hxGr.addColorStop(1, rgba('#ebe0c6', 0))
  g.strokeStyle = hxGr
  g.beginPath()
  g.moveTo(cx - axLen, cy)
  g.lineTo(cx + axLen, cy)
  g.stroke()

  const vyGr = g.createLinearGradient(cx, cy - axLen, cx, cy + axLen)
  vyGr.addColorStop(0, rgba('#ebe0c6', 0))
  vyGr.addColorStop(0.5, rgba('#ebe0c6', 0.07))
  vyGr.addColorStop(1, rgba('#ebe0c6', 0))
  g.strokeStyle = vyGr
  g.beginPath()
  g.moveTo(cx, cy - axLen)
  g.lineTo(cx, cy + axLen)
  g.stroke()

  const vg = g.createRadialGradient(cx, cy, M * 0.26, cx, cy, M * 0.82)
  vg.addColorStop(0, 'rgba(0,0,0,0)')
  vg.addColorStop(1, 'rgba(4,5,4,0.56)')
  g.fillStyle = vg
  g.fillRect(0, 0, width, height)
}

export function clearNeuralSpriteCaches(): void {
  spriteCache.clear()
  labelSpriteCache.clear()
  measureCtx = null
}

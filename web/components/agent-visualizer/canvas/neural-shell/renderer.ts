import { lineage, updateNeuralOrbits } from './model'
import { blit, glowS, labelSprite, pinS, rayS, roundRectPath } from './sprites'
import {
  BRAND_META,
  NEURAL_PALETTE,
  STILL_T,
  TAU,
  clamp,
  easeIO,
  hash01,
  isAskStatus,
  isMovingStatus,
  mixHex,
  orbitPoint3D,
  rgba,
  statusColor,
  type LeadTransition,
  type NeuralBrand,
  type NeuralLink,
  type NeuralModel,
  type NeuralMotion,
  type NeuralNode,
  type NeuralRenderState,
  type NeuralShellGeometry,
  type NeuralShellMote,
  type PlacedPill,
} from './types'

const GHOST_VERT_COUNT = 28
const GHOST_GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
const GHOST_SHELL_VERTS = Array.from({ length: GHOST_VERT_COUNT }, (_, i) => {
  const y = 1 - ((i + 0.5) / GHOST_VERT_COUNT) * 2
  const r = Math.sqrt(Math.max(0, 1 - y * y))
  const theta = i * GHOST_GOLDEN_ANGLE
  return {
    ux: Math.cos(theta) * r,
    uy: y,
    uz: Math.sin(theta) * r,
    ph: hash01(`ghost-${i}`) * TAU,
  }
})
const GHOST_SHELL_EDGES: [number, number][] = (() => {
  const seen = new Set<string>()
  const edges: [number, number][] = []
  for (let i = 0; i < GHOST_SHELL_VERTS.length; i++) {
    const a = GHOST_SHELL_VERTS[i]
    const cand: { j: number; d2: number }[] = []
    for (let j = 0; j < GHOST_SHELL_VERTS.length; j++) {
      if (i === j) continue
      const b = GHOST_SHELL_VERTS[j]
      const dx = a.ux - b.ux, dy = a.uy - b.uy, dz = a.uz - b.uz
      const d2 = dx * dx + dy * dy + dz * dz
      if (d2 <= 0.72) cand.push({ j, d2 })
    }
    cand.sort((u, v) => u.d2 - v.d2)
    for (let m = 0; m < Math.min(3, cand.length); m++) {
      const j = cand[m].j
      const key = i < j ? `${i}-${j}` : `${j}-${i}`
      if (seen.has(key)) continue
      seen.add(key)
      edges.push([i, j])
    }
  }
  return edges
})()
const GHOST_PX = new Float64Array(GHOST_VERT_COUNT)
const GHOST_PY = new Float64Array(GHOST_VERT_COUNT)
const GHOST_PZ = new Float64Array(GHOST_VERT_COUNT)
const GHOST_W = new Float64Array(GHOST_VERT_COUNT)

export function drawLatticeShard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  rot: number,
  color: string,
  alpha: number,
  dpr: number,
  closedTri = true,
): void {
  const x0 = x + Math.cos(rot) * size
  const y0 = y + Math.sin(rot) * size
  const x1 = x + Math.cos(rot + 2.15) * (size * 0.88)
  const y1 = y + Math.sin(rot + 2.15) * (size * 0.88)
  const x2 = x + Math.cos(rot + 4.35) * (size * 0.78)
  const y2 = y + Math.sin(rot + 4.35) * (size * 0.78)

  ctx.globalCompositeOperation = 'lighter'
  ctx.lineCap = 'round'
  ctx.strokeStyle = mixHex(color, '#ffffff', 0.25)
  ctx.lineWidth = 0.75
  ctx.globalAlpha = clamp(alpha * 0.72, 0, 1)
  ctx.beginPath()
  ctx.moveTo(x0, y0)
  ctx.lineTo(x1, y1)
  ctx.lineTo(x2, y2)
  if (closedTri) ctx.closePath()
  ctx.stroke()

  const glintSz = size * 1.45
  const glintAlpha = clamp(alpha * 0.88, 0, 1)
  blit(ctx, pinS(color, dpr), x0, y0, glintSz, glintAlpha)
  blit(ctx, pinS(color, dpr), x1, y1, glintSz * 0.85, glintAlpha * 0.85)
  if (closedTri) blit(ctx, pinS(color, dpr), x2, y2, glintSz * 0.75, glintAlpha * 0.75)
}

export function projectShell(state: NeuralRenderState, T: number, live: boolean): void {
  const { cx, cy, model: { shell }, viewTiltX, viewTiltY } = state
  const ry = -(live ? T * 0.32 : STILL_T * 0.08) + viewTiltY
  const rx = 0.32 + (live ? Math.sin(T * 0.42) * 0.24 : 0) + viewTiltX
  const rz = -0.16 + (live ? Math.cos(T * 0.31) * 0.14 : 0)
  const cyR = Math.cos(ry), syR = Math.sin(ry)
  const cxR = Math.cos(rx), sxR = Math.sin(rx)
  const czR = Math.cos(rz), szR = Math.sin(rz)

  for (const v of shell.verts) {
    const wave = live
      ? 1 + Math.sin(T * (1.8 + (v.order % 5) * 0.45) + v.ph * 2.1) * 0.065 + Math.cos(T * 3.1 + v.ux * 4.5 + v.uy * 3.2) * 0.035
      : 1
    const vx = v.vx * wave, vy = v.vy * wave, vz = v.vz * wave
    const x1 = vx * cyR + vz * syR
    const z1 = -vx * syR + vz * cyR
    const y2 = vy * cxR - z1 * sxR
    const z2 = vy * sxR + z1 * cxR
    const x3 = x1 * czR - y2 * szR
    const y3 = x1 * szR + y2 * czR
    const normZ = z2 / Math.max(1, shell.r)
    const persp = 1 / (1 - clamp(normZ, -1.2, 1.2) * 0.24)
    v.x = cx + x3 * persp
    v.y = cy + y3 * persp
    v.z = normZ
  }

  const pull = state.tidalPull
  if (pull && pull.strength > 0) {
    const rSafe = Math.max(1, shell.r)
    for (const v of shell.verts) {
      const rxVec = v.x - cx
      const ryVec = v.y - cy
      const along = (rxVec * pull.ux + ryVec * pull.uy) / rSafe
      if (along <= 0) continue
      const t = clamp(along, 0, 1.35)
      const pulse = live ? 1 + 0.12 * Math.sin(T * 2.1 + v.ph * 1.7) : 1
      const stretch = Math.pow(t, 1.9) * rSafe * 0.5 * pull.strength * pulse
      const pinch = clamp(Math.pow(t, 1.7) * 0.28 * pull.strength, 0, 0.38)
      const perp = -rxVec * pull.uy + ryVec * pull.ux
      v.x += pull.ux * stretch + pull.uy * perp * pinch
      v.y += pull.uy * stretch - pull.ux * perp * pinch
    }
  }
}

function projectMotePoint(
  cx: number,
  cy: number,
  shellR: number,
  m: NeuralShellMote,
  ang: number,
): [number, number, number] {
  const rad = shellR * m.rF
  const px = rad * Math.cos(ang), pz = rad * Math.sin(ang)
  const cyR = Math.cos(m.tiltY), syR = Math.sin(m.tiltY)
  const cxR = Math.cos(m.tiltX), sxR = Math.sin(m.tiltX)
  const czR = Math.cos(m.tiltZ), szR = Math.sin(m.tiltZ)
  const x1 = px * cyR + pz * syR
  const z1 = -px * syR + pz * cyR
  const y2 = -z1 * sxR
  const z2 = z1 * cxR
  const x3 = x1 * czR - y2 * szR
  const y3 = x1 * szR + y2 * czR
  const persp = 1 + z2 / Math.max(1, shellR * 5.5)
  return [cx + x3 * persp, cy + y3 * persp, z2 / Math.max(1, shellR)]
}

function traceRegularPolygon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  sides: number,
  rot = 0,
): void {
  ctx.beginPath()
  for (let i = 0; i < sides; i++) {
    const a = rot + (i * TAU) / sides
    const px = cx + Math.cos(a) * r
    const py = cy + Math.sin(a) * r
    if (i === 0) ctx.moveTo(px, py)
    else ctx.lineTo(px, py)
  }
  ctx.closePath()
}

function traceAstroid(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  cuspRatio = 0.24,
  rot = 0,
): void {
  const cuspR = r * cuspRatio
  ctx.beginPath()
  for (let i = 0; i < 4; i++) {
    const a0 = rot + (i * TAU) / 4
    const aMid = a0 + Math.PI / 4
    const a1 = rot + ((i + 1) * TAU) / 4
    const x0 = cx + Math.cos(a0) * r, y0 = cy + Math.sin(a0) * r
    const mx = cx + Math.cos(aMid) * cuspR, my = cy + Math.sin(aMid) * cuspR
    const x1 = cx + Math.cos(a1) * r, y1 = cy + Math.sin(a1) * r
    if (i === 0) ctx.moveTo(x0, y0)
    ctx.quadraticCurveTo(mx, my, x1, y1)
  }
  ctx.closePath()
}

function drawShellGyroRings(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  shell: NeuralShellGeometry,
  T: number,
  live: boolean,
  shellDim: number,
): void {
  const { brand, r } = shell
  const meta = BRAND_META[brand]

  if (brand === 'codex') {
    const rings = [
      [0.98, 0.14, 0.14, meta.primary, false],
      [1.05, -0.19, 0.11, meta.secondary, true],
      [1.11, 0.25, 0.085, NEURAL_PALETTE.run, false],
    ] as const
    for (const [radF, spin, alpha, col, dashed] of rings) {
      const breath = live ? 1 + 0.03 * Math.sin(T * 1.5 + radF * 6) : 1
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(live ? T * spin : 0.25 * radF)
      ctx.scale(1, 0.54)
      ctx.strokeStyle = col
      ctx.lineWidth = 0.72
      if (dashed) ctx.setLineDash([4, 5])
      ctx.globalAlpha = alpha * shellDim
      traceRegularPolygon(ctx, 0, 0, r * radF * breath, 6, 0)
      ctx.stroke()
      if (dashed) ctx.setLineDash([])
      ctx.restore()
    }
    return
  }

  if (brand === 'gemini') {
    const rings = [
      [1.02, 0.2, 0.14, meta.primary, 0.58],
      [1.08, -0.26, 0.11, meta.secondary, 0.62],
    ] as const
    for (const [radF, spin, alpha, col, cusp] of rings) {
      const breath = live ? 1 + 0.035 * Math.sin(T * 1.6 + radF * 5) : 1
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(live ? T * spin : 0.35)
      ctx.strokeStyle = col
      ctx.lineWidth = 0.72
      ctx.globalAlpha = alpha * shellDim
      traceAstroid(ctx, 0, 0, r * radF * breath, cusp, 0)
      ctx.stroke()
      ctx.restore()
    }
    return
  }

  if (brand === 'grok') {
    const saturn = [
      [-0.74, 0.27, 1.07, 0.2, 0.18, meta.primary, false],
      [-0.78, 0.35, 1.15, 0.12, -0.14, meta.secondary, true],
      [0.42, 0.34, 0.96, 0.08, 0.26, meta.primary, false],
    ] as const
    for (const [tilt, sq, radF, alpha, spin, col, dashed] of saturn) {
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(tilt + (live ? T * spin * 0.25 : 0))
      ctx.scale(1, sq)
      ctx.strokeStyle = col
      ctx.lineWidth = dashed ? 0.8 : 1.05
      if (dashed) ctx.setLineDash([5, 5])
      ctx.globalAlpha = alpha * shellDim
      ctx.beginPath()
      ctx.arc(0, 0, r * radF, 0, TAU)
      ctx.stroke()
      if (dashed) ctx.setLineDash([])
      ctx.restore()
    }
    return
  }

  if (brand === 'copilot') {
    const visors = [
      [0.08, 0.25, 1.04, 0.14, 0.16, meta.primary],
      [-0.08, 0.34, 1.1, 0.1, -0.18, meta.secondary],
    ] as const
    for (const [tilt, sq, radF, alpha, spin, col] of visors) {
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(tilt + (live ? Math.sin(T * spin) * 0.08 : 0))
      ctx.scale(1, sq)
      ctx.strokeStyle = col
      ctx.lineWidth = 0.85
      ctx.globalAlpha = alpha * shellDim
      ctx.beginPath()
      ctx.arc(0, 0, r * radF, 0, TAU)
      ctx.stroke()
      ctx.restore()
    }
    return
  }

  if (brand === 'cursor') {
    for (const [radF, spin, col, alpha] of [
      [1.0, 0.18, meta.primary, 0.14],
      [1.08, -0.22, meta.secondary, 0.1],
    ] as const) {
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(live ? T * spin : 0.3)
      ctx.strokeStyle = col
      ctx.lineWidth = 0.72
      ctx.globalAlpha = alpha * shellDim
      traceRegularPolygon(ctx, 0, 0, r * radF, 6, Math.PI / 6)
      ctx.stroke()
      for (let i = 0; i < 3; i++) {
        const a = Math.PI / 6 + (i * TAU) / 3
        ctx.beginPath()
        ctx.moveTo(0, 0)
        ctx.lineTo(Math.cos(a) * r * radF, Math.sin(a) * r * radF)
        ctx.stroke()
      }
      ctx.restore()
    }
    return
  }

  const gyros = [
    [-0.25, 0.36, 0.12, 0.22, 0.98, false],
    [0.52, 0.42, 0.09, -0.31, 1.04, true],
    [1.28, 0.32, 0.085, 0.41, 0.94, false],
    [-0.95, 0.39, 0.075, -0.19, 1.07, true],
  ] as const
  for (const [tilt, sq, alpha, spin, radF, dashed] of gyros) {
    const breath = live ? 1 + 0.04 * Math.sin(T * 1.4 + tilt * 3) : 1
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(tilt + (live ? T * spin : 0))
    ctx.scale(1, sq)
    ctx.strokeStyle = dashed ? mixHex(meta.secondary, NEURAL_PALETTE.run, 0.35) : meta.secondary
    ctx.lineWidth = 0.65
    if (dashed) ctx.setLineDash([4, 6])
    ctx.globalAlpha = alpha * shellDim
    ctx.beginPath()
    ctx.arc(0, 0, r * radF * breath, 0, TAU)
    ctx.stroke()
    if (dashed) ctx.setLineDash([])
    ctx.restore()
  }
}

/** Paint the Lead's brand-specific center silhouette (shared between full Lead core, mini Overview cards, and Orb). */
export function drawBrandLeadMark(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  k: number,
  brand: NeuralBrand,
  statusCol: string,
  T: number,
  live: boolean,
  leadDim: number,
  outerDecor: boolean,
): void {
  const { primary, secondary } = BRAND_META[brand]

  ctx.globalCompositeOperation = 'lighter'
  ctx.save()
  ctx.translate(cx, cy)

  if (brand === 'claude') {
    ctx.save()
    ctx.rotate(live ? T * 0.24 : 0.2)
    ctx.lineCap = 'round'
    for (let i = 0; i < 8; i++) {
      const a = (i * TAU) / 8 + (i % 2 === 1 ? 0.08 : 0)
      const maj = i % 2 === 0
      const r0 = (maj ? 3.2 : 2.6) * k
      const r1 = (maj ? 12.6 : 7.4) * k
      ctx.strokeStyle = maj ? secondary : primary
      ctx.lineWidth = (maj ? 1.55 : 1.05) * k
      ctx.globalAlpha = (maj ? 0.92 : 0.72) * leadDim
      ctx.beginPath()
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0)
      ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1)
      ctx.stroke()
    }
    ctx.restore()
  } else if (brand === 'codex') {
    ctx.save()
    ctx.rotate(live ? T * 0.2 : 0.15)
    ctx.strokeStyle = primary
    ctx.lineWidth = 1.25 * k
    ctx.globalAlpha = 0.88 * leadDim
    traceRegularPolygon(ctx, 0, 0, 11 * k, 6, 0)
    ctx.stroke()
    ctx.strokeStyle = secondary
    ctx.lineWidth = 1.05 * k
    ctx.globalAlpha = 0.82 * leadDim
    for (let i = 0; i < 6; i++) {
      const a0 = (i * TAU) / 6
      const a1 = a0 + (TAU / 6) * 2
      ctx.beginPath()
      ctx.moveTo(Math.cos(a0) * 9.8 * k, Math.sin(a0) * 9.8 * k)
      ctx.lineTo(Math.cos(a1) * 4.4 * k, Math.sin(a1) * 4.4 * k)
      ctx.stroke()
    }
    ctx.restore()
  } else if (brand === 'gemini') {
    ctx.save()
    ctx.rotate(live ? Math.sin(T * 0.7) * 0.12 : 0)
    ctx.strokeStyle = primary
    ctx.fillStyle = rgba(primary, 0.18 * leadDim)
    ctx.lineWidth = 1.35 * k
    ctx.globalAlpha = 0.92 * leadDim
    traceAstroid(ctx, 0, 0, 14 * k, 0.24, 0)
    ctx.fill()
    ctx.stroke()
    ctx.strokeStyle = secondary
    ctx.lineWidth = 0.95 * k
    ctx.globalAlpha = 0.78 * leadDim
    traceAstroid(ctx, 0, 0, 8.2 * k, 0.28, Math.PI / 4)
    ctx.stroke()
    ctx.restore()
  } else if (brand === 'grok') {
    ctx.save()
    const gRot = live ? T * 0.22 : 0
    ctx.rotate(gRot)
    ctx.strokeStyle = primary
    ctx.lineWidth = 1.35 * k
    ctx.globalAlpha = 0.88 * leadDim
    ctx.beginPath()
    ctx.arc(0, 0, 9.6 * k, -0.35, Math.PI * 0.85)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(0, 0, 9.6 * k, Math.PI * 1.12, Math.PI * 1.56)
    ctx.stroke()
    ctx.strokeStyle = secondary
    ctx.lineWidth = 1.65 * k
    ctx.lineCap = 'round'
    ctx.globalAlpha = 0.94 * leadDim
    ctx.beginPath()
    ctx.moveTo(-12.5 * k, 10.5 * k)
    ctx.lineTo(13.5 * k, -11.5 * k)
    ctx.stroke()
    ctx.restore()
  } else if (brand === 'copilot') {
    ctx.strokeStyle = primary
    ctx.fillStyle = rgba(primary, 0.14 * leadDim)
    ctx.lineWidth = 1.25 * k
    ctx.globalAlpha = 0.9 * leadDim
    roundRectPath(ctx, -11.5 * k, -6.2 * k, 23 * k, 12.4 * k, 6 * k)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = secondary
    ctx.globalAlpha = 0.96 * leadDim
    for (const sx of [-4.2 * k, 4.2 * k]) {
      ctx.beginPath()
      ctx.arc(sx, 0, 2.0 * k, 0, TAU)
      ctx.fill()
    }
  } else if (brand === 'cursor') {
    ctx.save()
    ctx.rotate(live ? T * 0.18 : 0.22)
    ctx.strokeStyle = primary
    ctx.lineWidth = 1.15 * k
    ctx.globalAlpha = 0.84 * leadDim
    traceRegularPolygon(ctx, 0, 0, 11.4 * k, 6, Math.PI / 6)
    ctx.stroke()
    ctx.strokeStyle = secondary
    ctx.lineWidth = 0.9 * k
    ctx.globalAlpha = 0.65 * leadDim
    for (let i = 0; i < 3; i++) {
      const a = Math.PI / 6 + (i * TAU) / 3
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(Math.cos(a) * 11.2 * k, Math.sin(a) * 11.2 * k)
      ctx.stroke()
    }
    ctx.restore()
    ctx.strokeStyle = NEURAL_PALETTE.ivory
    ctx.lineWidth = 1.2 * k
    ctx.globalAlpha = 0.92 * leadDim
    ctx.beginPath()
    ctx.moveTo(-4.2 * k, -5.2 * k)
    ctx.lineTo(5.6 * k, 0.4 * k)
    ctx.lineTo(-0.4 * k, 1.4 * k)
    ctx.lineTo(-2.6 * k, 6.2 * k)
    ctx.closePath()
    ctx.stroke()
  }

  ctx.strokeStyle = statusCol
  ctx.lineWidth = 1.05
  ctx.globalAlpha = 0.72 * leadDim
  if (brand === 'codex') traceRegularPolygon(ctx, 0, 0, 14 * k, 6, live ? -T * 0.15 : 0)
  else if (brand === 'gemini') traceAstroid(ctx, 0, 0, 16.2 * k, 0.45, live ? T * 0.16 : 0)
  else {
    ctx.beginPath()
    ctx.arc(0, 0, (brand === 'generic' ? 10.5 : 13.5) * k, 0, TAU)
  }
  ctx.stroke()

  if (outerDecor) {
    ctx.save()
    ctx.rotate(live ? -T * 0.32 : 0.4)
    ctx.strokeStyle = primary
    ctx.lineWidth = 0.75
    ctx.globalAlpha = 0.44 * leadDim
    ctx.setLineDash([3, 5])
    ctx.beginPath()
    ctx.arc(0, 0, 18.2 * k, 0, TAU)
    ctx.stroke()
    ctx.setLineDash([])
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2
      ctx.beginPath()
      ctx.moveTo(Math.cos(a) * 20 * k, Math.sin(a) * 20 * k)
      ctx.lineTo(Math.cos(a) * 24.5 * k, Math.sin(a) * 24.5 * k)
      ctx.stroke()
    }
    ctx.restore()
  }

  ctx.restore()
}

function renderShellHalf(
  ctx: CanvasRenderingContext2D,
  state: NeuralRenderState,
  T: number,
  live: boolean,
  rich: boolean,
  fam: Set<string> | null,
  focusId: string | null,
  dpr: number,
  sysDim: number,
  hemisphere: 'back' | 'front',
): void {
  const { cx, cy, k, model } = state
  const { lead, shell } = model
  const focusNode = focusId ? model.byId.get(focusId) : null
  const shellDim = (fam && (!focusNode || focusNode.kind !== 'dust') && focusId !== lead.id ? 0.25 : 1) * sysDim
  const bMeta = BRAND_META[lead.brand]
  const brandPrimary = bMeta.primary
  const isBack = hemisphere === 'back'
  const pull = state.tidalPull && state.tidalPull.strength > 0 ? state.tidalPull : null
  const pullAccent = pull?.accent ?? NEURAL_PALETTE.call
  const rSafe = Math.max(1, shell.r)

  ctx.globalCompositeOperation = 'lighter'
  if (isBack) {
    drawShellGyroRings(ctx, cx, cy, shell, T, live, shellDim)
  }

  ctx.lineCap = 'round'
  for (const e of shell.edges) {
    if (e.mergeRef && e.mergeRef.p < 1) continue
    if ((e.a.merging && (e.a.mergeRef?.p ?? 0) < 0.74) || (e.b.merging && (e.b.mergeRef?.p ?? 0) < 0.74)) continue
    const az = (e.a.z + e.b.z) * 0.5
    if (isBack ? az >= 0 : az < 0) continue
    const depth = clamp((az + 1) * 0.5, 0, 1)
    const hitFoc = focusId && (e.a.id === focusId || e.b.id === focusId)
    const baseEdgeCol = isBack ? e.a.color : mixHex(e.a.color, e.b.color, 0.5)
    let edgeCol = hitFoc ? NEURAL_PALETTE.lead : baseEdgeCol
    let edgeAlpha = (hitFoc ? (isBack ? 0.65 : 0.88) : isBack ? 0.04 + depth * 0.09 : 0.18 + depth * 0.34) * (hitFoc ? sysDim : shellDim)
    if (pull && !hitFoc) {
      const midAlign = (((e.a.x + e.b.x) * 0.5 - cx) * pull.ux + ((e.a.y + e.b.y) * 0.5 - cy) * pull.uy) / rSafe
      if (midAlign > 0.45) {
        const tip = clamp((midAlign - 0.45) / 0.85, 0, 1) * pull.strength
        edgeCol = mixHex(baseEdgeCol, pullAccent, clamp(tip * 0.52, 0, 0.75))
        edgeAlpha = clamp(edgeAlpha * (1 + tip * 1.1), 0, 1)
      }
    }
    ctx.strokeStyle = edgeCol
    ctx.lineWidth = hitFoc ? (isBack ? 1.1 : 1.15) : isBack ? 0.55 : 0.85
    ctx.globalAlpha = edgeAlpha
    ctx.beginPath()
    ctx.moveTo(e.a.x, e.a.y)
    ctx.lineTo(e.b.x, e.b.y)
    ctx.stroke()
  }

  for (const v of shell.spokes) {
    if (v.merging || (isBack ? v.z >= 0 : v.z < 0)) continue
    const hitFoc = focusId && v.id === focusId
    ctx.strokeStyle = hitFoc ? NEURAL_PALETTE.lead : mixHex(brandPrimary, v.color, isBack ? 0.45 : 0.4)
    ctx.lineWidth = hitFoc ? (isBack ? 1.0 : 1.1) : isBack ? 0.55 : 0.6
    ctx.globalAlpha = (hitFoc ? (isBack ? 0.7 : 0.85) : isBack ? 0.09 : 0.15) * (hitFoc ? sysDim : shellDim)
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.lineTo(v.x, v.y)
    ctx.stroke()
  }

  if (isBack && live) {
    for (const ch of shell.chords) {
      if (ch.a.merging || ch.b.merging) continue
      const burst = Math.pow(Math.max(0, Math.sin(T * ch.spd + ch.ph)), 5)
      if (burst <= 0.08) continue
      ctx.strokeStyle = ch.col
      ctx.lineWidth = 0.65
      ctx.globalAlpha = burst * 0.34 * shellDim
      ctx.beginPath()
      ctx.moveTo(ch.a.x, ch.a.y)
      ctx.lineTo(ch.b.x, ch.b.y)
      ctx.stroke()
      if (rich && burst > 0.35) {
        const spT = ((T * ch.spd * 0.45 + ch.ph) % 1 + 1) % 1
        const sx = ch.a.x + (ch.b.x - ch.a.x) * spT
        const sy = ch.a.y + (ch.b.y - ch.a.y) * spT
        blit(ctx, pinS(ch.col, dpr), sx, sy, 8 * k, burst * 0.85 * shellDim)
      }
    }
  }

  if (!isBack && live && shell.edges.length) {
    const maxEdgeSparks = rich ? 18 : 8
    const eStride = Math.max(1, Math.floor(shell.edges.length / maxEdgeSparks))
    for (let i = 0; i < shell.edges.length; i += eStride) {
      const e = shell.edges[i]
      if (e.mergeRef || e.a.merging || e.b.merging) continue
      const speed = 0.95 + (i % 5) * 0.28
      const ph = ((T * speed + i * 0.37) % 1 + 1) % 1
      const tPos = i % 2 === 0 ? ph : 1 - ph
      const tTail = i % 2 === 0 ? Math.max(0, tPos - 0.32) : Math.min(1, tPos + 0.32)
      const hx = e.a.x + (e.b.x - e.a.x) * tPos
      const hy = e.a.y + (e.b.y - e.a.y) * tPos
      const tx = e.a.x + (e.b.x - e.a.x) * tTail
      const ty = e.a.y + (e.b.y - e.a.y) * tTail
      const az = (e.a.z + e.b.z) * 0.5
      const depthAlpha = 0.25 + clamp((az + 1) * 0.5, 0, 1) * 0.65
      ctx.strokeStyle = e.a.color
      ctx.lineWidth = 1.15 * k
      ctx.globalAlpha = depthAlpha * 0.72 * shellDim
      ctx.beginPath()
      ctx.moveTo(tx, ty)
      ctx.lineTo(hx, hy)
      ctx.stroke()
      blit(ctx, pinS(e.a.color, dpr), hx, hy, 8.5 * k, depthAlpha * 0.95 * shellDim)
    }

    const maxSpokeSparks = rich ? 8 : 4
    const sStride = Math.max(1, Math.floor(shell.spokes.length / maxSpokeSparks))
    for (let i = 0; i < shell.spokes.length; i += sStride) {
      const v = shell.spokes[i]
      if (v.merging) continue
      const ph = ((T * (1.1 + (i % 3) * 0.3) + v.ph) % 1 + 1) % 1
      const tPos = i % 2 === 0 ? ph : 1 - ph
      const sx = cx + (v.x - cx) * tPos
      const sy = cy + (v.y - cy) * tPos
      const sCol = i % 2 === 0 ? NEURAL_PALETTE.lead : v.color
      blit(ctx, pinS(sCol, dpr), sx, sy, 9 * k, 0.78 * shellDim)
    }

    for (const m of shell.motes) {
      const ang = T * m.spd + m.ph
      const [mx, my, mz] = projectMotePoint(cx, cy, shell.r, m, ang)
      const [px, py] = projectMotePoint(cx, cy, shell.r, m, ang - (m.spd > 0 ? 0.16 : -0.16))
      const depthAlpha = 0.24 + clamp((mz + 1) * 0.5, 0, 1) * 0.68
      ctx.strokeStyle = m.col
      ctx.lineWidth = 0.85 * k
      ctx.globalAlpha = depthAlpha * 0.55 * shellDim
      ctx.beginPath()
      ctx.moveTo(px, py)
      ctx.lineTo(mx, my)
      ctx.stroke()
      blit(ctx, pinS(m.col, dpr), mx, my, (6.5 + depthAlpha * 2.5) * k, depthAlpha * 0.9 * shellDim)
    }
  }

  const sortedVerts = shell.verts
    .filter(v => (isBack ? v.z < 0 : v.z >= 0))
    .sort((a, b) => a.z - b.z)

  for (const v of sortedVerts) {
    if (v.merging && (v.mergeRef?.p ?? 0) < 0.74) continue
    const depth = clamp((v.z + 1) * 0.5, 0, 1)
    const hitFoc = focusId && v.id === focusId
    const isFail = !v.decorative && v.status === 'failed'
    let alpha = (isBack ? 0.22 + depth * 0.32 : 0.48 + depth * 0.52) * (hitFoc ? sysDim : shellDim)
    const twWave = v.tw && live && rich ? Math.sin(T * v.tw * 1.4 + v.ph) : 0
    if (v.tw && live && rich) alpha *= 0.72 + 0.28 * twWave
    let vCol = v.color
    if (pull) {
      const vAlign = ((v.x - cx) * pull.ux + (v.y - cy) * pull.uy) / rSafe
      if (vAlign > 0.45) {
        const tip = clamp((vAlign - 0.45) / 0.85, 0, 1) * pull.strength
        alpha = clamp(alpha * (1 + tip * 1.55), 0, 1)
        if (!isFail) vCol = mixHex(v.color, pullAccent, clamp(tip * 0.42, 0, 0.68))
      }
    }
    const ps = (isBack ? 6.5 + depth * 5 : 9.5 + depth * 7.5) * (v.decorative ? 0.82 : 1) * (hitFoc ? 1.45 : 1) * k
    blit(ctx, pinS(vCol, dpr), v.x, v.y, ps, clamp(alpha, 0, 1))
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = clamp(alpha * 0.95, 0, 1)
    ctx.fillStyle = hitFoc ? '#ffffff' : isFail ? NEURAL_PALETTE.fail : mixHex(vCol, '#ffffff', 0.55)
    ctx.beginPath()
    ctx.arc(v.x, v.y, (1.1 + depth * 1.1) * (hitFoc ? 1.4 : 1) * k, 0, TAU)
    ctx.fill()
    ctx.globalCompositeOperation = 'lighter'

    if (rich && live && v.z > 0.1 && twWave > 0.84) {
      const fPulse = (twWave - 0.84) / 0.16
      ctx.strokeStyle = mixHex(vCol, '#ffffff', 0.4)
      ctx.lineWidth = 0.8
      ctx.globalAlpha = 0.55 * (1 - fPulse) * sysDim
      ctx.beginPath()
      ctx.arc(v.x, v.y, (3.2 + fPulse * 5.2) * k, 0, TAU)
      ctx.stroke()
    }

    if (isFail) {
      const arm = 2.8 * k
      ctx.strokeStyle = NEURAL_PALETTE.fail
      ctx.lineWidth = 0.95 * k
      ctx.globalAlpha = (0.55 + depth * 0.35) * (hitFoc ? sysDim : shellDim)
      ctx.beginPath()
      ctx.moveTo(v.x - arm, v.y - arm)
      ctx.lineTo(v.x + arm, v.y + arm)
      ctx.moveTo(v.x + arm, v.y - arm)
      ctx.lineTo(v.x - arm, v.y + arm)
      ctx.stroke()
      ctx.lineWidth = 0.75 * k
      ctx.globalAlpha = (0.35 + depth * 0.25) * (hitFoc ? sysDim : shellDim)
      ctx.beginPath()
      ctx.arc(v.x, v.y, 4.5 * k, 0, TAU)
      ctx.stroke()
    }

    if (hitFoc) {
      ctx.strokeStyle = isFail ? NEURAL_PALETTE.fail : NEURAL_PALETTE.lead
      ctx.lineWidth = 1.1
      ctx.globalAlpha = 0.92 * sysDim
      ctx.beginPath()
      ctx.arc(v.x, v.y, 7.5 * k, 0, TAU)
      ctx.stroke()
      ctx.globalAlpha = 0.65 * sysDim
      ctx.beginPath()
      ctx.moveTo(cx, cy)
      ctx.lineTo(v.x, v.y)
      ctx.stroke()
    }
  }

  if (!isBack && pull) {
    const nx = -pull.uy
    const ny = pull.ux
    const startR = shell.r * 0.84
    const endR = shell.r * (1.28 + 0.36 * pull.strength) + 14 * k
    const sparkDim = Math.max(0.75, sysDim)
    const shardMidCol = mixHex(brandPrimary, pullAccent, 0.45)
    for (let i = 0; i < 4; i++) {
      const ph = live ? ((T * (0.42 + (i % 2) * 0.08) + i * 0.25) % 1 + 1) % 1 : 0.2 + i * 0.2
      const dist = startR + (endR - startR) * ph
      const lat0 = (i % 2 === 0 ? 1 : -1) * (0.14 + (i % 3) * 0.08) * shell.r
      const lat = lat0 * (1 - ph * 0.82)
      const sx = cx + pull.ux * dist + nx * lat
      const sy = cy + pull.uy * dist + ny * lat
      const rot = i * 1.7 + (live ? T * (1.1 + i * 0.32) * (i % 2 ? 1 : -1) : 0)
      const col = ph < 0.45 ? brandPrimary : shardMidCol
      const a = Math.sin(ph * Math.PI) * 0.85 * sparkDim
      if (a <= 0.02) continue
      drawLatticeShard(ctx, sx, sy, (3.2 + (i % 2) * 0.8) * k, rot, col, a, dpr, i % 2 === 0)
    }
    if (live) {
      for (let i = 0; i < 2; i++) {
        const ph = ((T * 0.88 + i * 0.5 + 0.15) % 1 + 1) % 1
        const dist = shell.r * 0.8 + (endR - shell.r * 0.8) * ph
        const lat = (i % 2 === 0 ? 1 : -1) * 0.08 * shell.r * (1 - ph)
        const sx = cx + pull.ux * dist + nx * lat
        const sy = cy + pull.uy * dist + ny * lat
        blit(ctx, pinS(i === 0 ? pullAccent : brandPrimary, dpr), sx, sy, 8.2 * k, clamp((1 - ph * 0.45) * 0.72 * sparkDim, 0, 1))
      }
    }
  }
}

function renderSiphonAccretion(
  ctx: CanvasRenderingContext2D,
  state: NeuralRenderState,
  T: number,
  live: boolean,
  rich: boolean,
  dpr: number,
  sysDim: number,
): void {
  const siphon = state.siphonIn
  if (!siphon || siphon.strength <= 0) return
  const { cx, cy, k, model: { shell }, viewTiltX, viewTiltY } = state
  const { strength, accent } = siphon

  ctx.save()
  ctx.globalCompositeOperation = 'lighter'

  const pulseSz = (70 + (live ? Math.sin(T * 2.2) * 6 : 0)) * k
  blit(ctx, glowS(NEURAL_PALETTE.call, dpr), cx, cy, pulseSz, clamp(0.36 * strength * sysDim, 0, 1))

  if (siphon.ux !== undefined && siphon.uy !== undefined) {
    const maturityFade = clamp(1 - state.model.dust.length / 32, 0.28, 1)
    const ghostAlpha = strength * sysDim * maturityFade
    const ghostR = Math.max(30 * k, shell.r * 1.04)
    const ry = -(live ? T * 0.24 : STILL_T * 0.08) + viewTiltY
    const rx = 0.28 + (live ? Math.sin(T * 0.36) * 0.18 : 0) + viewTiltX
    const rz = -0.14
    const cyR = Math.cos(ry), syR = Math.sin(ry)
    const cxR = Math.cos(rx), sxR = Math.sin(rx)
    const czR = Math.cos(rz), szR = Math.sin(rz)

    for (let i = 0; i < GHOST_VERT_COUNT; i++) {
      const v = GHOST_SHELL_VERTS[i]
      const wave = live ? 1 + Math.sin(T * 1.9 + v.ph * 2.0) * 0.045 : 1
      const vx = v.ux * ghostR * wave
      const vy = v.uy * ghostR * wave
      const vz = v.uz * ghostR * wave
      const x1 = vx * cyR + vz * syR
      const z1 = -vx * syR + vz * cyR
      const y2 = vy * cxR - z1 * sxR
      const z2 = vy * sxR + z1 * cxR
      const x3 = x1 * czR - y2 * szR
      const y3 = x1 * szR + y2 * czR
      const normZ = z2 / Math.max(1, ghostR)
      const persp = 1 / (1 - clamp(normZ, -1.2, 1.2) * 0.24)
      let px = cx + x3 * persp
      let py = cy + y3 * persp
      const align = ((px - cx) * siphon.ux + (py - cy) * siphon.uy) / ghostR
      if (align > 0.2) {
        const cup = Math.pow(clamp(align, 0, 1.3), 2) * ghostR * 0.1
        px += siphon.ux * cup
        py += siphon.uy * cup
      }
      GHOST_PX[i] = px
      GHOST_PY[i] = py
      GHOST_PZ[i] = normZ
      GHOST_W[i] = align > -0.1 ? Math.pow(clamp((align + 0.1) / 0.85, 0, 1), 1.35) : 0
    }

    ctx.lineCap = 'round'
    for (const [ai, bi] of GHOST_SHELL_EDGES) {
      const ew = Math.min(GHOST_W[ai], GHOST_W[bi])
      if (ew <= 0.05) continue
      const depthFade = 0.52 + clamp(((GHOST_PZ[ai] + GHOST_PZ[bi]) * 0.5 + 1) * 0.5, 0, 1) * 0.48
      ctx.strokeStyle = mixHex(accent, NEURAL_PALETTE.call, 0.24 + 0.28 * (1 - ew))
      if (ew < 0.45) {
        ctx.setLineDash([2.5, 3])
        ctx.lineWidth = 0.65 * k
        ctx.globalAlpha = clamp(ew * 0.56 * depthFade * ghostAlpha, 0, 1)
      } else {
        ctx.setLineDash([])
        ctx.lineWidth = 0.8 * k
        ctx.globalAlpha = clamp(ew * 0.48 * depthFade * ghostAlpha, 0, 1)
      }
      ctx.beginPath()
      ctx.moveTo(GHOST_PX[ai], GHOST_PY[ai])
      ctx.lineTo(GHOST_PX[bi], GHOST_PY[bi])
      ctx.stroke()
    }
    ctx.setLineDash([])

    const ghostInnerCol = mixHex(accent, NEURAL_PALETTE.call, 0.28)
    const ghostFrontierCol = mixHex(accent, NEURAL_PALETTE.call, 0.58)
    const ghostRingCol = mixHex(accent, '#ffffff', 0.42)
    for (let i = 0; i < GHOST_VERT_COUNT; i++) {
      const w = GHOST_W[i]
      if (w <= 0.12) continue
      const px = GHOST_PX[i], py = GHOST_PY[i], depth = clamp((GHOST_PZ[i] + 1) * 0.5, 0, 1)
      const vCol = w >= 0.45 ? ghostInnerCol : ghostFrontierCol
      blit(ctx, pinS(vCol, dpr), px, py, (5.4 + depth * 2.8) * k, clamp(w * 0.48 * ghostAlpha, 0, 1))
      ctx.strokeStyle = ghostRingCol
      ctx.lineWidth = 0.65 * k
      ctx.globalAlpha = clamp(w * 0.62 * ghostAlpha, 0, 1)
      ctx.beginPath()
      ctx.arc(px, py, (1.35 + depth * 0.55) * k, 0, TAU)
      ctx.stroke()

      if (live && w > 0.16 && w < 0.58) {
        const flash = Math.pow(Math.max(0, Math.sin(T * 2.5 + i * 1.9)), 6)
        if (flash > 0.12) {
          blit(ctx, pinS(NEURAL_PALETTE.call, dpr), px, py, (8.5 + flash * 3) * k, clamp(flash * 0.85 * ghostAlpha, 0, 1))
        }
      }
    }
  }

  const rings = [
    [Math.max(22 * k, shell.r * 0.85), 0.36, 0.46, 0.72, NEURAL_PALETTE.call, 0.36],
    [Math.max(28 * k, shell.r * 1.06), -0.44, 0.56, -0.94, accent, 0.28],
    [Math.max(34 * k, shell.r * 1.24), 0.92, 0.42, 0.58, NEURAL_PALETTE.run, 0.2],
  ] as const
  for (const [r, tilt0, sq, spin, col, alpha] of rings) {
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(tilt0 + (live ? T * spin : spin * 0.4))
    ctx.scale(1, sq)
    ctx.strokeStyle = col
    ctx.lineWidth = 1.05 * k
    ctx.globalAlpha = clamp(alpha * strength * sysDim, 0, 1)
    ctx.beginPath()
    ctx.arc(0, 0, r, 0, TAU)
    ctx.stroke()
    ctx.restore()
  }

  const rOuter = Math.max(36 * k, shell.r * 1.32)
  const rInner = Math.max(10 * k, shell.r * 0.36)
  const moteCount = rich ? 14 : 8
  ctx.lineCap = 'round'
  for (let i = 0; i < moteCount; i++) {
    const spiral = live ? ((T * (0.48 + (i % 4) * 0.14) + i * 0.23) % 1 + 1) % 1 : (0.2 + (i * 0.13) % 0.7)
    const r = rOuter + (rInner - rOuter) * spiral
    const dir = i % 2 === 0 ? 1 : -1
    const ang = i * 2.39996 + (live ? T * (dir > 0 ? 1.85 : -1.65) : 0) + spiral * 2.4
    const tilt = ((i % 3) - 1) * 0.48
    const sq = 0.52 + (i % 2) * 0.16
    const cosT = Math.cos(tilt), sinT = Math.sin(tilt)
    const px = Math.cos(ang) * r, py = Math.sin(ang) * r * sq
    const mx = cx + px * cosT - py * sinT
    const my = cy + px * sinT + py * cosT
    const angTail = ang - dir * 0.34
    const rTail = r + 6 * k
    const tx0 = Math.cos(angTail) * rTail, ty0 = Math.sin(angTail) * rTail * sq
    const tx = cx + tx0 * cosT - ty0 * sinT
    const ty = cy + tx0 * sinT + ty0 * cosT
    const col = i % 3 === 0 ? NEURAL_PALETTE.call : i % 3 === 1 ? accent : NEURAL_PALETTE.run
    const fade = Math.sin(spiral * Math.PI) * strength * sysDim
    if (fade <= 0.02) continue
    ctx.strokeStyle = col
    ctx.lineWidth = 1.15 * k
    ctx.globalAlpha = clamp(0.45 * fade, 0, 1)
    ctx.beginPath()
    ctx.moveTo(tx, ty)
    ctx.lineTo(mx, my)
    ctx.stroke()
    blit(ctx, pinS(col, dpr), mx, my, (9 + (1 - spiral) * 4) * k, clamp(0.92 * fade, 0, 1))
  }

  ctx.restore()
}

function renderLeadCore(
  ctx: CanvasRenderingContext2D,
  state: NeuralRenderState,
  T: number,
  live: boolean,
  fam: Set<string> | null,
  dpr: number,
  sysDim: number,
): void {
  const { cx, cy, k, model } = state
  const { lead } = model
  let mergePulse = state.corePulse
  for (const m of state.merges) {
    if (m.p >= 0.76 && m.p <= 1) {
      mergePulse = Math.max(mergePulse, Math.sin(clamp((m.p - 0.76) / 0.24, 0, 1) * Math.PI) * 0.9)
    }
  }
  let raySpinBoost = 0
  for (const ef of state.leadEffects) {
    if (ef.kind === 'ignite' && ef.p < 0.45) {
      const f = Math.sin((ef.p / 0.45) * Math.PI)
      mergePulse = Math.max(mergePulse, f * 0.95)
      raySpinBoost = Math.max(raySpinBoost, f * 1.4)
    } else if (ef.kind === 'complete' && ef.p >= 0.4 && ef.p <= 0.78) {
      const f = Math.sin(clamp((ef.p - 0.4) / 0.38, 0, 1) * Math.PI)
      mergePulse = Math.max(mergePulse, f * 0.85)
    }
  }
  const brandPrimary = BRAND_META[lead.brand].primary
  const leadDim = (!fam ? 1 : fam.has(lead.id) ? 1 : 0.24) * sysDim
  const br = live ? Math.sin(T * 1.4) : 0.35
  const lc = (lead.status === 'idle' ? 0.62 : 0.96) + mergePulse * 0.28
  const glowScale = 1 + 0.06 * br + mergePulse * 0.22
  ctx.globalCompositeOperation = 'lighter'
  blit(ctx, glowS(brandPrimary, dpr), cx, cy, (model.solo ? 156 : 114) * k * glowScale, Math.min(1, 0.44 * lc * leadDim))

  ctx.save()
  ctx.translate(cx, cy)
  ctx.rotate((live ? T * 0.14 : 0.35) + raySpinBoost)
  const raySize = (model.solo ? 132 : 94) * k * (1 + 0.05 * br + mergePulse * 0.18)
  ctx.globalAlpha = Math.min(1, 0.7 * lc * leadDim)
  ctx.drawImage(rayS(brandPrimary, dpr).c, -raySize / 2, -raySize / 2, raySize, raySize)
  ctx.restore()

  const lcAccent = isMovingStatus(lead.status) || lead.status === 'failed' ? statusColor(lead.status) : brandPrimary
  blit(ctx, pinS(brandPrimary, dpr), cx, cy, 18 * k, 0.95 * leadDim)
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = leadDim
  ctx.fillStyle = '#fff9eb'
  ctx.beginPath()
  ctx.arc(cx, cy, (model.solo ? 3.8 : 3.0) * k, 0, TAU)
  ctx.fill()

  drawBrandLeadMark(ctx, cx, cy, k, lead.brand, lcAccent, T, live, leadDim, true)
}

interface PulseSample {
  p?: number
  dir?: -1 | 1
  color: string
  small?: boolean
  soft?: boolean
  ripple?: 'n' | 'p'
  q?: number
  faint?: boolean
}

function pulsesFor(l: NeuralLink, T: number): PulseSample[] {
  const out: PulseSample[] = []
  const ph = (((T + l.phase) / l.period) % 1 + 1) % 1
  const brandCol = BRAND_META[l.n.brand].primary
  const returnCol = l.n.brand !== 'generic' ? mixHex(l.color, brandCol, 0.45) : l.color
  if (l.kind === 'converse') {
    if (ph < 0.46) out.push({ p: easeIO(ph / 0.46), dir: 1, color: NEURAL_PALETTE.call, small: true })
    const s1 = (ph + 0.1) % 1
    const s2 = (ph + 0.6) % 1
    out.push({ p: 1 - s1, dir: -1, color: l.color })
    out.push({ p: 1 - s2, dir: -1, color: returnCol, small: true })
    if (ph >= 0.44 && ph < 0.6) out.push({ ripple: 'n', q: (ph - 0.44) / 0.16, color: NEURAL_PALETTE.call, faint: true })
    if (s1 < 0.2) out.push({ ripple: 'p', q: s1 / 0.2, color: l.color, faint: true })
    if (s2 < 0.2) out.push({ ripple: 'p', q: s2 / 0.2, color: returnCol, faint: true })
  } else if (l.kind === 'think') {
    if (ph < 0.48) out.push({ p: easeIO(ph / 0.48), dir: 1, color: NEURAL_PALETTE.call, soft: true })
    const back = (ph + 0.5) % 1
    out.push({ p: 1 - back, dir: -1, color: NEURAL_PALETTE.think, soft: true, small: true })
    if (ph >= 0.48 && ph < 0.68) out.push({ ripple: 'n', q: (ph - 0.48) / 0.2, color: NEURAL_PALETTE.think, faint: true })
  } else if (l.kind === 'return') {
    for (let i = 0; i < 4; i++) out.push({ p: 1 - ((ph + i / 4) % 1), dir: -1, color: l.color, small: true })
    const q = (ph * 4) % 1
    if (q < 0.28) out.push({ ripple: 'p', q: q / 0.28, color: l.color })
  }
  return out
}

const quadPt = (l: NeuralLink, mx: number, my: number, t: number): [number, number] => {
  const u = 1 - t
  return [u * u * l.x0 + 2 * u * t * mx + t * t * l.x1, u * u * l.y0 + 2 * u * t * my + t * t * l.y1]
}

function drawStreak(
  ctx: CanvasRenderingContext2D,
  l: NeuralLink,
  mx: number,
  my: number,
  tEnd: number,
  dir: number,
  color: string,
  span: number,
  widthScale: number,
  alpha: number,
  dpr: number,
): void {
  const segs = 8
  const pts: [number, number][] = []
  for (let i = 0; i <= segs; i++) pts.push(quadPt(l, mx, my, clamp(tEnd - dir * span * (i / segs), 0, 1)))
  ctx.lineCap = 'round'
  for (let i = 0; i < segs; i++) {
    const fade = 1 - i / segs
    ctx.strokeStyle = color
    ctx.globalAlpha = alpha * fade * fade * 0.75
    ctx.lineWidth = (2.2 * fade + 0.5) * widthScale
    ctx.beginPath()
    ctx.moveTo(pts[i][0], pts[i][1])
    ctx.lineTo(pts[i + 1][0], pts[i + 1][1])
    ctx.stroke()
  }
  blit(ctx, pinS(color, dpr), pts[0][0], pts[0][1], 12 * widthScale, alpha)
}

function renderMerges(ctx: CanvasRenderingContext2D, state: NeuralRenderState, T: number, dpr: number, sysDim = 1): void {
  if (!state.merges.length) return
  const { cx, cy, k } = state
  for (const m of state.merges) {
    const p = clamp(m.p, 0, 1)
    const v = m.vert

    if (p < 0.26) {
      ctx.globalCompositeOperation = 'lighter'
      const rq = p / 0.26
      ctx.strokeStyle = m.startCol
      ctx.lineWidth = 1.15
      ctx.globalAlpha = 0.72 * (1 - rq) * sysDim
      ctx.beginPath()
      ctx.arc(m.startX, m.startY, m.startR + rq * 24 * k, 0, TAU)
      ctx.stroke()
    }

    if (p >= 0.08 && p <= 0.78) {
      const u = clamp((p - 0.08) / 0.7, 0, 1)
      const e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2
      const dx = v.x - m.startX, dy = v.y - m.startY, dist = Math.hypot(dx, dy) || 1
      const nx = -dy / dist, ny = dx / dist
      const mx = (m.startX + v.x) / 2 + nx * dist * 0.32
      const my = (m.startY + v.y) / 2 + ny * dist * 0.32
      const qxy = (t: number): [number, number] => {
        const w = 1 - t
        return [w * w * m.startX + 2 * w * t * mx + t * t * v.x, w * w * m.startY + 2 * w * t * my + t * t * v.y]
      }
      const curCol = mixHex(m.startCol, m.rtCol, e)

      ctx.globalCompositeOperation = 'lighter'
      ctx.strokeStyle = curCol
      ctx.lineWidth = 0.65
      ctx.globalAlpha = 0.18 * (1 - Math.abs(u * 2 - 1) * 0.5) * sysDim
      ctx.beginPath()
      ctx.moveTo(m.startX, m.startY)
      ctx.quadraticCurveTo(mx, my, v.x, v.y)
      ctx.stroke()

      const segs = 14, span = 0.28
      const pts: [number, number][] = []
      for (let i = 0; i <= segs; i++) pts.push(qxy(clamp(e - span * (i / segs), 0, 1)))
      ctx.lineCap = 'round'
      for (let i = 0; i < segs; i++) {
        const f = 1 - i / segs
        ctx.strokeStyle = curCol
        ctx.globalAlpha = 0.24 * f * f * sysDim
        ctx.lineWidth = (3.4 * f + 0.6) * k
        ctx.beginPath()
        ctx.moveTo(pts[i][0], pts[i][1])
        ctx.lineTo(pts[i + 1][0], pts[i + 1][1])
        ctx.stroke()

        ctx.strokeStyle = mixHex(curCol, '#ffffff', f * 0.55)
        ctx.globalAlpha = 0.85 * f * f * sysDim
        ctx.lineWidth = (1.5 * f + 0.4) * k
        ctx.beginPath()
        ctx.moveTo(pts[i][0], pts[i][1])
        ctx.lineTo(pts[i + 1][0], pts[i + 1][1])
        ctx.stroke()
      }

      const [hx0, hy0] = pts[0]
      const spriteCol = e < 0.5 ? m.startCol : m.rtCol
      blit(ctx, glowS(spriteCol, dpr), hx0, hy0, 38 * k, 0.52 * sysDim)
      blit(ctx, pinS(spriteCol, dpr), hx0, hy0, 18 * k, 0.98 * sysDim)
      for (let s = 1; s <= 5; s++) {
        const [sx, sy] = qxy(clamp(e - 0.035 * s, 0, 1))
        const jitter = (hash01(`${m.id}${s}${Math.floor(T * 10)}`) - 0.5) * 6 * k
        blit(ctx, pinS(spriteCol, dpr), sx + nx * jitter, sy + ny * jitter, (8 - s) * k, 0.55 * (1 - s / 6) * sysDim)
      }
    }

    if (p >= 0.74) {
      const q = clamp((p - 0.74) / 0.26, 0, 1)
      ctx.globalCompositeOperation = 'lighter'
      blit(ctx, glowS(m.rtCol, dpr), v.x, v.y, (28 + q * 24) * k, Math.sin(q * Math.PI) * 0.72 * sysDim)

      ctx.strokeStyle = mixHex(m.rtCol, '#ffffff', 0.35)
      ctx.lineWidth = 1.1
      ctx.globalAlpha = 0.85 * (1 - q) * sysDim
      ctx.beginPath()
      ctx.arc(v.x, v.y, (4 + q * 20) * k, 0, TAU)
      ctx.stroke()

      const zp = easeIO(clamp((p - 0.74) / 0.2, 0, 1))
      ctx.lineCap = 'round'
      for (const e of m.newEdges) {
        const nb = e.b
        const ex = v.x + (nb.x - v.x) * zp, ey = v.y + (nb.y - v.y) * zp
        ctx.strokeStyle = mixHex(m.rtCol, '#ffffff', 0.3)
        ctx.lineWidth = 1.25
        ctx.globalAlpha = 0.85 * (1 - q * 0.55) * sysDim
        ctx.beginPath()
        ctx.moveTo(v.x, v.y)
        ctx.lineTo(ex, ey)
        ctx.stroke()
        if (zp > 0.05 && zp < 0.98) blit(ctx, pinS(m.rtCol, dpr), ex, ey, 11 * k, 0.9 * sysDim)
      }

      if (p >= 0.76 && p <= 0.98) {
        const iq = clamp((p - 0.76) / 0.22, 0, 1)
        const ix = v.x + (cx - v.x) * iq, iy = v.y + (cy - v.y) * iq
        const ixTail = v.x + (cx - v.x) * Math.max(0, iq - 0.25)
        const iyTail = v.y + (cy - v.y) * Math.max(0, iq - 0.25)
        ctx.strokeStyle = NEURAL_PALETTE.lead
        ctx.lineWidth = 1.5
        ctx.globalAlpha = 0.82 * Math.sin(iq * Math.PI) * sysDim
        ctx.beginPath()
        ctx.moveTo(ixTail, iyTail)
        ctx.lineTo(ix, iy)
        ctx.stroke()
        blit(ctx, pinS(NEURAL_PALETTE.lead, dpr), ix, iy, 15 * k, 0.95 * Math.sin(iq * Math.PI) * sysDim)
      }
    }
  }
}

function renderEmerges(ctx: CanvasRenderingContext2D, state: NeuralRenderState, dpr: number, sysDim = 1): void {
  if (!state.emerges.length) return
  const { k } = state
  ctx.globalCompositeOperation = 'lighter'
  for (const em of state.emerges) {
    const p = clamp(em.p, 0, 1)
    if (p < 0.45) {
      const rq = p / 0.45
      ctx.strokeStyle = em.color
      ctx.lineWidth = 1.15
      ctx.globalAlpha = 0.78 * (1 - rq) * sysDim
      ctx.beginPath()
      ctx.arc(em.startX, em.startY, (4 + rq * 22) * k, 0, TAU)
      ctx.stroke()
    }
    const tailQ = clamp(p - 0.16, 0, 1)
    const tx = em.startX + (em.node.x - em.startX) * tailQ
    const ty = em.startY + (em.node.y - em.startY) * tailQ
    ctx.strokeStyle = mixHex(em.color, '#ffffff', 0.3)
    ctx.lineWidth = 1.5 * k
    ctx.globalAlpha = (1 - p * 0.75) * 0.72 * sysDim
    ctx.beginPath()
    ctx.moveTo(tx, ty)
    ctx.lineTo(em.node.x, em.node.y)
    ctx.stroke()
    blit(ctx, glowS(em.color, dpr), em.node.x, em.node.y, 44 * k, (1 - p * 0.5) * 0.5 * sysDim)
    blit(ctx, pinS(em.color, dpr), em.node.x, em.node.y, (13 - p * 4) * k, (1 - p * 0.45) * 0.92 * sysDim)
    if (p >= 0.52) {
      const aq = clamp((p - 0.52) / 0.48, 0, 1)
      ctx.strokeStyle = em.color
      ctx.lineWidth = 1.05
      ctx.globalAlpha = 0.68 * (1 - aq) * sysDim
      ctx.beginPath()
      ctx.arc(em.node.x, em.node.y, em.node.r * em.node.orbitScale + (2 + aq * 16) * k, 0, TAU)
      ctx.stroke()
    }
  }
}

/** Draw Lead start ('ignite'), finish ('complete'), or failure ('fail') lifecycle burst (0 live gradients, 0 shadowBlur). */
export function drawLeadBurst(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  shellR: number,
  k: number,
  ef: LeadTransition,
  T: number,
  dpr: number,
  alpha = 1,
): void {
  const p = clamp(ef.p, 0, 1)
  if (p <= 0 || p >= 1) return
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'

  if (ef.kind === 'ignite') {
    if (p < 0.35) {
      const f = Math.sin((p / 0.35) * Math.PI)
      blit(ctx, glowS(ef.accent, dpr), cx, cy, (74 + 62 * (p / 0.35)) * k, f * 0.68 * alpha)
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(T * 1.15 + ef.seed * TAU)
      const raySz = (70 + 48 * (p / 0.35)) * k
      ctx.globalAlpha = f * 0.72 * alpha
      ctx.drawImage(rayS(ef.color, dpr).c, -raySz / 2, -raySz / 2, raySz, raySz)
      ctx.restore()
    }
    if (p >= 0.05 && p <= 0.88) {
      const q = clamp((p - 0.05) / 0.83, 0, 1)
      const easeQ = 1 - Math.pow(1 - q, 2.4)
      const fade = Math.pow(1 - q, 1.75) * alpha
      const rRing = 8 * k + easeQ * shellR * 1.48
      for (const [tilt, sq, col, lw] of [
        [-0.52 + ef.seed * 0.4, 0.42, mixHex(ef.accent, '#ffffff', 0.4 * (1 - q)), 1.55],
        [0.52 + ef.seed * 0.4, 0.56, ef.color, 1.1],
      ] as const) {
        ctx.save()
        ctx.translate(cx, cy)
        ctx.rotate(tilt)
        ctx.scale(1, sq)
        ctx.strokeStyle = col
        ctx.lineWidth = lw
        ctx.globalAlpha = fade * 0.82
        ctx.beginPath()
        ctx.arc(0, 0, rRing, 0, TAU)
        ctx.stroke()
        ctx.restore()
      }
    }
    if (p >= 0.12) {
      const u = clamp((p - 0.12) / 0.88, 0, 1)
      const easeOut = 1 - Math.pow(1 - u, 3)
      const fade = Math.pow(1 - u, 1.6) * alpha
      ctx.lineCap = 'round'
      for (let i = 0; i < 12; i++) {
        const ang = (i * TAU) / 12 + ef.seed * TAU
        const spread = shellR * (0.88 + (i % 3) * 0.22)
        const rHead = 10 * k + easeOut * spread
        const rTail = Math.max(4 * k, rHead - (16 * k * (1 - u * 0.6)))
        const hx = cx + Math.cos(ang) * rHead
        const hy = cy + Math.sin(ang) * rHead * (0.76 + (i % 2) * 0.18)
        const tx = cx + Math.cos(ang) * rTail
        const ty = cy + Math.sin(ang) * rTail * (0.76 + (i % 2) * 0.18)
        const mCol = i % 2 === 0 ? ef.accent : ef.color
        ctx.strokeStyle = mixHex(mCol, '#ffffff', 0.35)
        ctx.lineWidth = 1.25 * k
        ctx.globalAlpha = fade * 0.65
        ctx.beginPath()
        ctx.moveTo(tx, ty)
        ctx.lineTo(hx, hy)
        ctx.stroke()
        blit(ctx, pinS(mCol, dpr), hx, hy, (9.5 - u * 3) * k, fade * 0.92)
      }
    }
  } else if (ef.kind === 'complete') {
    if (p <= 0.54) {
      const u = clamp(p / 0.54, 0, 1)
      const tIn = 1 - easeIO(u)
      const rHalo = 12 * k + tIn * shellR * 1.18
      ctx.strokeStyle = NEURAL_PALETTE.call
      ctx.lineWidth = 1.15
      ctx.globalAlpha = Math.sin(u * Math.PI) * 0.52 * alpha
      ctx.beginPath()
      ctx.arc(cx, cy, rHalo, 0, TAU)
      ctx.stroke()

      ctx.lineCap = 'round'
      for (let i = 0; i < 10; i++) {
        const ang = (i * TAU) / 10 + ef.seed * TAU + u * 0.45
        const rPt = 8 * k + tIn * shellR * 1.12
        const rTail = rPt + 14 * k * (1 - u * 0.5)
        const sx = cx + Math.cos(ang) * rPt
        const sy = cy + Math.sin(ang) * rPt * 0.85
        const tx = cx + Math.cos(ang) * rTail
        const ty = cy + Math.sin(ang) * rTail * 0.85
        const cCol = i % 2 === 0 ? NEURAL_PALETTE.call : ef.accent
        ctx.strokeStyle = cCol
        ctx.lineWidth = 1.05 * k
        ctx.globalAlpha = Math.sin(u * Math.PI) * 0.62 * alpha
        ctx.beginPath()
        ctx.moveTo(tx, ty)
        ctx.lineTo(sx, sy)
        ctx.stroke()
        blit(ctx, pinS(cCol, dpr), sx, sy, 8.5 * k, Math.sin(u * Math.PI) * 0.88 * alpha)
      }
    }
    if (p >= 0.44) {
      const u = clamp((p - 0.44) / 0.56, 0, 1)
      const easeU = 1 - Math.pow(1 - u, 2.2)
      const fade = Math.pow(1 - u, 1.55) * alpha
      blit(ctx, glowS(NEURAL_PALETTE.call, dpr), cx, cy, (90 + easeU * 52) * k, Math.sin(u * Math.PI) * 0.62 * alpha)

      // Harmonic double golden crown
      const crownR = 10 * k + easeU * shellR * 1.26
      ctx.strokeStyle = mixHex(NEURAL_PALETTE.call, '#ffffff', 0.35 * (1 - u))
      ctx.lineWidth = 1.25
      ctx.globalAlpha = fade * 0.72
      ctx.beginPath()
      ctx.arc(cx, cy, crownR, 0, TAU)
      ctx.stroke()

      const sealR = 14 * k + easeU * shellR * 0.94
      const sealRot = -T * 0.85 + ef.seed * TAU
      ctx.strokeStyle = ef.accent
      ctx.lineWidth = 1.1
      ctx.globalAlpha = fade * 0.78
      for (let i = 0; i < 6; i++) {
        const a0 = sealRot + (i * TAU) / 6
        ctx.beginPath()
        ctx.arc(cx, cy, sealR, a0, a0 + 0.52)
        ctx.stroke()
      }

      // Delicate rising golden-ivory firefly embers
      for (let i = 0; i < 10; i++) {
        const ang = (i * TAU) / 10 - Math.PI * 0.5 + Math.sin(u * 3 + i) * 0.2
        const rEmber = 14 * k + easeU * shellR * (0.65 + (i % 3) * 0.22)
        const ex = cx + Math.cos(ang) * rEmber
        const ey = cy + Math.sin(ang) * rEmber - easeU * 14 * k
        blit(ctx, pinS(i % 2 === 0 ? '#fff2cc' : ef.accent, dpr), ex, ey, (7.5 - u * 2.5) * k, fade * 0.88)
      }
    }
  } else {
    const easeF = 1 - Math.pow(1 - p, 2.2)
    const fade = Math.pow(1 - p, 1.65) * alpha
    for (const [baseR, col, spin] of [
      [shellR * 1.12, ef.color, 0.9],
      [shellR * 0.82, ef.accent, -1.2],
    ] as const) {
      const rFrac = 10 * k + easeF * baseR
      ctx.strokeStyle = col
      ctx.lineWidth = 1.35
      ctx.globalAlpha = fade * 0.84
      for (let i = 0; i < 3; i++) {
        const jitter = (hash01(`${i}:${Math.floor(p * 12)}`) - 0.5) * 0.14
        const a0 = T * spin + (i * TAU) / 3 + jitter
        ctx.beginPath()
        ctx.arc(cx, cy, rFrac, a0, a0 + 1.08)
        ctx.stroke()
      }
    }
    for (let i = 0; i < 6; i++) {
      const ang = (i * TAU) / 6 + ef.seed * TAU
      const rTick = 12 * k + easeF * shellR * 0.96
      blit(ctx, pinS(NEURAL_PALETTE.fail, dpr), cx + Math.cos(ang) * rTick, cy + Math.sin(ang) * rTick, 8.5 * k, fade * 0.9)
    }
  }

  ctx.restore()
}

function renderLeadEffects(
  ctx: CanvasRenderingContext2D,
  state: NeuralRenderState,
  T: number,
  dpr: number,
  sysDim = 1,
): void {
  if (!state.leadEffects.length) return
  const { cx, cy, k, model } = state
  ctx.globalCompositeOperation = 'lighter'

  for (const ef of state.leadEffects) {
    drawLeadBurst(ctx, cx, cy, model.shell.r, k, ef, T, dpr, sysDim)

    // Synchronized spoke pulses: outward on ignite, inward on complete
    if ((ef.kind === 'ignite' && ef.p <= 0.65) || (ef.kind === 'complete' && ef.p <= 0.54)) {
      const tPos = ef.kind === 'ignite' ? clamp(ef.p / 0.65, 0, 1) : 1 - clamp(ef.p / 0.54, 0, 1)
      const pCol = ef.kind === 'ignite' ? ef.accent : NEURAL_PALETTE.call
      const spAlpha = Math.sin(tPos * Math.PI) * 0.82 * sysDim
      for (let i = 0; i < model.shell.spokes.length; i += 2) {
        const v = model.shell.spokes[i]
        blit(ctx, pinS(pCol, dpr), cx + (v.x - cx) * tPos, cy + (v.y - cy) * tPos, 9 * k, spAlpha)
      }
    }
  }
}

/**
 * Computes pill callouts ONLY for Needs-You nodes plus the hovered/selected focus node.
 * Keeps normal active & settled nodes completely label-free at rest.
 */
export function computeVisibleLabels(state: NeuralRenderState, focusId: string | null, dpr: number): PlacedPill[] {
  const { model, viewport, narrow, cx, cy } = state
  const chosen = new Map<string, NeuralNode>()
  for (const n of model.needsYouNodes) chosen.set(n.id, n)
  if (focusId && model.byId.has(focusId)) {
    const fNode = model.byId.get(focusId)!
    if (!fNode.decorative) chosen.set(fNode.id, fNode)
  }
  if (!chosen.size) return []

  const { width: W, height: H } = viewport
  const placed: PlacedPill[] = []
  const fixedPins = model.live.filter(m => m.id !== model.lead.id).map(m => {
    const mr = m.r * m.orbitScale
    return { id: m.id, x: m.x - mr - 5, y: m.y - mr - 5, w: mr * 2 + 10, h: mr * 2 + 10 }
  })

  const list = [...chosen.values()].sort((a, b) => Number(b.id === focusId) - Number(a.id === focusId) || a.id.localeCompare(b.id))
  for (const n of list) {
    const s = labelSprite(n, narrow, dpr)
    if (n.kind === 'lead') {
      const x = clamp(cx - s.w / 2, 8, W - 8 - s.w)
      const below = cy + model.shell.r + 12
      const y = below + s.h <= H - 8 ? below : Math.max(8, cy - model.shell.r - s.h - 12)
      placed.push({ node: n, sprite: s, x, y, w: s.w, h: s.h })
      continue
    }

    const effR = n.r * n.orbitScale
    const dx = n.x - cx, dy = n.y - cy, dist = Math.hypot(dx, dy) || 1
    const ux = dx / dist, uy = dy / dist
    const gap = effR + 11
    const cands: { x: number; y: number }[] = [
      { x: clamp(n.x + ux * (gap + s.w * 0.46) - s.w / 2, 8, W - 8 - s.w), y: clamp(n.y + uy * (gap + s.h * 0.5) - s.h / 2, 8, H - 8 - s.h) },
      { x: clamp(n.x - s.w / 2, 8, W - 8 - s.w), y: clamp(n.y - gap - s.h, 8, H - 8 - s.h) },
      { x: clamp(n.x - s.w / 2, 8, W - 8 - s.w), y: clamp(n.y + gap, 8, H - 8 - s.h) },
      { x: clamp(n.x + gap, 8, W - 8 - s.w), y: clamp(n.y - s.h / 2, 8, H - 8 - s.h) },
      { x: clamp(n.x - gap - s.w, 8, W - 8 - s.w), y: clamp(n.y - s.h / 2, 8, H - 8 - s.h) },
    ]

    let best = cands[0], bestPenalty = Infinity
    for (const c of cands) {
      let penalty = 0
      for (const pin of fixedPins) {
        if (pin.id === n.id) continue
        const ix = Math.min(c.x + s.w + 4, pin.x + pin.w) - Math.max(c.x - 4, pin.x)
        const iy = Math.min(c.y + s.h + 4, pin.y + pin.h) - Math.max(c.y - 4, pin.y)
        if (ix > 0 && iy > 0) penalty += ix * iy * 5
      }
      const ownIx = Math.min(c.x + s.w + 3, n.x + effR + 4) - Math.max(c.x - 3, n.x - effR - 4)
      const ownIy = Math.min(c.y + s.h + 3, n.y + effR + 4) - Math.max(c.y - 3, n.y - effR - 4)
      if (ownIx > 0 && ownIy > 0) penalty += ownIx * ownIy * 8

      for (const p of placed) {
        const ix = Math.min(c.x + s.w + 4, p.x + p.w) - Math.max(c.x - 4, p.x)
        const iy = Math.min(c.y + s.h + 4, p.y + p.h) - Math.max(c.y - 4, p.y)
        if (ix > 0 && iy > 0) penalty += ix * iy * 4
      }
      if (penalty < bestPenalty) {
        bestPenalty = penalty
        best = c
      }
      if (penalty === 0) break
    }
    placed.push({ node: n, sprite: s, x: best.x, y: best.y, w: s.w, h: s.h })
  }
  return placed
}

export function drawBrandNodeGlyph(
  ctx: CanvasRenderingContext2D,
  n: NeuralNode,
  statusCol: string,
  isSel: boolean,
  T: number,
  live: boolean,
  br: number,
  dm: number,
  k: number,
): void {
  const { brand, x, y, kind } = n
  const { primary, secondary } = BRAND_META[brand]
  const frameCol = isSel ? NEURAL_PALETTE.ivory : brand !== 'generic' ? primary : statusCol
  const sk = k * n.orbitScale
  const rr = (n.r + (n.status === 'running' ? 0.55 * br * k : 0)) * n.orbitScale

  ctx.globalCompositeOperation = 'lighter'
  if (kind === 'sub') {
    const sr = rr + 2.2 * sk
    ctx.strokeStyle = isSel ? NEURAL_PALETTE.ivory : statusCol
    ctx.lineWidth = isSel ? 1.3 : 1.0
    ctx.globalAlpha = 0.78 * dm
    ctx.beginPath()
    ctx.moveTo(x, y - sr)
    ctx.lineTo(x + sr, y)
    ctx.lineTo(x, y + sr)
    ctx.lineTo(x - sr, y)
    ctx.closePath()
    ctx.stroke()
  }

  ctx.save()
  ctx.translate(x, y)
  if (brand === 'claude') {
    ctx.save()
    ctx.rotate(live ? T * 0.45 : 0.2)
    ctx.lineCap = 'round'
    for (let i = 0; i < 6; i++) {
      const a = (i * TAU) / 6
      const maj = i % 2 === 0
      ctx.strokeStyle = maj ? secondary : primary
      ctx.lineWidth = (maj ? 1.25 : 0.85) * sk
      ctx.globalAlpha = (maj ? 0.92 : 0.7) * dm
      ctx.beginPath()
      ctx.moveTo(Math.cos(a) * 1.6 * sk, Math.sin(a) * 1.6 * sk)
      ctx.lineTo(Math.cos(a) * (maj ? rr * 0.96 : rr * 0.62), Math.sin(a) * (maj ? rr * 0.96 : rr * 0.62))
      ctx.stroke()
    }
    ctx.restore()
    ctx.strokeStyle = isSel ? NEURAL_PALETTE.ivory : statusCol
    ctx.lineWidth = isSel ? 1.2 : 0.9
    ctx.globalAlpha = (isSel ? 0.9 : 0.56) * dm
    ctx.beginPath()
    ctx.arc(0, 0, rr, 0, TAU)
    ctx.stroke()
  } else if (brand === 'codex') {
    ctx.save()
    ctx.rotate(live ? T * 0.32 : 0.15)
    ctx.strokeStyle = frameCol
    ctx.lineWidth = isSel ? 1.3 : 1.05
    ctx.globalAlpha = 0.88 * dm
    traceRegularPolygon(ctx, 0, 0, rr, 6, 0)
    ctx.stroke()
    ctx.strokeStyle = secondary
    ctx.lineWidth = 0.8 * sk
    ctx.globalAlpha = 0.7 * dm
    for (let i = 0; i < 3; i++) {
      const a = (i * TAU) / 3
      ctx.beginPath()
      ctx.moveTo(Math.cos(a) * rr * 0.82, Math.sin(a) * rr * 0.82)
      ctx.lineTo(Math.cos(a + 1.9) * rr * 0.4, Math.sin(a + 1.9) * rr * 0.4)
      ctx.stroke()
    }
    ctx.restore()
  } else if (brand === 'gemini') {
    ctx.save()
    ctx.rotate(live ? Math.sin(T * 1.2) * 0.15 : 0)
    ctx.strokeStyle = frameCol
    ctx.fillStyle = rgba(primary, 0.2 * dm)
    ctx.lineWidth = isSel ? 1.3 : 1.1
    ctx.globalAlpha = 0.92 * dm
    traceAstroid(ctx, 0, 0, rr * 1.18, 0.24, 0)
    ctx.fill()
    ctx.stroke()
    ctx.strokeStyle = secondary
    ctx.lineWidth = 0.8
    ctx.globalAlpha = 0.68 * dm
    traceAstroid(ctx, 0, 0, rr * 0.72, 0.3, Math.PI / 4)
    ctx.stroke()
    ctx.restore()
  } else if (brand === 'grok') {
    ctx.strokeStyle = frameCol
    ctx.lineWidth = isSel ? 1.25 : 1.0
    ctx.globalAlpha = 0.86 * dm
    ctx.beginPath()
    ctx.arc(0, 0, rr * 0.82, -0.35, Math.PI * 0.86)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(0, 0, rr * 0.82, Math.PI * 1.12, Math.PI * 1.56)
    ctx.stroke()
    ctx.strokeStyle = secondary
    ctx.lineWidth = 1.35 * sk
    ctx.lineCap = 'round'
    ctx.globalAlpha = 0.95 * dm
    ctx.beginPath()
    ctx.moveTo(-rr * 1.05, rr * 0.88)
    ctx.lineTo(rr * 1.12, -rr * 0.94)
    ctx.stroke()
  } else if (brand === 'copilot') {
    ctx.strokeStyle = frameCol
    ctx.fillStyle = rgba(primary, 0.16 * dm)
    ctx.lineWidth = isSel ? 1.25 : 1.0
    ctx.globalAlpha = 0.9 * dm
    roundRectPath(ctx, -rr * 1.02, -rr * 0.56, rr * 2.04, rr * 1.12, rr * 0.55)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = secondary
    ctx.globalAlpha = 0.95 * dm
    for (const sx of [-rr * 0.36, rr * 0.36]) {
      ctx.beginPath()
      ctx.arc(sx, 0, 1.45 * sk, 0, TAU)
      ctx.fill()
    }
  } else if (brand === 'cursor') {
    ctx.save()
    ctx.rotate(live ? T * 0.25 : 0.2)
    ctx.strokeStyle = frameCol
    ctx.lineWidth = 0.95
    ctx.globalAlpha = 0.78 * dm
    traceRegularPolygon(ctx, 0, 0, rr * 0.95, 6, Math.PI / 6)
    ctx.stroke()
    ctx.restore()
    ctx.strokeStyle = NEURAL_PALETTE.ivory
    ctx.lineWidth = 1.1 * sk
    ctx.globalAlpha = 0.92 * dm
    ctx.beginPath()
    ctx.moveTo(-3.2 * sk, -4.2 * sk)
    ctx.lineTo(4.4 * sk, 0.3 * sk)
    ctx.lineTo(-0.3 * sk, 1.1 * sk)
    ctx.lineTo(-2.0 * sk, 4.9 * sk)
    ctx.closePath()
    ctx.stroke()
  } else {
    ctx.strokeStyle = isSel ? NEURAL_PALETTE.ivory : statusCol
    ctx.lineWidth = isAskStatus(n.status) || isSel ? 1.25 : 0.95
    ctx.globalAlpha = (isAskStatus(n.status) || isSel ? 0.88 : 0.65) * dm
    ctx.beginPath()
    ctx.arc(0, 0, rr, 0, TAU)
    ctx.stroke()
  }

  if (isSel && brand !== 'claude' && brand !== 'generic') {
    ctx.strokeStyle = NEURAL_PALETTE.ivory
    ctx.lineWidth = 1.15
    ctx.globalAlpha = 0.86 * dm
    ctx.beginPath()
    ctx.arc(0, 0, rr + 2.4 * sk, 0, TAU)
    ctx.stroke()
  }
  ctx.restore()
}

/** Draw a rotating Dual-Tone Split Pin-Lock reticle around a borrowed sub-agent shared between Origin and Caller Leads. */
export function drawPinLockReticle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  primary: string,
  secondary: string,
  T: number,
  live: boolean,
  alpha: number,
  originColor?: string,
): void {
  const rInner = radius + 4.2
  const rOuter = radius + 7.4
  const rot1 = live ? T * 1.15 : 0.45
  const rot2 = live ? -T * 0.85 : -0.35
  const lineageCol = originColor ?? secondary

  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  ctx.lineCap = 'round'

  ctx.strokeStyle = primary
  ctx.lineWidth = 1.45
  ctx.globalAlpha = 0.9 * alpha
  ctx.beginPath()
  ctx.arc(x, y, rInner, rot1, rot1 + 1.72)
  ctx.stroke()

  ctx.strokeStyle = lineageCol
  ctx.lineWidth = 1.45
  ctx.globalAlpha = 0.84 * alpha
  ctx.beginPath()
  ctx.arc(x, y, rInner, rot1 + Math.PI, rot1 + Math.PI + 1.72)
  ctx.stroke()

  ctx.strokeStyle = secondary
  ctx.lineWidth = 0.85
  ctx.globalAlpha = 0.62 * alpha
  for (let i = 0; i < 3; i++) {
    const a0 = rot2 + (i * TAU) / 3
    ctx.beginPath()
    ctx.arc(x, y, rOuter, a0, a0 + 0.68)
    ctx.stroke()
  }
  ctx.restore()
}

function drawWorkingAura(
  ctx: CanvasRenderingContext2D,
  n: NeuralNode,
  parent: NeuralNode,
  statusCol: string,
  T: number,
  live: boolean,
  rich: boolean,
  dm: number,
  dpr: number,
  k: number,
): void {
  const brandCol = n.brand !== 'generic' ? BRAND_META[n.brand].primary : statusCol
  const ph = hash01(`${n.id}au`) * TAU
  const parentAng = Math.atan2(parent.y - n.y, parent.x - n.x)
  const sk = k * n.orbitScale
  const effR = n.r * n.orbitScale

  ctx.globalCompositeOperation = 'lighter'
  if (n.status === 'running' || n.status === 'background') {
    const spd1 = n.act === 'command' ? 2.6 : n.act === 'search' ? 2.1 : n.act === 'edit' ? 1.85 : n.act === 'compacting' ? -1.25 : 1.65
    const spd2 = n.act === 'command' ? -1.9 : n.act === 'search' ? -1.45 : -1.2
    const rot1 = live ? T * spd1 + ph : ph
    const rot2 = live ? T * spd2 - ph * 0.5 : -ph * 0.5
    const rInner = effR + (n.act === 'compacting' && live ? (1 - ((T * 0.9) % 1)) * 4.5 : 3.0) * sk
    const rOuter = effR + 5.6 * sk

    ctx.lineCap = 'round'
    ctx.strokeStyle = statusCol
    ctx.lineWidth = 1.15 * sk
    ctx.globalAlpha = 0.72 * dm
    for (let i = 0; i < 3; i++) {
      const a0 = rot1 + (i * TAU) / 3
      ctx.beginPath()
      ctx.arc(n.x, n.y, rInner, a0, a0 + 1.15)
      ctx.stroke()
    }

    ctx.strokeStyle = brandCol
    ctx.lineWidth = 0.85 * sk
    ctx.globalAlpha = 0.52 * dm
    for (let i = 0; i < 2; i++) {
      const a0 = rot2 + i * Math.PI
      ctx.beginPath()
      ctx.arc(n.x, n.y, rOuter, a0, a0 + 0.95)
      ctx.stroke()
    }

    ctx.strokeStyle = mixHex(statusCol, '#ffffff', 0.35)
    ctx.lineWidth = 1.25 * sk
    ctx.globalAlpha = 0.78 * dm
    ctx.beginPath()
    ctx.arc(n.x, n.y, rOuter + 1.4 * sk, parentAng - 0.44, parentAng + 0.44)
    ctx.stroke()

    if (live) {
      const sparkCount = rich ? 3 : 2
      for (let i = 0; i < sparkCount; i++) {
        const ang = T * (i % 2 === 0 ? 2.4 : -2.1) + ph + (i * TAU) / sparkCount
        const sr = effR + (4.2 + (i % 2) * 2.2) * sk
        const sx = n.x + Math.cos(ang) * sr
        const sy = n.y + Math.sin(ang) * sr
        blit(ctx, pinS(i % 2 === 0 ? statusCol : brandCol, dpr), sx, sy, 9.5 * sk, 0.92 * dm)
      }
      const sip = ((T * 1.45 + ph) % 1 + 1) % 1
      const sipR = effR + 2.5 * sk + sip * 7.5 * sk
      blit(ctx, pinS(statusCol, dpr), n.x + Math.cos(parentAng) * sipR, n.y + Math.sin(parentAng) * sipR, 10 * sk, (1 - sip * 0.5) * 0.92 * dm)
    }
    return
  }

  if (n.status === 'thinking') {
    const rot = live ? T * 0.95 + ph : ph
    ctx.lineCap = 'round'
    ctx.strokeStyle = NEURAL_PALETTE.think
    ctx.lineWidth = 1.0 * sk
    ctx.globalAlpha = 0.58 * dm
    for (let i = 0; i < 2; i++) {
      const a0 = rot + i * Math.PI
      ctx.beginPath()
      ctx.arc(n.x, n.y, effR + 3.6 * sk, a0, a0 + 1.35)
      ctx.stroke()
    }
    if (live) {
      for (let i = 0; i < 2; i++) {
        const ang = T * (i === 0 ? 1.35 : -1.1) + ph + i * Math.PI
        const sr = effR + 4.8 * sk
        blit(ctx, pinS(i === 0 ? NEURAL_PALETTE.think : brandCol, dpr), n.x + Math.cos(ang) * sr, n.y + Math.sin(ang) * sr, 8.5 * sk, 0.85 * dm)
      }
    }
    return
  }

  if (n.status === 'sent' && live) {
    ctx.strokeStyle = NEURAL_PALETTE.sent
    ctx.lineWidth = 1.0 * sk
    for (let i = 0; i < 2; i++) {
      const q = ((T * 1.15) + i * 0.5 + ph * 0.1) % 1
      ctx.globalAlpha = 0.62 * q * dm
      ctx.beginPath()
      ctx.arc(n.x, n.y, effR + (1 - q) * 9 * sk, 0, TAU)
      ctx.stroke()
    }
  }
}

function renderOuterOrbitalTracks(
  ctx: CanvasRenderingContext2D,
  state: NeuralRenderState,
  T: number,
  live: boolean,
  sysDim: number,
  hemisphere: 'back' | 'front',
  hiddenNodeIds?: ReadonlySet<string>,
): void {
  const { model, cx, cy, rx, ry, narrow, viewTiltX, viewTiltY } = state
  if (model.solo) return
  const tracks = model.live.filter(
    n => n.kind !== 'lead' && (!n.parentId || n.parentId === model.lead.id) && !hiddenNodeIds?.has(n.id),
  )
  if (!tracks.length) return
  const isBack = hemisphere === 'back'
  ctx.globalCompositeOperation = 'lighter'
  ctx.lineWidth = isBack ? 0.65 : 1.05
  ctx.setLineDash(isBack ? [2, 5] : [])
  for (const n of tracks) {
    const col = n.brand !== 'generic' ? BRAND_META[n.brand].primary : '#ebe0c6'
    const effIncY = n.orbitIncY + (live ? Math.sin(T * 0.24 + n.ph) * 0.14 : 0)
    const steps = 44
    ctx.strokeStyle = col
    ctx.globalAlpha = (isBack ? 0.065 : 0.21) * sysDim
    ctx.beginPath()
    let open = false
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * TAU
      const [ox, oy, oz] = orbitPoint3D(cx, cy, rx, ry, narrow, n.orbitF, n.orbitIncX, effIncY, a, viewTiltX, viewTiltY)
      if (isBack ? oz < 0 : oz >= 0) {
        if (!open) { ctx.moveTo(ox, oy); open = true }
        else ctx.lineTo(ox, oy)
      } else {
        open = false
      }
    }
    ctx.stroke()
  }
  ctx.setLineDash([])
}

function renderOuterPass(
  ctx: CanvasRenderingContext2D,
  state: NeuralRenderState,
  T: number,
  live: boolean,
  rich: boolean,
  hoverId: string | null,
  selectedId: string | null,
  dimN: (id: string) => number,
  dimL: (l: NeuralLink) => number,
  dpr: number,
  hemisphere: 'back' | 'front',
  hiddenNodeIds?: ReadonlySet<string>,
): void {
  const { model, k, viewTiltX, viewTiltY } = state
  const isBack = hemisphere === 'back'

  ctx.globalCompositeOperation = 'lighter'
  for (const l of model.links) {
    if (hiddenNodeIds?.has(l.n.id)) continue
    if (isBack ? l.n.orbitZ >= 0 : l.n.orbitZ < 0) continue
    const depthFade = 0.36 + ((l.n.orbitZ + 1) * 0.5) * 0.64
    const dl = dimL(l) * depthFade
    const sway = live && rich ? Math.sin(T * 0.35 + l.seed * 8) * 0.038 : 0
    const bend = (l.bend + sway) * l.len
    const mx = (l.x0 + l.x1) / 2 + l.nx * bend
    const my = (l.y0 + l.y1) / 2 + l.ny * bend
    const quiet = l.kind === 'fray' ? 0.42 : l.kind === 'wait' ? 0.62 : 1

    ctx.strokeStyle = l.color
    ctx.globalAlpha = Math.min(1, (isBack ? 0.28 : 0.44) * dl * quiet)
    ctx.lineWidth = (isBack ? 0.72 : 1.05) * (0.85 + l.n.orbitScale * 0.15)
    if (l.kind === 'think' || l.kind === 'wait') ctx.setLineDash([3, 3])
    else if (l.kind === 'fray') ctx.setLineDash([2, 4])
    ctx.beginPath()
    ctx.moveTo(l.x0, l.y0)
    ctx.quadraticCurveTo(mx, my, l.x1, l.y1)
    ctx.stroke()
    ctx.setLineDash([])

    if (rich && l.kind !== 'fray') {
      const harm = live && (l.kind === 'converse' || l.kind === 'think' || l.kind === 'return')
        ? Math.sin(T * 4.2 + l.seed * 12) * 4.2 * k
        : 0
      const m2x = (l.x0 + l.x1) / 2 + l.nx * (bend * 0.55 + harm)
      const m2y = (l.y0 + l.y1) / 2 + l.ny * (bend * 0.55 + harm)
      ctx.strokeStyle = l.n.brand !== 'generic' && l.kind === 'converse'
        ? mixHex(l.color, BRAND_META[l.n.brand].primary, 0.45)
        : l.color
      ctx.globalAlpha = Math.min(1, (harm ? 0.24 : 0.12) * dl * quiet)
      ctx.lineWidth = harm ? 0.72 : 0.5
      ctx.beginPath()
      ctx.moveTo(l.x0, l.y0)
      ctx.quadraticCurveTo(m2x, m2y, l.x1, l.y1)
      ctx.stroke()

      if (harm && l.kind === 'converse') {
        for (let sp = 0; sp < 2; sp++) {
          const tSp = 1 - (((T * 0.85 + l.seed + sp * 0.5) % 1 + 1) % 1)
          const [sx, sy] = quadPt(l, m2x, m2y, tSp)
          blit(ctx, pinS(l.color, dpr), sx, sy, 8.5 * k * l.n.orbitScale, 0.72 * Math.min(1.2, dl))
        }
      }
    }

    if (live || l.kind === 'converse' || l.kind === 'return') {
      const pul = pulsesFor(l, T)
      for (const h of pul) {
        if (h.p !== undefined && h.dir !== undefined) {
          const amp = (h.small ? 0.55 : h.soft ? 0.65 : 1) * Math.min(1.2, dl)
          drawStreak(ctx, l, mx, my, clamp(h.p, 0, 1), h.dir, h.color, h.small ? 0.09 : 0.15, (h.small ? 0.75 : 1) * k * l.n.orbitScale, amp, dpr)
        } else if (h.q !== undefined && live) {
          const targetNode = h.ripple === 'n' ? l.n : l.p
          ctx.globalAlpha = (h.faint ? 0.25 : 0.48) * Math.pow(1 - h.q, 1.6) * Math.min(1.2, dl)
          ctx.strokeStyle = h.color
          ctx.lineWidth = 0.95
          ctx.beginPath()
          ctx.arc(targetNode.x, targetNode.y, targetNode.r * targetNode.orbitScale + 2 + h.q * 13 * k, 0, TAU)
          ctx.stroke()
        }
      }
    }
  }

  const orderedNodes = model.live
    .filter(n => n.kind !== 'lead' && !hiddenNodeIds?.has(n.id) && (isBack ? n.orbitZ < 0 : n.orbitZ >= 0))
    .sort((a, b) => a.orbitZ - b.orbitZ)

  if (!model.solo && orderedNodes.length) {
    ctx.lineCap = 'round'
    for (const n of orderedNodes) {
      const c = statusColor(n.status)
      const depthFade = 0.36 + ((n.orbitZ + 1) * 0.5) * 0.64
      const dm = (isAskStatus(n.status) ? Math.max(0.65, dimN(n.id)) : dimN(n.id)) * depthFade
      const effIncY = n.orbitIncY + (live ? Math.sin(T * 0.24 + n.ph) * 0.14 : 0)
      for (let s = 0; s < 14; s++) {
        const a0 = n.curAng - 0.52 * n.orbitDir * (1 - s / 14)
        const a1 = n.curAng - 0.52 * n.orbitDir * (1 - (s + 1) / 14) - (s === 13 ? 0.03 * n.orbitDir : 0)
        const [wx0, wy0] = orbitPoint3D(state.cx, state.cy, state.rx, state.ry, state.narrow, n.orbitF, n.orbitIncX, effIncY, a0, viewTiltX, viewTiltY)
        const [wx1, wy1] = orbitPoint3D(state.cx, state.cy, state.rx, state.ry, state.narrow, n.orbitF, n.orbitIncX, effIncY, a1, viewTiltX, viewTiltY)
        const q = (s + 1) / 14
        ctx.strokeStyle = c
        ctx.globalAlpha = 0.38 * q * q * dm
        ctx.lineWidth = (0.45 + 0.85 * q) * k * n.orbitScale
        ctx.beginPath()
        ctx.moveTo(wx0, wy0)
        ctx.lineTo(wx1, wy1)
        ctx.stroke()
      }
    }
  }

  for (const n of orderedNodes) {
    const c = statusColor(n.status)
    const brandCol = n.brand !== 'generic' ? BRAND_META[n.brand].primary : c
    const isSel = selectedId === n.id || hoverId === n.id
    const depthFade = 0.36 + ((n.orbitZ + 1) * 0.5) * 0.64
    const dm = (isAskStatus(n.status) ? Math.max(0.65, dimN(n.id)) : dimN(n.id)) * depthFade
    const ph = hash01(n.id) * TAU
    const br = live ? Math.sin(T * 1.4 + ph) : 0.35
    const sk = k * n.orbitScale
    const effR = n.r * n.orbitScale

    ctx.globalCompositeOperation = 'lighter'
    if (isAskStatus(n.status)) {
      blit(ctx, glowS(NEURAL_PALETTE.ask, dpr), n.x, n.y, 76 * sk * (1 + 0.06 * br), 0.42 * dm)
      ctx.strokeStyle = NEURAL_PALETTE.ask
      ctx.lineWidth = 0.95
      for (let i = 0; i < 3; i++) {
        const q = ((T / 2.8) + i / 3) % 1
        ctx.globalAlpha = 0.56 * Math.pow(1 - q, 1.7) * dm
        ctx.beginPath()
        ctx.arc(n.x, n.y, effR + q * 24 * sk, 0, TAU)
        ctx.stroke()
      }
    } else {
      blit(ctx, glowS(brandCol, dpr), n.x, n.y, (isSel ? 54 : 38) * sk * (1 + 0.05 * br), (n.status === 'failed' ? 0.18 : 0.28) * dm)
    }

    blit(ctx, pinS(brandCol, dpr), n.x, n.y, (n.kind === 'sub' ? 20 : 17) * sk * (isSel ? 1.2 : 1), 0.95 * dm)
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = dm
    ctx.fillStyle = n.status === 'failed' ? c : mixHex(brandCol, '#ffffff', 0.65)
    ctx.beginPath()
    ctx.arc(n.x, n.y, (n.kind === 'sub' ? 3.2 : 2.6) * sk, 0, TAU)
    ctx.fill()

    if (n.status === 'failed') {
      ctx.globalCompositeOperation = 'lighter'
      ctx.strokeStyle = NEURAL_PALETTE.fail
      ctx.lineWidth = 1.05
      ctx.globalAlpha = 0.7 * dm
      for (let i = 0; i < 3; i++) {
        const a0 = ph + (i * TAU) / 3
        ctx.beginPath()
        ctx.arc(n.x, n.y, effR, a0, a0 + 1.3)
        ctx.stroke()
      }
      ctx.beginPath()
      ctx.moveTo(n.x - 4 * sk, n.y - 4 * sk)
      ctx.lineTo(n.x + 4 * sk, n.y + 4 * sk)
      ctx.moveTo(n.x + 4 * sk, n.y - 4 * sk)
      ctx.lineTo(n.x - 4 * sk, n.y + 4 * sk)
      ctx.stroke()
    } else {
      drawBrandNodeGlyph(ctx, n, c, isSel, T, live, br, dm, k)
      const parent = (n.parentId ? model.byId.get(n.parentId) : null) ?? model.lead
      drawWorkingAura(ctx, n, parent, c, T, live, rich, dm, dpr, k)
    }
  }
}

export function renderNeuralFrame(
  ctx: CanvasRenderingContext2D,
  state: NeuralRenderState,
  time: number,
  motion: NeuralMotion,
  hoverId: string | null,
  selectedId: string | null,
  dpr: number,
  opts?: { sysDim?: number; skipPills?: boolean; hiddenNodeIds?: ReadonlySet<string> },
): PlacedPill[] {
  const sysDim = opts?.sysDim ?? 1
  const live = motion !== 'still'
  const rich = motion === 'full'
  const T = live ? time : STILL_T
  const focusId = hoverId ?? selectedId
  const fam = lineage(state.model, focusId)
  const dimN = (id: string) => (!fam ? 1 : fam.has(id) ? 1 : 0.16) * sysDim
  const dimL = (l: NeuralLink) => (!fam ? 1 : fam.has(l.id) && fam.has(l.p.id) ? 1.3 : 0.13) * sysDim

  updateNeuralOrbits(state, T, live)

  if (state.emerges.length) {
    const emergingIds = new Set<string>()
    for (const em of state.emerges) {
      const e = 1 - Math.pow(1 - clamp(em.p, 0, 1), 3)
      const dx = em.node.x - em.startX, dy = em.node.y - em.startY, dist = Math.hypot(dx, dy) || 1
      const arcOffset = Math.sin(e * Math.PI) * Math.min(28 * state.k, dist * 0.22)
      em.node.x = em.startX + dx * e + (-dy / dist) * arcOffset
      em.node.y = em.startY + dy * e + (dx / dist) * arcOffset
      emergingIds.add(em.id)
    }
    for (const l of state.model.links) {
      if (!emergingIds.has(l.n.id) && !emergingIds.has(l.p.id)) continue
      const dx = l.n.x - l.p.x, dy = l.n.y - l.p.y, len = Math.hypot(dx, dy) || 1
      const ux = dx / len, uy = dy / len
      const pad0 = l.p.kind === 'lead' ? 13 * state.k : l.p.r * l.p.orbitScale + 3
      const pad1 = l.n.r * l.n.orbitScale + 4
      l.x0 = l.p.x + ux * pad0
      l.y0 = l.p.y + uy * pad0
      l.x1 = l.n.x - ux * pad1
      l.y1 = l.n.y - uy * pad1
      l.len = Math.hypot(l.x1 - l.x0, l.y1 - l.y0)
      l.nx = -uy * l.side
      l.ny = ux * l.side
    }
  }

  projectShell(state, T, live)

  // Depth-sorted 3D sandwich: back tracks -> back outer nodes -> back shell -> lead core -> front shell -> front tracks -> front outer nodes
  renderOuterOrbitalTracks(ctx, state, T, live, sysDim, 'back', opts?.hiddenNodeIds)
  renderOuterPass(ctx, state, T, live, rich, hoverId, selectedId, dimN, dimL, dpr, 'back', opts?.hiddenNodeIds)
  renderShellHalf(ctx, state, T, live, rich, fam, focusId, dpr, sysDim, 'back')
  renderLeadCore(ctx, state, T, live, fam, dpr, sysDim)
  renderShellHalf(ctx, state, T, live, rich, fam, focusId, dpr, sysDim, 'front')
  renderSiphonAccretion(ctx, state, T, live, rich, dpr, sysDim)
  renderOuterOrbitalTracks(ctx, state, T, live, sysDim, 'front', opts?.hiddenNodeIds)
  renderOuterPass(ctx, state, T, live, rich, hoverId, selectedId, dimN, dimL, dpr, 'front', opts?.hiddenNodeIds)

  const { model, k } = state
  if (model.solo && isMovingStatus(model.lead.status)) {
    const sc = model.lead.status === 'thinking' ? NEURAL_PALETTE.think : statusColor(model.lead.status)
    ctx.globalCompositeOperation = 'lighter'
    for (const [f, spd, ph0] of [[0.98, 0.22, 0.5], [1.18, -0.14, 3.6]] as const) {
      const a = T * spd + ph0
      const sx = state.cx + model.shell.r * f * Math.cos(a)
      const sy = state.cy + model.shell.r * f * 0.45 * Math.sin(a)
      blit(ctx, pinS(sc, dpr), sx, sy, 14 * k, 0.85 * sysDim)
    }
  }

  renderMerges(ctx, state, T, dpr, sysDim)
  renderEmerges(ctx, state, dpr, sysDim)
  renderLeadEffects(ctx, state, T, dpr, sysDim)

  const visiblePills = computeVisibleLabels(state, focusId, dpr)
  if (!opts?.skipPills) drawPlacedPills(ctx, visiblePills)

  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = 1
  return visiblePills
}

export function drawPlacedPills(ctx: CanvasRenderingContext2D, visiblePills: readonly PlacedPill[]): void {
  ctx.globalCompositeOperation = 'source-over'
  for (const pill of visiblePills) {
    const { node: n, sprite: sp, x, y, w, h } = pill
    const effR = n.r * n.orbitScale
    if (n.kind !== 'lead') {
      const lx = clamp(n.x, x + 2, x + w - 2)
      const ly = clamp(n.y, y + 2, y + h - 2)
      const dx = lx - n.x, dy = ly - n.y, dist = Math.hypot(dx, dy)
      if (dist > effR + 3) {
        const sx = n.x + (dx / dist) * (effR + 2)
        const sy = n.y + (dy / dist) * (effR + 2)
        ctx.strokeStyle = n.kind === 'dust'
          ? (n.brand !== 'generic' ? BRAND_META[n.brand].primary : NEURAL_PALETTE.settle)
          : statusColor(n.status)
        ctx.lineWidth = 0.75
        ctx.globalAlpha = 0.55
        ctx.beginPath()
        ctx.moveTo(sx, sy)
        ctx.lineTo(lx, ly)
        ctx.stroke()
      }
    }
    ctx.globalAlpha = 1
    ctx.drawImage(sp.c, x, y, w, h)
  }
}

export function hitNeuralNode(state: NeuralRenderState, x: number, y: number, pills: readonly PlacedPill[]): string | null {
  // Check front-hemisphere outer workers before back-hemisphere workers so 3D foreground nodes win clicks.
  const frontOuter = state.model.live.filter(n => n.kind !== 'lead' && n.orbitZ >= 0).sort((a, b) => b.orbitZ - a.orbitZ)
  for (const n of frontOuter) {
    const d = Math.hypot(n.x - x, n.y - y)
    if (d < n.r * Math.max(0.85, n.orbitScale) + 11) return n.id
  }

  for (const pill of pills) {
    if (x >= pill.x && x <= pill.x + pill.w && y >= pill.y && y <= pill.y + pill.h) return pill.node.id
  }

  let frontVert: NeuralNode | null = null
  let frontDist = Infinity
  for (const v of state.model.shell.verts) {
    if (v.decorative || v.merging) continue
    const d = Math.hypot(v.x - x, v.y - y)
    if (d < 8 && (d < frontDist || (frontVert && v.z > frontVert.z && d < 9))) {
      frontDist = d
      frontVert = v
    }
  }
  if (frontVert && frontVert.z >= 0) return frontVert.id

  const backOuter = state.model.live.filter(n => n.kind !== 'lead' && n.orbitZ < 0).sort((a, b) => b.orbitZ - a.orbitZ)
  for (const n of backOuter) {
    const d = Math.hypot(n.x - x, n.y - y)
    if (d < n.r * Math.max(0.85, n.orbitScale) + 11) return n.id
  }

  if (frontVert) return frontVert.id
  if (Math.hypot(state.cx - x, state.cy - y) < 18 * state.k) return state.model.lead.id
  return null
}

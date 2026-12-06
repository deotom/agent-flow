import type { OrbOverview } from '@/lib/orb-model'
import type { OrbAudioFrame } from './orb-audio'
import { NEURAL_PALETTE, TAU, clamp, rgba } from '../agent-visualizer/canvas/neural-shell/types'
import { blit, glowS, offscreenSprite, roundRectPath } from '../agent-visualizer/canvas/neural-shell/sprites'

const ORB_PEDESTAL_SPRITE_TOP = 104
const SPRITE_W = 240
const SPRITE_H = 58

export interface OrbPedestalText {
  heading: string
  detail: string
}

/** Check whether pointer offset (dx, dy from Orb CENTER) lies within the Silk Glass Dock hit region. */
export function isPointInOrbPedestal(dx: number, dy: number, dockedBottom: boolean): boolean {
  if (dockedBottom) {
    return dy >= 120 && dy <= 162 && Math.abs(dx) <= 92 + ((dy - 120) / 42) * 16
  }
  return dy >= 120 && dy <= 156 && Math.abs(dx) <= 92
}

/** Format heading and status line for the Orb pedestal readout. */
export function formatOrbPedestalText(overview: OrbOverview): OrbPedestalText {
  if (overview.standby) {
    return { heading: 'All quiet', detail: 'Click to prompt' }
  }
  if (overview.teams.length === 1) {
    return {
      heading: overview.teams[0].title || 'Team',
      detail: overview.alert === 'waiting'
        ? `${overview.totalNeedsYou} need you`
        : overview.alert === 'failed'
        ? `${overview.totalFailed} failed`
        : overview.line.replace(/^›\s*/, ''),
    }
  }
  const linkedExtra = Math.max(0, overview.teams.length - overview.workingTeams)
  return {
    heading: linkedExtra > 0 && overview.workingTeams > 0
      ? `${overview.workingTeams} active · +${linkedExtra} linked`
      : `${overview.teams.length} active teams`,
    detail: overview.alert === 'waiting'
      ? `${overview.totalNeedsYou} need you`
      : overview.alert === 'failed'
      ? `${overview.totalFailed} with failures`
      : overview.totalWorkingWorkers > 0
      ? `${overview.totalWorkingWorkers} sub-agents working`
      : 'Leads working',
  }
}

function fitTextOnCtx(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  const characters = Array.from(text)
  if (characters.length <= 1) return text
  let lo = 1
  let hi = characters.length - 1
  let best = 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (ctx.measureText(`${characters.slice(0, mid).join('')}…`).width <= maxWidth) {
      best = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return `${characters.slice(0, best).join('')}…`
}

function traceDockedSilkTab(g: CanvasRenderingContext2D, closed: boolean): void {
  g.beginPath()
  g.moveTo(-104, 162)
  g.bezierCurveTo(-93, 162, -90, 136, -80, 128)
  g.quadraticCurveTo(-76, 124, -72, 124)
  g.lineTo(72, 124)
  g.quadraticCurveTo(76, 124, 80, 128)
  g.bezierCurveTo(90, 136, 93, 162, 104, 162)
  if (closed) g.closePath()
}

function pedestalSprite(color: string, dockedBottom: boolean, standby: boolean, dpr: number) {
  const key = `silk:${dockedBottom ? 'dock' : 'float'}:${standby ? 'sb' : 'live'}:${color}`
  return offscreenSprite(key, SPRITE_W, SPRITE_H, dpr, g => {
    g.save()
    g.translate(SPRITE_W / 2, -ORB_PEDESTAL_SPRITE_TOP)

    if (dockedBottom) {
      // Subtle ambient glass light polish above the top hairline
      g.save()
      g.beginPath()
      g.rect(-SPRITE_W / 2, ORB_PEDESTAL_SPRITE_TOP, SPRITE_W, 124 - ORB_PEDESTAL_SPRITE_TOP)
      g.clip()
      g.translate(0, 124)
      g.scale(1, 0.24)
      const gloss = g.createRadialGradient(0, 0, 2, 0, 0, 48)
      gloss.addColorStop(0, rgba(color, standby ? 0.10 : 0.14))
      gloss.addColorStop(1, rgba(color, 0))
      g.fillStyle = gloss
      g.beginPath()
      g.arc(0, 0, 48, 0, TAU)
      g.fill()
      g.restore()

      // Sleek translucent smoked-glass Fluent tab merging cleanly into the taskbar
      const fill = g.createLinearGradient(0, 124, 0, 162)
      fill.addColorStop(0, 'rgba(14, 17, 20, 0.78)')
      fill.addColorStop(0.62, 'rgba(18, 21, 24, 0.85)')
      fill.addColorStop(1, 'rgba(22, 24, 26, 0.90)')
      traceDockedSilkTab(g, true)
      g.fillStyle = fill
      g.fill()

      // Open frosted-glass top/side hairline rim (no bottom seam)
      const rim = g.createLinearGradient(0, 124, 0, 162)
      rim.addColorStop(0, 'rgba(255, 255, 255, 0.20)')
      rim.addColorStop(0.7, 'rgba(255, 255, 255, 0.06)')
      rim.addColorStop(1, 'rgba(255, 255, 255, 0)')
      traceDockedSilkTab(g, false)
      g.strokeStyle = rim
      g.lineWidth = 1
      g.stroke()
    } else {
      // Closed floating translucent glass pill when dragged away from the taskbar
      const fill = g.createLinearGradient(0, 123, 0, 155)
      fill.addColorStop(0, 'rgba(14, 17, 20, 0.78)')
      fill.addColorStop(0.62, 'rgba(18, 21, 24, 0.85)')
      fill.addColorStop(1, 'rgba(15, 17, 20, 0.90)')
      roundRectPath(g, -88, 123, 176, 32, 11)
      g.fillStyle = fill
      g.fill()

      roundRectPath(g, -88, 123, 176, 32, 11)
      g.strokeStyle = 'rgba(255, 255, 255, 0.18)'
      g.lineWidth = 1
      g.stroke()
    }

    g.restore()
  })
}

/** Colour per band, low -> high: warm bass, teal mids, violet/pink treble. */
export const ORB_SPARK_COLORS = ['#ffb14a', '#ff8a5b', '#ffd36b', '#7cf0c8', '#3fd8e0', '#5fb4ff', '#8f8bff', '#c58cff', '#ff8ad8'] as const
const SPARKS_PER_BAND = 2
/** Radius of the Orb's geodesic shell (orb-constellation SHELL_R): motes enter it and run along its rim. */
const SHELL_RIM = 68
const RISE_SHARE = 0.28

export interface OrbSpark { x: number; y: number; r: number; alpha: number; color: string }

/** Cheap deterministic hash in [0, 1) so every mote gets its own timing and path. */
const hash01 = (n: number) => { const s = Math.sin(n * 12.9898 + 78.233) * 43758.5453; return s - Math.floor(s) }

/**
 * Energy motes: each one shoots up from the dock ridge, enters the bottom of the Orb's shell and then
 * flows along the rim up one side, fading as it becomes part of the Orb. Pure function of time
 * (nothing stored between frames); deliberately sparse and dim; silence returns [].
 */
export function orbPedestalSparks(audio: OrbAudioFrame | null, T: number): OrbSpark[] {
  if (!audio || !audio.active || !audio.bands.length) return []
  const n = audio.bands.length
  const order = [8, 6, 4, 2, 0, 1, 3, 5, 7]
  const sparks: OrbSpark[] = []
  for (let lane = 0; lane < n; lane++) {
    const band = Math.min(order[lane] ?? lane, n - 1)
    const level = clamp(audio.bands[band] ?? 0, 0, 1)
    // Level only sets brightness; skipping lanes or tying speed to it made motes pop and jump between frames.
    if (level < 0.02) continue
    const laneX = (lane - (n - 1) / 2) * 7
    for (let k = 0; k < SPARKS_PER_BAND; k++) {
      const id = band * 17 + k * 5 + 1
      const h1 = hash01(id), h2 = hash01(id + 0.5)
      const life = T * (0.32 + h1 * 0.14) + h2
      const p = life - Math.floor(life)
      const spawn = hash01(id + Math.floor(life) * 3.1)
      const x0 = laneX + (spawn - 0.5) * 8
      const side = x0 === 0 ? (spawn < 0.5 ? -1 : 1) : Math.sign(x0)
      const entry = Math.PI / 2 - side * (0.12 + Math.min(0.5, Math.abs(x0) / 60))
      const rim = SHELL_RIM * (0.94 + h1 * 0.08)
      let x: number, y: number, alpha: number
      if (p < RISE_SHARE) {
        // Quick rise from the ridge to the entry point at the bottom of the shell.
        const q = p / RISE_SHARE
        const e = q * q * (3 - 2 * q)
        x = x0 + (Math.cos(entry) * rim - x0) * e
        y = 124 + (Math.sin(entry) * rim - 124) * e
        alpha = Math.min(1, q * 2.5)
      } else {
        // Flow along the rim up one side, decelerating and fading into the Orb.
        const q = (p - RISE_SHARE) / (1 - RISE_SHARE)
        const sweep = (1 - (1 - q) * (1 - q)) * (1.1 + h2 * 0.9)
        const theta = entry - side * sweep
        x = Math.cos(theta) * rim
        y = Math.sin(theta) * rim
        alpha = 1 - q
      }
      const glow = clamp((level - 0.02) / 0.3, 0, 1)
      sparks.push({ x, y, r: 1.2, alpha: alpha * glow * (0.3 + level * 0.45), color: ORB_SPARK_COLORS[band % ORB_SPARK_COLORS.length] })
    }
  }
  return sparks
}

function paintOrbPedestalSparks(
  ctx: CanvasRenderingContext2D,
  overview: OrbOverview,
  sparks: readonly OrbSpark[],
  dpr: number,
  mode: 'full' | 'crisp' | 'bloom',
): void {
  if (!sparks.length) return
  const dim = overview.alert === 'waiting' || overview.alert === 'failed' ? 0.45 : 1
  ctx.save()
  const baseAlpha = ctx.globalAlpha
  if (mode === 'crisp') {
    ctx.globalCompositeOperation = 'source-over'
    for (const s of sparks) {
      if (s.alpha < 0.02) continue
      ctx.globalAlpha = Math.min(1, s.alpha * 1.15 * dim) * baseAlpha
      ctx.fillStyle = s.color
      ctx.beginPath()
      ctx.arc(s.x, s.y, s.r * 0.95, 0, TAU)
      ctx.fill()
    }
  } else {
    ctx.globalCompositeOperation = 'lighter'
    for (const s of sparks) {
      if (s.alpha < 0.02) continue
      blit(ctx, glowS(s.color, dpr), s.x, s.y, 8 + s.r * 5, Math.min(0.6, s.alpha * 0.7) * dim * baseAlpha)
      if (mode === 'full') {
        ctx.globalAlpha = Math.min(1, s.alpha * dim) * baseAlpha
        ctx.fillStyle = s.color
        ctx.beginPath()
        ctx.arc(s.x, s.y, s.r * 0.6, 0, TAU)
        ctx.fill()
      }
    }
  }
  ctx.restore()
}

/** Draw rising dock energy motes in full (direct), crisp (keyline silhouette), or bloom (additive glow) mode. */
export function drawOrbPedestalSparks(
  ctx: CanvasRenderingContext2D,
  overview: OrbOverview,
  audio: OrbAudioFrame | null,
  timeSec: number,
  dpr = 1,
  mode: 'full' | 'crisp' | 'bloom' = 'full',
): void {
  const sparks = orbPedestalSparks(audio, timeSec)
  paintOrbPedestalSparks(ctx, overview, sparks, dpr, mode)
}

export function drawOrbPedestal(
  ctx: CanvasRenderingContext2D,
  overview: OrbOverview,
  color: string,
  dpr = 1,
  dockedBottom = true,
  audio: OrbAudioFrame | null = null,
  timeSec = 0,
  drawSparks = true,
): void {
  const sprite = pedestalSprite(color, dockedBottom, overview.standby, dpr)
  const { heading, detail } = formatOrbPedestalText(overview)

  ctx.save()
  const baseAlpha = ctx.globalAlpha

  // 1. Static cached Silk Glass Dock tab / pill
  ctx.globalCompositeOperation = 'source-over'
  ctx.drawImage(sprite.c, -SPRITE_W / 2, ORB_PEDESTAL_SPRITE_TOP, SPRITE_W, SPRITE_H)

  // 2. Top edge hairline (always), plus multicoloured energy sparks rising into the Orb while there is sound.
  const sparks = orbPedestalSparks(audio, timeSec)
  ctx.globalAlpha = baseAlpha
  ctx.strokeStyle = rgba(color, (overview.standby ? 0.44 : 0.68) * (sparks.length ? 0.7 : 1))
  ctx.lineWidth = 1.4
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(-40, 124.5)
  ctx.lineTo(40, 124.5)
  ctx.stroke()
  if (drawSparks && sparks.length) {
    paintOrbPedestalSparks(ctx, overview, sparks, dpr, 'full')
  }

  // 3. Crisp centered 2-line telemetry readout inlaid in the glass tab
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = baseAlpha
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = '700 11.5px Segoe UI, system-ui, sans-serif'
  ctx.fillStyle = NEURAL_PALETTE.ivory
  ctx.fillText(fitTextOnCtx(ctx, heading, 156), 0, dockedBottom ? 138 : 134)
  ctx.font = '10.5px Segoe UI, system-ui, sans-serif'
  ctx.fillStyle = color
  ctx.fillText(fitTextOnCtx(ctx, detail, 162), 0, dockedBottom ? 152 : 147)

  ctx.restore()
}

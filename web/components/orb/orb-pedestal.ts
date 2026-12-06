import type { OrbOverview } from '@/lib/orb-model'
import type { OrbAudioFrame } from './orb-audio'
import { NEURAL_PALETTE, TAU, clamp, mixHex, rgba } from '../agent-visualizer/canvas/neural-shell/types'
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
const SPARKS_PER_BAND = 1
/** Radius of the Orb's geodesic shell (orb-constellation SHELL_R): motes enter it and run along its rim. */
const SHELL_RIM = 68
/** Where motes leave the dock ridge (y in Orb space). */
const RIDGE_Y = 124
/** Arc-length samples per curve; a few dozen points per frame, smooth to the eye. */
const CURVE_SAMPLES = 12

/** A drawn mote. `flare` (0..1) adds a tiny four-point twinkle; dust and glints have no tail (tx, ty = x, y). */
export interface OrbSpark { x: number; y: number; tx: number; ty: number; r: number; alpha: number; color: string; flare?: number }

/** Cheap deterministic hash in [0, 1) so every mote gets its own timing and path. */
const hash01 = (n: number) => { const s = Math.sin(n * 12.9898 + 78.233) * 43758.5453; return s - Math.floor(s) }

type Point = { x: number; y: number }
interface Curve { p0: Point; p1: Point; p2: Point; p3: Point; lengths: number[]; length: number }

function curvePoint(c: Curve, t: number): Point {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t
  return { x: a * c.p0.x + b * c.p1.x + d * c.p2.x + e * c.p3.x, y: a * c.p0.y + b * c.p1.y + d * c.p2.y + e * c.p3.y }
}
function makeCurve(p0: Point, p1: Point, p2: Point, p3: Point): Curve {
  const c: Curve = { p0, p1, p2, p3, lengths: [0], length: 0 }
  let prev = p0
  for (let i = 1; i <= CURVE_SAMPLES; i++) {
    const pt = curvePoint(c, i / CURVE_SAMPLES)
    c.lengths.push(c.lengths[i - 1] + Math.hypot(pt.x - prev.x, pt.y - prev.y))
    prev = pt
  }
  c.length = c.lengths[CURVE_SAMPLES]
  return c
}
/** The point `d` along the curve (by distance, so speed stays even along it). */
function curveAt(c: Curve, d: number): Point {
  let i = 1
  while (i < CURVE_SAMPLES && c.lengths[i] < d) i++
  const span = c.lengths[i] - c.lengths[i - 1] || 1
  return curvePoint(c, clamp((i - 1 + (d - c.lengths[i - 1]) / span) / CURVE_SAMPLES, 0, 1))
}

/**
 * Rim runner: a curve that leaves the ridge straight up and meets the glass edge along the edge's own direction,
 * then runs round the edge. The join keeps direction and speed, so there is no stop and no sideways snap.
 */
interface RimPath { rise: Curve; entry: number; side: number; rim: number }
function rimPath(x0: number, side: number, lift: number, rim: number): RimPath {
  // Entry partway up the edge, where it already heads outward and up, so the bend from the vertical rise is gentle.
  const entry = Math.PI / 2 - side * lift
  const p3 = { x: Math.cos(entry) * rim, y: Math.sin(entry) * rim }
  const tx = side * Math.sin(entry), ty = -side * Math.cos(entry)
  const chord = Math.hypot(p3.x - x0, p3.y - RIDGE_Y)
  // Keep the second handle on the mote's own side of x = 0, so the rise never crosses the middle.
  const k2 = Math.min(chord * 0.42, Math.abs(p3.x) / Math.max(0.2, Math.abs(tx)) * 0.85)
  return { rise: makeCurve({ x: x0, y: RIDGE_Y }, { x: x0, y: RIDGE_Y - chord * 0.38 }, { x: p3.x - tx * k2, y: p3.y - ty * k2 }, p3), entry, side, rim }
}
function rimAt(path: RimPath, d: number): Point & { theta: number | null } {
  if (d < path.rise.length) return { ...curveAt(path.rise, Math.max(0, d)), theta: null }
  const theta = path.entry - path.side * ((d - path.rise.length) / path.rim)
  return { x: Math.cos(theta) * path.rim, y: Math.sin(theta) * path.rim, theta }
}

/** Sonar tempo: a ring leaves the shell whenever T * ORB_SONAR_RATE is a whole number (see orbSonarRings). */
export const ORB_SONAR_RATE = 1.7
/** How hard each sonar pulse pushes the rim runners. Kept gentle: a strong surge twice a second reads as stutter. */
const PULSE_SURGE = 0.16
/** Share of a lap a rim runner travels round the glass edge over its life. */
const RIM_LAPS = 0.82
/** Share of a mote's life spent scattering into dust. */
const DISSOLVE_SHARE = 0.30
/** Dust grains per mote: offsets along the rim (radians) and sideways drift (px). */
const DUST = [[-0.28, 2.0], [-0.12, -1.4], [0.10, 1.1], [0.24, -2.0]] as const
/** Glints a rim runner leaves behind it (seconds behind the head). */
const GLINTS = [0.14, 0.30, 0.48] as const

/** Distance factor travelled `t` seconds after leaving the dock at `spawnT`; speed peaks as each sonar ring launches. */
function pulsedTravel(spawnT: number, t: number): number {
  const w = TAU * ORB_SONAR_RATE
  return t + PULSE_SURGE * (Math.sin(w * (spawnT + t)) - Math.sin(w * spawnT)) / w
}
/** A smooth twinkle per mote: never random flicker, so it shimmers instead of strobing. */
const twinkle = (T: number, phase: number, rate: number) => 0.5 + 0.5 * Math.sin(TAU * (T * rate + phase))

/**
 * Energy motes from the dock: all curve smoothly onto the Orb's glass edge and orbit along it with the
 * sonar pulse, twinkling with subtle glints before scattering into fine dust along the rim.
 * Pure function of time (nothing stored between frames); silence returns [].
 */
export function orbPedestalSparks(audio: OrbAudioFrame | null, T: number): OrbSpark[] {
  if (!audio || !audio.active || !audio.bands.length) return []
  const n = audio.bands.length
  const order = [8, 6, 4, 2, 0, 1, 3, 5, 7]
  const sparks: OrbSpark[] = []
  const beat = 0.5 + 0.5 * Math.cos(TAU * ORB_SONAR_RATE * T)
  for (let lane = 0; lane < n; lane++) {
    const band = Math.min(order[lane] ?? lane, n - 1)
    const level = clamp(audio.bands[band] ?? 0, 0, 1)
    // Level only sets brightness and size; skipping lanes or tying speed to it made motes pop and jump between frames.
    if (level < 0.02) continue
    const laneX = (lane - (n - 1) / 2) * 7
    const color = ORB_SPARK_COLORS[band % ORB_SPARK_COLORS.length]
    const glow = clamp((level - 0.02) / 0.22, 0, 1)
    const r = 1.15 + level * 0.5
    for (let k = 0; k < SPARKS_PER_BAND; k++) {
      const id = band * 17 + k * 5 + 1
      const h1 = hash01(id), h2 = hash01(id + 0.5)
      const rate = 0.28 + h1 * 0.12
      const duration = 1 / rate
      const life = T * rate + h2
      const p = life - Math.floor(life)
      const age = p * duration
      const spawnT = T - age
      const cycle = Math.floor(life)
      const spawn = hash01(id + cycle * 3.1)
      const x0 = laneX + (spawn - 0.5) * 8
      const side = x0 === 0 ? (spawn < 0.5 ? -1 : 1) : Math.sign(x0)
      const rim = SHELL_RIM * (0.96 + h1 * 0.06)
      const fadeIn = Math.min(1, age / 0.25)
      const dissolve = clamp((p - (1 - DISSOLVE_SHARE)) / DISSOLVE_SHARE, 0, 1)
      const melt = dissolve * dissolve * (3 - 2 * dissolve)
      const shimmer = twinkle(T, h2 + k * 0.37, 2.4 + h1 * 2.0)
      const base = clamp(fadeIn * glow * (0.48 + level * 0.52) * (0.65 + 0.20 * beat + 0.15 * shimmer), 0, 1)
      const scatter = base * Math.sin(Math.PI * Math.min(1, dissolve * 1.15)) * 0.72

      // Rim runner: rise, curve onto the glass edge and run round it with the sonar pulse.
      const lift = 0.34 + Math.min(0.42, Math.abs(x0) / 60)
      const path = rimPath(x0, side, lift, rim)
      const speed = (path.rise.length + rim * TAU * RIM_LAPS) / duration
      const at = (seconds: number) => rimAt(path, speed * pulsedTravel(spawnT, Math.max(0, seconds)))
      const head = at(age)
      const tail = at(age - 0.065)
      const glintGate = twinkle(T, h1 * 1.7 + 0.2, 0.55)
      const rawFlare = head.theta !== null && shimmer > 0.87 && glintGate > 0.55
        ? (shimmer - 0.87) / 0.13
        : 0
      const flare = rawFlare * rawFlare * (1 - melt)
      sparks.push({ x: head.x, y: head.y, tx: tail.x, ty: tail.y, r: r * (1 - 0.5 * melt), alpha: base * (1 - melt), color, flare })
      // Glints left on the glass behind the runner, each twinkling on its own beat and fading with distance.
      for (let g = 0; g < GLINTS.length; g++) {
        const behind = age - GLINTS[g]
        if (behind <= 0) break
        const spot = at(behind)
        if (spot.theta === null) break
        const tw = twinkle(T, h1 + g * 0.41, 4 + g * 1.3)
        sparks.push({ x: spot.x, y: spot.y, tx: spot.x, ty: spot.y, r: r * (0.44 - g * 0.08), alpha: base * (1 - melt) * (0.48 - g * 0.12) * (0.3 + 0.7 * tw), color })
      }
      if (head.theta !== null && dissolve > 0) {
        // Dust: grains drift apart along the edge around the head, then fade out together.
        for (let g = 0; g < DUST.length; g++) {
          const [along, drift] = DUST[g]
          const theta = head.theta - side * along * melt * (0.8 + hash01(id + g) * 0.4)
          const radius = rim + drift * melt
          const x = Math.cos(theta) * radius, y = Math.sin(theta) * radius
          sparks.push({ x, y, tx: x, ty: y, r: r * (0.46 - 0.18 * melt), alpha: scatter * (0.6 + 0.4 * twinkle(T, g * 0.29 + h2, 5)), color })
        }
      }
    }
  }
  return sparks
}

function paintOrbPedestalSparks(
  ctx: CanvasRenderingContext2D,
  overview: OrbOverview,
  sparks: readonly OrbSpark[],
  dpr: number,
): void {
  if (!sparks.length) return
  const dim = overview.alert === 'waiting' || overview.alert === 'failed' ? 0.45 : 1
  ctx.save()
  const baseAlpha = ctx.globalAlpha
  for (const s of sparks) {
    if (s.alpha < 0.02) continue
    const da = dim * baseAlpha
    const moving = s.tx !== s.x || s.ty !== s.y
    ctx.globalCompositeOperation = 'source-over'
    if (moving) {
      const dx = s.x - s.tx, dy = s.y - s.ty
      const dist = Math.hypot(dx, dy)
      if (dist > 0.25) {
        const hw = s.r * 0.56
        const nx = (-dy / dist) * hw, ny = (dx / dist) * hw
        ctx.fillStyle = s.color
        ctx.globalAlpha = Math.min(0.68, s.alpha * 0.46) * da
        ctx.beginPath()
        ctx.moveTo(s.tx, s.ty)
        ctx.lineTo(s.x + nx, s.y + ny)
        ctx.lineTo(s.x - nx, s.y - ny)
        ctx.closePath()
        ctx.fill()
      }
    }

    ctx.fillStyle = s.color
    ctx.globalAlpha = Math.min(1, s.alpha * 1.05) * da
    ctx.beginPath()
    ctx.arc(s.x, s.y, s.r, 0, TAU)
    ctx.fill()

    ctx.fillStyle = mixHex(s.color, '#ffffff', 0.55)
    ctx.globalAlpha = Math.min(1, s.alpha * 1.15) * da
    ctx.beginPath()
    ctx.arc(s.x, s.y, s.r * 0.48, 0, TAU)
    ctx.fill()

    ctx.globalCompositeOperation = 'lighter'
    // Heads glow softly; glints and dust only a little, so the trail reads as fine sparkle rather than a smear.
    blit(ctx, glowS(s.color, dpr), s.x, s.y, moving ? 8 + s.r * 5 : 4.5 + s.r * 3.5, Math.min(0.68, s.alpha * (moving ? 0.75 : 0.5)) * da)
    if (s.flare && s.flare > 0.04) {
      // Rare tapered four-point diamond star twinkle, brightest at the centre.
      const len = s.r * (1.7 + 2.0 * s.flare)
      const v = Math.max(0.28, s.r * 0.22)
      ctx.fillStyle = mixHex(s.color, '#ffffff', 0.72)
      ctx.globalAlpha = Math.min(0.72, s.alpha * s.flare * 0.75) * da
      ctx.beginPath()
      ctx.moveTo(s.x, s.y - len)
      ctx.lineTo(s.x + v, s.y - v)
      ctx.lineTo(s.x + len, s.y)
      ctx.lineTo(s.x + v, s.y + v)
      ctx.lineTo(s.x, s.y + len)
      ctx.lineTo(s.x - v, s.y + v)
      ctx.lineTo(s.x - len, s.y)
      ctx.lineTo(s.x - v, s.y - v)
      ctx.closePath()
      ctx.fill()
    }
  }
  ctx.restore()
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
    paintOrbPedestalSparks(ctx, overview, sparks, dpr)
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

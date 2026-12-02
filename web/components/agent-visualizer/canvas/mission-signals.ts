/**
 * How the links of the constellation look, and nothing else: swap this file to restyle them.
 *
 * The Graph Redesign v2 "living constellation" look: a tapered beam from parent to child in the stage
 * colour, wide where work was handed out, with a comet travelling along it while something is in flight.
 * A soft glow lies under the path to somebody who is waiting for the user.
 *
 * - drawMissionRails: the beams at rest, painted into the cached static layer.
 * - drawMissionSignals: the comets, painted every frame while the map moves.
 * Sizes are CSS pixels times `unit` (world units per pixel), so they hold at any zoom.
 * No shadow blur, no live gradients, and no allocation per frame.
 */
import { getAgentGlowSprite } from './render-cache'
import type { MissionStage } from '@/lib/mission-model'

export interface SignalLink {
  /** (x, y) pairs, evenly spaced from the parent's rim to the child's. */
  points: Float32Array
  /** Length of that path in world units. */
  length: number
  /** Delivery stage as drawn: 'waiting' on every hop that leads to somebody waiting for the user. */
  tone: MissionStage
  color: string
  /** Stable position of the link, which spreads the comets apart in time. */
  index: number
  /** With a chain hovered or selected: part of it, or one of the others. */
  focus: 'none' | 'chain' | 'other'
  /** 1, or what is left of a link to an agent that is fading out. */
  presence: number
}

const TAU = Math.PI * 2

/** Width at the parent and at the child, and opacity, of a beam. */
const BEAM = { from: 2.5, to: 1, alpha: 0.75 }
const NEEDS_YOU = { from: 3.2, to: 1.5, alpha: 0.95 }
/** The soft glow under the needs-you path: a wider, faint beam. */
const GLOW = { from: 10, to: 5, alpha: 0.18 }
const SETTLED_ALPHA = 0.38
const OTHER_ALPHA = 0.16

/** Hops crossed per second. */
const SPEED = { working: 0.42, sent: 0.42, waiting: 0.3 }
const PHASE_STEP = 0.27
const TAIL_DOTS = 6, LOW_TAIL_DOTS = 2
/** The tail covers this much of the hop. */
const TAIL_REACH = 0.14
const WOBBLE = 3.2
const MIN_COMET_PATH = 36

/** Where along its hop a comet is, 0 to 1. */
export function cometProgress(time: number, index: number, speed: number): number {
  const phase = (time * speed + index * PHASE_STEP) % 1
  return phase < 0 ? phase + 1 : phase
}

export interface CometPlan {
  speed: number
  /** A result travels from the child back to the parent. */
  returning: boolean
  /** Tail dots behind the head. */
  tail: number
  glow: boolean
}

/**
 * What travels on a link. Work and a sent result always do while the map moves; in full motion a slow
 * comet also climbs the path to somebody waiting. Everything else rests.
 */
export function cometPlan(link: Pick<SignalLink, 'tone' | 'length' | 'focus' | 'presence'>, mode: 'full' | 'low'): CometPlan | null {
  if (link.tone !== 'working' && link.tone !== 'sent' && !(link.tone === 'waiting' && mode === 'full')) return null
  if (link.focus === 'other' || link.presence < 1 || link.length < MIN_COMET_PATH) return null
  return { speed: SPEED[link.tone], returning: link.tone === 'sent', tail: mode === 'full' ? TAIL_DOTS : LOW_TAIL_DOTS, glow: mode === 'full' }
}

// Reused for every sample, so travelling light allocates nothing.
const at = { x: 0, y: 0, nx: 0, ny: 0 }
function pointAt(points: Float32Array, t: number) {
  const last = points.length / 2 - 1
  const position = Math.max(0, Math.min(1, t)) * last
  const i = Math.min(last - 1, Math.floor(position)), mix = position - i
  at.x = points[i * 2] + (points[i * 2 + 2] - points[i * 2]) * mix
  at.y = points[i * 2 + 1] + (points[i * 2 + 3] - points[i * 2 + 1]) * mix
}

/** A filled ribbon, wide at the parent and narrow at the child: the taper shows which way work was handed. */
function taperedBeam(ctx: CanvasRenderingContext2D, points: Float32Array, from: number, to: number) {
  const count = points.length / 2
  ctx.beginPath()
  for (let side = 0; side < 2; side++) {
    for (let step = 0; step < count; step++) {
      const i = side ? count - 1 - step : step
      const before = Math.max(0, i - 1), after = Math.min(count - 1, i + 1)
      const dx = points[after * 2] - points[before * 2], dy = points[after * 2 + 1] - points[before * 2 + 1]
      const length = Math.hypot(dx, dy) || 1
      const half = (from + (to - from) * i / (count - 1)) / 2 * (side ? -1 : 1)
      const x = points[i * 2] - dy / length * half, y = points[i * 2 + 1] + dx / length * half
      if (side === 0 && step === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
  }
  ctx.closePath()
}

const settled = (tone: MissionStage) => tone === 'received' || tone === 'discarded' || tone === 'cancelled' || tone === 'unknown'

export function drawMissionRails(ctx: CanvasRenderingContext2D, links: readonly SignalLink[], unit: number) {
  for (let i = 0; i < links.length; i++) {
    const link = links[i]
    const shade = (link.focus === 'other' ? OTHER_ALPHA : 1) * link.presence
    const needsYou = link.tone === 'waiting'
    ctx.fillStyle = link.color
    if (needsYou) {
      taperedBeam(ctx, link.points, GLOW.from * unit, GLOW.to * unit)
      ctx.globalAlpha = GLOW.alpha * shade
      ctx.fill()
    }
    const beam = needsYou ? NEEDS_YOU : BEAM
    const focused = link.focus === 'chain'
    taperedBeam(ctx, link.points, (beam.from + (focused ? 0.5 : 0)) * unit, (beam.to + (focused ? 0.3 : 0)) * unit)
    ctx.globalAlpha = (focused ? 1 : settled(link.tone) ? SETTLED_ALPHA : beam.alpha) * shade
    ctx.fill()
  }
}

/** Position of comet sample `t`, nudged sideways by the gentle wobble that makes it read as energy. */
function wobbled(link: SignalLink, t: number, time: number, unit: number) {
  pointAt(link.points, t)
  const x = at.x, y = at.y
  const last = link.points.length - 2
  const dx = link.points[last] - link.points[0], dy = link.points[last + 1] - link.points[1]
  const length = Math.hypot(dx, dy) || 1
  const sway = Math.sin(t * 9 + time * 5 + link.index) * WOBBLE * unit * Math.sin(t * Math.PI) * 0.6
  at.x = x - dy / length * sway
  at.y = y + dx / length * sway
}

export function drawMissionSignals(ctx: CanvasRenderingContext2D, links: readonly SignalLink[], time: number, mode: 'full' | 'low', unit: number) {
  for (let index = 0; index < links.length; index++) {
    const link = links[index]
    const plan = cometPlan(link, mode)
    if (!plan) continue
    const progress = cometProgress(time, link.index, plan.speed)
    const head = plan.returning ? 1 - progress : progress
    ctx.fillStyle = link.color
    for (let i = plan.tail; i >= 1; i--) {
      const behind = i / plan.tail * TAIL_REACH
      const t = plan.returning ? head + behind : head - behind
      if (t < 0 || t > 1) continue
      const fade = 1 - i / (plan.tail + 1)
      wobbled(link, t, time, unit)
      ctx.globalAlpha = fade * 0.65
      ctx.beginPath()
      ctx.arc(at.x, at.y, 3 * fade * unit, 0, TAU)
      ctx.fill()
    }
    wobbled(link, head, time, unit)
    if (plan.glow) {
      const glow = 12 * unit
      ctx.globalAlpha = 0.9
      ctx.drawImage(getAgentGlowSprite(link.color, 0, 12, '70'), at.x - glow, at.y - glow, glow * 2, glow * 2)
    }
    ctx.globalAlpha = 1
    ctx.beginPath()
    ctx.arc(at.x, at.y, 2.5 * unit, 0, TAU)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
  }
}

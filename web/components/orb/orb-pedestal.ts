import type { OrbOverview } from '@/lib/orb-model'
import type { OrbAudioFrame } from './orb-audio'
import { NEURAL_PALETTE, TAU, clamp, mixHex, rgba } from '../agent-visualizer/canvas/neural-shell/types'
import { blit, glowS, offscreenSprite, pinS, roundRectPath } from '../agent-visualizer/canvas/neural-shell/sprites'

export const ORB_PEDESTAL_SPRITE_TOP = 54
const SPRITE_W = 260
const SPRITE_H = 108

const SPECTRUM_ENVELOPE = [0.55, 0.74, 0.9, 1.0, 1.08, 1.0, 0.9, 0.74, 0.55] as const

export interface OrbPedestalText {
  heading: string
  detail: string
}

/** Check whether pointer offset (dx, dy from Orb CENTER) lies within the pedestal hit region. */
export function isPointInOrbPedestal(dx: number, dy: number, dockedBottom: boolean): boolean {
  if (dockedBottom) {
    return dy >= 110 && dy <= 162 && Math.abs(dx) <= 88 + ((dy - 110) / 52) * 32
  }
  return dy >= 110 && dy <= 155 && Math.abs(dx) <= 98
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
  while (characters.length > 1 && ctx.measureText(`${characters.join('')}…`).width > maxWidth) {
    characters.pop()
  }
  return `${characters.join('')}…`
}

function traceDockedPlinth(g: CanvasRenderingContext2D): void {
  g.beginPath()
  g.moveTo(-120, 162)
  g.bezierCurveTo(-104, 162, -97, 138, -87, 121)
  g.quadraticCurveTo(-83, 114, -74, 114)
  g.lineTo(74, 114)
  g.quadraticCurveTo(83, 114, 87, 121)
  g.bezierCurveTo(97, 138, 104, 162, 120, 162)
  g.closePath()
}

function traceDockedOpenRim(g: CanvasRenderingContext2D): void {
  g.beginPath()
  g.moveTo(-120, 162)
  g.bezierCurveTo(-104, 162, -97, 138, -87, 121)
  g.quadraticCurveTo(-83, 114, -74, 114)
  g.lineTo(74, 114)
  g.quadraticCurveTo(83, 114, 87, 121)
  g.bezierCurveTo(97, 138, 104, 162, 120, 162)
}

function traceFloatingPuck(g: CanvasRenderingContext2D): void {
  g.beginPath()
  g.moveTo(-74, 114)
  g.lineTo(74, 114)
  g.quadraticCurveTo(86, 114, 92, 123)
  g.bezierCurveTo(97, 131, 95, 144, 83, 149)
  g.quadraticCurveTo(72, 154, 54, 154)
  g.lineTo(-54, 154)
  g.quadraticCurveTo(-72, 154, -83, 149)
  g.bezierCurveTo(-95, 144, -97, 131, -92, 123)
  g.quadraticCurveTo(-86, 114, -74, 114)
  g.closePath()
}

function pedestalSprite(color: string, dockedBottom: boolean, standby: boolean, dpr: number) {
  const key = `pedestal:${dockedBottom ? 'dock' : 'float'}:${standby ? 'sb' : 'live'}:${color}`
  return offscreenSprite(key, SPRITE_W, SPRITE_H, dpr, g => {
    g.save()
    g.translate(SPRITE_W / 2, -ORB_PEDESTAL_SPRITE_TOP)

    // 1. Upward volumetric levitation cone from the emitter lens toward the 3D sphere
    const cone = g.createLinearGradient(0, 115, 0, 62)
    cone.addColorStop(0, rgba(color, standby ? 0.14 : 0.21))
    cone.addColorStop(0.5, rgba(color, standby ? 0.045 : 0.075))
    cone.addColorStop(1, rgba(color, 0))
    g.fillStyle = cone
    g.beginPath()
    g.moveTo(-36, 115)
    g.lineTo(-68, 62)
    g.lineTo(68, 62)
    g.lineTo(36, 115)
    g.closePath()
    g.fill()

    // Soft radial emitter bloom right above the recessed lens
    g.save()
    g.beginPath()
    g.rect(-SPRITE_W / 2, ORB_PEDESTAL_SPRITE_TOP, SPRITE_W, 115 - ORB_PEDESTAL_SPRITE_TOP)
    g.clip()
    const bloom = g.createRadialGradient(0, 114, 0, 0, 114, 54)
    bloom.addColorStop(0, rgba(mixHex(color, '#ffffff', 0.35), standby ? 0.24 : 0.34))
    bloom.addColorStop(0.45, rgba(color, standby ? 0.09 : 0.14))
    bloom.addColorStop(1, rgba(color, 0))
    g.fillStyle = bloom
    g.beginPath()
    g.arc(0, 114, 54, 0, TAU)
    g.fill()
    g.restore()

    // 2. Obsidian-mica pedestal plinth
    if (dockedBottom) {
      const fill = g.createLinearGradient(0, 114, 0, 162)
      fill.addColorStop(0, 'rgba(18, 20, 19, 0.94)')
      fill.addColorStop(0.55, 'rgba(26, 25, 23, 0.96)')
      fill.addColorStop(1, 'rgba(35, 32, 29, 0.98)')
      traceDockedPlinth(g)
      g.fillStyle = fill
      g.fill()

      // Open upper wing + crown rim (fades to 0 at y = 162 so taskbar seam stays completely borderless)
      const rim = g.createLinearGradient(0, 114, 0, 162)
      rim.addColorStop(0, rgba(color, standby ? 0.30 : 0.46))
      rim.addColorStop(0.62, rgba(color, standby ? 0.16 : 0.24))
      rim.addColorStop(1, rgba(color, 0))
      traceDockedOpenRim(g)
      g.strokeStyle = rim
      g.lineWidth = 1.15
      g.stroke()
    } else {
      const fill = g.createLinearGradient(0, 114, 0, 154)
      fill.addColorStop(0, 'rgba(18, 20, 19, 0.94)')
      fill.addColorStop(0.55, 'rgba(26, 25, 23, 0.95)')
      fill.addColorStop(1, 'rgba(15, 17, 16, 0.96)')
      traceFloatingPuck(g)
      g.fillStyle = fill
      g.fill()

      traceFloatingPuck(g)
      g.strokeStyle = rgba(color, standby ? 0.32 : 0.46)
      g.lineWidth = 1.05
      g.stroke()

      // Underside hover thruster micro-slit
      g.fillStyle = rgba(color, standby ? 0.32 : 0.52)
      g.beginPath()
      g.ellipse(0, 152.5, 24, 1.35, 0, 0, TAU)
      g.fill()
    }

    // Crisp specular crown bevel
    const bevel = g.createLinearGradient(-66, 0, 66, 0)
    bevel.addColorStop(0, 'rgba(255, 255, 255, 0)')
    bevel.addColorStop(0.5, 'rgba(255, 255, 255, 0.10)')
    bevel.addColorStop(1, 'rgba(255, 255, 255, 0)')
    g.strokeStyle = bevel
    g.lineWidth = 1
    g.beginPath()
    g.moveTo(-66, 115)
    g.lineTo(66, 115)
    g.stroke()

    // 3. Recessed elliptical emitter lens at top crown (0, 115)
    g.fillStyle = 'rgba(6, 8, 9, 0.88)'
    g.strokeStyle = rgba(color, standby ? 0.42 : 0.62)
    g.lineWidth = 0.9
    g.beginPath()
    g.ellipse(0, 115, 46, 5.2, 0, 0, TAU)
    g.fill()
    g.stroke()

    g.fillStyle = rgba(mixHex(color, '#ffffff', 0.48), standby ? 0.65 : 0.88)
    g.beginPath()
    g.ellipse(0, 115, 28, 2.1, 0, 0, TAU)
    g.fill()

    g.fillStyle = rgba('#ffffff', standby ? 0.45 : 0.68)
    g.beginPath()
    g.ellipse(0, 115, 12, 1.0, 0, 0, TAU)
    g.fill()

    g.restore()
  })
}

/**
 * Draw Concept 1 (Holo-Emitter Dock) pedestal plus optional live audio-reactive spectrum bars.
 * Allocates zero per-frame gradients and zero `shadowBlur` by blitting cached sprites.
 */
export function drawOrbPedestal(
  ctx: CanvasRenderingContext2D,
  overview: OrbOverview,
  color: string,
  dpr = 1,
  dockedBottom = true,
  audio: OrbAudioFrame | null = null,
): void {
  const sprite = pedestalSprite(color, dockedBottom, overview.standby, dpr)
  const { heading, detail } = formatOrbPedestalText(overview)

  ctx.save()
  const baseAlpha = ctx.globalAlpha

  // 1. Static cached Holo-Emitter Dock plinth + lens + levitation cone
  ctx.globalCompositeOperation = 'source-over'
  ctx.drawImage(sprite.c, -SPRITE_W / 2, ORB_PEDESTAL_SPRITE_TOP, SPRITE_W, SPRITE_H)

  // 2. Subtle audio-reactive levitation pulse + 9-bar micro-spectrum (dimmed during alerts)
  if (audio && (audio.active || audio.bass > 0.01)) {
    const dim = overview.alert === 'waiting' || overview.alert === 'failed' ? 0.35 : 1
    if (audio.bass > 0.02) {
      ctx.globalCompositeOperation = 'lighter'
      blit(
        ctx,
        glowS(color, dpr),
        0,
        112,
        76 + audio.bass * 42,
        Math.min(0.42, (0.08 + audio.bass * 0.24) * dim * baseAlpha),
      )
      blit(
        ctx,
        glowS(color, dpr),
        0,
        88,
        90 + audio.bass * 24,
        Math.min(0.22, audio.bass * 0.13 * dim * baseAlpha),
      )
    }

    const len = Math.min(SPECTRUM_ENVELOPE.length, audio.bands.length)
    for (let i = 0; i < len; i++) {
      const band = clamp(audio.bands[i] ?? 0, 0, 1)
      const v = clamp(band * SPECTRUM_ENVELOPE[i], 0, 1)
      const h = 2 + v * 11
      const bx = (i - 4) * 7
      const by = 113.5 - h
      ctx.globalCompositeOperation = 'source-over'
      ctx.fillStyle = mixHex(color, '#ffffff', 0.22 + v * 0.36)
      ctx.globalAlpha = (0.30 + v * 0.58) * dim * baseAlpha
      roundRectPath(ctx, bx - 1.5, by, 3, h, 1.5)
      ctx.fill()
      if (v > 0.45) {
        ctx.globalCompositeOperation = 'lighter'
        blit(ctx, pinS(color, dpr), bx, by, 5.5, (v - 0.35) * 0.85 * dim * baseAlpha)
      }
    }
  }

  // 3. Crisp centered 2-line telemetry readout inlaid in the plinth
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = baseAlpha
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = '700 12px Segoe UI, system-ui, sans-serif'
  ctx.fillStyle = NEURAL_PALETTE.ivory
  ctx.fillText(fitTextOnCtx(ctx, heading, 156), 0, dockedBottom ? 133 : 130)
  ctx.font = '11px Segoe UI, system-ui, sans-serif'
  ctx.fillStyle = color
  ctx.fillText(fitTextOnCtx(ctx, detail, dockedBottom ? 172 : 162), 0, dockedBottom ? 148 : 144)

  ctx.restore()
}

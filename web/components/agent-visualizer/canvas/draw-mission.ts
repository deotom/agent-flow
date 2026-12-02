/**
 * Mission Map "orbital constellation" renderer.
 *
 * Two passes over a prepared scene:
 * - static: orbit rings, link beams, satellites, core bodies and code plates. The caller caches it offscreen
 *   and redraws it only when the data, camera or selection changes.
 * - dynamic: rings, comets and activity effects, then the edge tags and activity pills on top,
 *   so travelling light never covers their words. With motion 'still' it draws one fixed pose.
 * No shadow blur and no gradients on the live context; colours and strings are prepared up front.
 */
import { isSettledStage, type MissionNode, type MissionView } from '@/lib/mission-model'
import {
  TONE_COLORS, coreBadge, deliveryTrack, linkTag, linkTone, moonStatus, nodeStage, nodeTone, plateMeta, plateStatus, spotlightSet,
  type Tone, type TrackCell,
} from '@/lib/constellation-model'
import {
  SATELLITE_FONT, TAG_FONT, TITLE_LINE, beamSamples, monoWidth, needsTag, overlapArea,
  type Beam, type ConstellationLayout, type NodeBox, type Rect,
} from '@/lib/constellation-layout'
import { getAgentGlowSprite, measureTextCached } from './render-cache'
import { drawCoreFx } from './core-fx'
import { drawRuntimeMark, isRuntime } from './runtime-mark'
import { drawMissionRails, drawMissionSignals, type SignalLink } from './mission-signals'

const TAU = Math.PI * 2
const MONO = '"Cascadia Mono", Consolas, monospace'
const UI = '"Segoe UI", system-ui, sans-serif'
const SELECTED = '#f6c46b'
const DIM_NODE = 0.28
/** Finished work stays on the map of the whole session, well behind what is still open. */
const FINISHED = 0.35

/** 'full' moves everything, 'low' keeps only the light that carries meaning, 'still' is one fixed pose. */
export type MissionMotion = 'full' | 'low' | 'still'

export function missionRemaining(node: Pick<MissionNode, 'context'>): number | null {
  return node.context && node.context.max > 0 ? Math.max(0, Math.min(1, 1 - node.context.used / node.context.max)) : null
}

export interface SceneNode {
  node: MissionNode
  box: NodeBox
  stage: Tone
  tone: Tone
  color: string
  ringColor: string
  badge: string | null
  status: string[]
  statusColor: string
  meta: string[]
  track: readonly TrackCell[] | null
  /** Two lines: name and status. The model line shows when the agent is hovered or selected. */
  compact: boolean
  /** The full plate a compact one opens into, growing away from the core. */
  expanded: Rect | null
  /** Whether an effect may reach outside the ring without covering a label or a link. */
  clear: boolean
  /** Settled business with nothing open below it. */
  finished: boolean
  /** Opacity of the core, plate and stub before any fade-out. */
  opacity: number
  /** Whole-plate content, so a sprite is reused until something it shows changes. */
  plateKey: string
  dim: boolean
  selected: boolean
}

export interface SceneBeam extends SignalLink {
  beam: Beam
  stage: MissionView['links'][number]['stage']
  alert: MissionView['links'][number]['alert']
}

export interface SceneMoon {
  id: string
  parentId: string
  x: number
  y: number
  r: number
  color: string
  settled: boolean
  more: number
  /** Shown on hover or selection, since a satellite has no plate. */
  label: string
  selected: boolean
}

export interface MissionScene {
  /** Agents on their way out, with how much of them is left (1 to 0). */
  leaving: { ids: ReadonlySet<string>; alpha: number } | null
  layout: ConstellationLayout
  /** Beams in paint order: the needs-you path last, so it stays unbroken on shared trunks. */
  beams: SceneBeam[]
  nodes: SceneNode[]
  /** A tag shows on the hop into a waiting agent, and on the chain being looked at. */
  tags: { from: string; to: string; rect: Rect; text: string; color: string; hot: boolean; childWaiting: boolean }[]
  moons: SceneMoon[]
  satellites: { rect: Rect; text: string; color: string; hot: boolean; box: NodeBox; /** Tags it would collide with. */ covers: number[] }[]
  links: MissionView['links']
  selected: string | null
  /** Chain of the hovered or selected agent, remembered until the pointer moves elsewhere. */
  focus: { id: string | null; chain: Set<string> }
  dataRing: string
}

/** The patch beside (edit) or above (command) a core that its effect would paint on. */
function effectRoom(layout: ConstellationLayout, box: NodeBox, activity: MissionNode['activity']): boolean {
  if (activity !== 'edit' && activity !== 'command') return true
  const area = activity === 'edit' ? { x: box.x + box.r + 4, y: box.y, w: 36, h: 20 } : { x: box.x - 18, y: box.y - box.r - 28, w: 36, h: 26 }
  for (const other of layout.nodes.values()) if (overlapArea(area, other.plate) > 0) return false
  for (const label of layout.satellites.values()) if (overlapArea(area, label.rect) > 0) return false
  for (const beam of layout.beams) {
    for (let i = 0; i < beam.points.length; i += 2) {
      const x = beam.points[i], y = beam.points[i + 1]
      if (x >= area.x && x <= area.x + area.w && y >= area.y && y <= area.y + area.h) return false
    }
  }
  return true
}

const OPEN_W = 184, OPEN_H = 62

export function expandedPlate(box: NodeBox): Rect {
  const { plate } = box
  const w = Math.max(plate.w, OPEN_W)
  // A two-line lead title keeps its second line when the plate opens.
  const height = OPEN_H + Math.max(0, plate.h - 42)
  // Anchored on the side that faces the core, so it never grows over it.
  const x = box.side === 'left' ? plate.x + plate.w - w : box.side === 'right' ? plate.x : plate.x + (plate.w - w) / 2
  const y = box.side === 'above' || plate.y + plate.h <= box.y ? plate.y + plate.h - height : plate.y
  return { x, y, w, h: height }
}

export function prepareMissionScene(mission: MissionView, layout: ConstellationLayout, selected: string | null): MissionScene {
  const chain = spotlightSet(mission.links, selected && mission.nodes.has(selected) ? selected : null)
  const inbound = new Map(mission.links.map(link => [link.to, link]))
  const nodes: SceneNode[] = []
  for (const box of layout.nodes.values()) {
    const node = mission.nodes.get(box.id)
    if (!node) continue
    const stage = nodeStage(node, inbound.get(box.id)?.stage)
    const tone = nodeTone(node, stage)
    const color = TONE_COLORS[tone]
    const status = plateStatus(node, stage, mission.links.filter(link => link.from === node.id).length), meta = plateMeta(node)
    const remaining = node.role === 'lead' ? missionRemaining(node) : null
    const context = remaining === null ? '' : `ctx ${Math.round(remaining * 100)}%`
    const track = node.role === 'lead' ? null : deliveryTrack(stage)
    const finished = node.role !== 'lead' && !node.attention && !node.summary.working && !node.summary.waiting && !node.summary.failed
      && (isSettledStage(stage) || node.collapsed)
    nodes.push({
      node, box, stage, tone, color, ringColor: color + 'd0', badge: coreBadge(stage, tone), status, meta, track,
      statusColor: color, dim: chain.size > 0 && !chain.has(box.id), selected: box.id === selected, finished,
      opacity: chain.size > 0 && !chain.has(box.id) ? DIM_NODE : finished && !chain.has(box.id) ? FINISHED : 1,
      clear: effectRoom(layout, box, node.activity),
      compact: layout.compact && layout.nodes.size > 1, expanded: layout.compact && layout.nodes.size > 1 ? expandedPlate(box) : null,
      plateKey: [node.role, node.name, meta[0], context, status[0], tone, track?.join() ?? '', box.id === selected].join('|'),
    })
  }
  const beams: SceneBeam[] = []
  layout.beams.forEach((beam, index) => {
    const link = inbound.get(beam.to)
    if (!link) return
    const tone = linkTone(link)
    let length = 0
    for (let i = 1; i < beamSamples(beam); i++) length += Math.hypot(beam.points[i * 2] - beam.points[i * 2 - 2], beam.points[i * 2 + 1] - beam.points[i * 2 - 1])
    beams.push({ beam, points: beam.points, length, tone, color: TONE_COLORS[tone], index, focus: 'none', presence: 1, stage: link.stage, alert: link.alert })
  })
  const tags: MissionScene['tags'] = []
  for (const [id, label] of layout.tags) {
    const link = inbound.get(id)
    if (!link) continue
    const tone = linkTone(link)
    if (!layout.nodes.has(id)) continue
    tags.push({ from: link.from, to: link.to, rect: label.rect, text: linkTag(link), color: TONE_COLORS[tone], hot: tone === 'waiting',
      childWaiting: needsTag(mission, id) })
  }
  const satellites: MissionScene['satellites'] = []
  for (const entry of nodes) {
    const label = layout.satellites.get(entry.box.id)
    if (!label || entry.dim) continue
    const covers: number[] = []
    for (let i = 0; i < tags.length; i++) if (overlapArea(tags[i].rect, label.rect) > 0) covers.push(i)
    satellites.push({ rect: label.rect, text: label.text, color: entry.color, hot: entry.node.attention === 'waiting', box: entry.box, covers })
  }
  const known = new Map((mission.moons ?? []).map(moon => [moon.id, moon]))
  const moons: SceneMoon[] = []
  for (const dot of layout.moons) {
    const moon = known.get(dot.id)
    if (!moon) continue
    const name = Array.from(moon.name)
    moons.push({ ...dot, color: TONE_COLORS[moon.stage], settled: moon.kind === 'settled', selected: dot.id === selected,
      label: `${name.length > 34 ? `${name.slice(0, 33).join('')}…` : moon.name} · ${moonStatus(moon)}` })
  }
  const scene: MissionScene = { moons, leaving: null, layout, beams, nodes, tags, satellites, links: mission.links, selected, focus: { id: null, chain: new Set() }, dataRing: mission.dataRing }
  setFocus(scene, null)
  return scene
}

/** Mark who is on the way out and how much of them is left; null once the map is settled again. */
export function setLeaving(scene: MissionScene, leaving: MissionScene['leaving']) {
  scene.leaving = leaving
  for (const link of scene.beams) link.presence = leaving?.ids.has(link.beam.to) ? leaving.alpha : 1
}

/** 1, or what is left of an agent on its way out. */
const presence = (scene: MissionScene, id: string) => scene.leaving?.ids.has(id) ? scene.leaving.alpha : 1

/** The chain whose tags are showing: the hovered agent's, otherwise the selected one's. */
function focusChain(scene: MissionScene, hovered: string | null): Set<string> {
  const id = hovered ?? scene.selected
  if (scene.focus.id !== id) scene.focus = { id, chain: spotlightSet(scene.links, id) }
  return scene.focus.chain
}

/** Tags stay quiet: the hop into an agent waiting for the user wears its own, plus the chain being looked at. */
export function tagShown(scene: MissionScene, index: number, hovered: string | null): boolean {
  const tag = scene.tags[index]
  const chain = focusChain(scene, hovered)
  return tag.childWaiting || (chain.has(tag.from) && chain.has(tag.to))
}

/** Which links belong to the chain being looked at. The resting links are repainted when this changes. */
export function setFocus(scene: MissionScene, hovered: string | null) {
  const chain = focusChain(scene, hovered)
  for (const link of scene.beams) link.focus = chain.size === 0 ? 'none' : chain.has(link.beam.from) && chain.has(link.beam.to) ? 'chain' : 'other'
}

// ─── Sprites ───────────────────────────────────────────────────────────────
// Text and gradients are rasterised only on a cache miss, never per frame.

const MAX_SPRITES = 220
const sprites = new Map<string, HTMLCanvasElement>()
const PAD = 2

function sprite(key: string, width: number, height: number, scale: number, paint: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const cached = sprites.get(key)
  if (cached) { sprites.delete(key); sprites.set(key, cached); return cached }
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(width * scale)
  canvas.height = Math.ceil(height * scale)
  const ctx = canvas.getContext('2d')!
  ctx.scale(scale, scale)
  paint(ctx)
  sprites.set(key, canvas)
  // Least recently used goes first.
  if (sprites.size > MAX_SPRITES) sprites.delete(sprites.keys().next().value!)
  return canvas
}

/** Device pixels per world unit, bucketed so zooming does not re-rasterise on every step. */
export const spriteScale = (pixel: number) => Math.min(4, Math.max(1, Math.ceil(pixel * 4 - 0.01) / 4))

function fitText(ctx: CanvasRenderingContext2D, variants: readonly string[], width: number): string {
  for (const text of variants) if (measureTextCached(ctx, text) <= width) return text
  const characters = Array.from(variants[variants.length - 1])
  while (characters.length > 1 && measureTextCached(ctx, characters.join('') + '…') > width) characters.pop()
  return characters.join('') + '…'
}

/** The lead's whole title: on one line when it fits, otherwise broken between words onto two. */
function titleLines(ctx: CanvasRenderingContext2D, name: string, width: number, lines: number): string[] {
  if (lines < 2 || measureTextCached(ctx, name) <= width) return [fitText(ctx, [name], width)]
  const words = name.split(/\s+/)
  let first = ''
  let used = 0
  while (used < words.length && measureTextCached(ctx, first ? `${first} ${words[used]}` : words[used]) <= width) {
    first = first ? `${first} ${words[used]}` : words[used]
    used++
  }
  if (!first) {
    // One unbroken run, as in languages written without spaces.
    const characters = Array.from(name)
    let count = characters.length
    while (count > 1 && measureTextCached(ctx, characters.slice(0, count).join('')) > width) count--
    return [characters.slice(0, count).join(''), fitText(ctx, [characters.slice(count).join('')], width)]
  }
  return [first, fitText(ctx, [words.slice(used).join(' ')], width)]
}

const TRACK_COLORS: Record<TrackCell, string> = {
  off: '#1b3248', work: TONE_COLORS.working, need: TONE_COLORS.waiting, done: '#cfe2f2', sent: TONE_COLORS.sent,
  ack: TONE_COLORS.received, fail: TONE_COLORS.failed, stop: '#7d90a3',
}

function paintPlate(ctx: CanvasRenderingContext2D, entry: SceneNode, w: number, h: number, compact: boolean) {
  // A lead plate planned for two title lines is that much taller than the others.
  const extra = entry.node.role === 'lead' && h > (compact ? 42 : 62) ? TITLE_LINE : 0
  const hot = entry.tone === 'waiting'
  const cut = 8
  ctx.translate(PAD, PAD)
  ctx.beginPath()
  ctx.moveTo(0, 0)
  ctx.lineTo(w - cut, 0)
  ctx.lineTo(w, cut)
  ctx.lineTo(w, h)
  ctx.lineTo(0, h)
  ctx.closePath()
  ctx.fillStyle = hot ? '#2b1d08f7' : entry.selected ? '#10293ff7' : '#071726f2'
  ctx.fill()
  ctx.strokeStyle = entry.selected ? SELECTED : hot ? entry.color : entry.color + '80'
  ctx.lineWidth = entry.selected || hot ? 1.6 : 1
  ctx.stroke()
  ctx.fillStyle = entry.color
  ctx.fillRect(0, 0, 3.5, h)
  const left = compact ? 9 : 10, width = w - left - (compact ? 5 : 7)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  const prefix = entry.node.role === 'lead' ? 'LEAD · ' : entry.node.role === 'sublead' ? 'SUB · ' : ''
  ctx.font = `700 ${compact ? 12 : 12.5}px ${UI}`
  // The name matters more than its role chip: drop the chip before cutting the name.
  const prefixWidth = !extra && prefix && measureTextCached(ctx, prefix + entry.node.name) <= width ? measureTextCached(ctx, prefix) : 0
  if (prefixWidth) {
    ctx.fillStyle = hot ? '#ffd98a' : '#8fd8f5'
    ctx.fillText(prefix, left, 5)
  }
  ctx.fillStyle = '#f2f9ff'
  const top = compact ? 4 : 5
  if (extra) titleLines(ctx, entry.node.name, width, 2).forEach((text, line) => ctx.fillText(text, left + (line ? 0 : prefixWidth), top + line * TITLE_LINE))
  else ctx.fillText(fitText(ctx, [entry.node.name], width - prefixWidth), left + prefixWidth, top)
  if (compact) {
    ctx.font = `600 10.5px ${MONO}`
    ctx.fillStyle = entry.statusColor
    ctx.fillText(fitText(ctx, entry.status, width), left, 21 + extra)
    paintTrack(ctx, entry, left, width, h - 6)
    return
  }
  ctx.font = `500 10.5px ${MONO}`
  const remaining = entry.node.role === 'lead' ? missionRemaining(entry.node) : null
  const context = remaining === null ? '' : `ctx ${Math.round(remaining * 100)}%`
  const contextWidth = context ? measureTextCached(ctx, context) : 0
  ctx.fillStyle = '#93b7d3'
  ctx.fillText(fitText(ctx, entry.meta, width - (context ? contextWidth + 8 : 0)), left, 23 + extra)
  if (context) {
    ctx.fillStyle = '#eaf6ff'
    ctx.fillText(context, left + width - contextWidth, 23 + extra)
  }
  ctx.font = `600 11.5px ${MONO}`
  ctx.fillStyle = entry.statusColor
  ctx.fillText(fitText(ctx, entry.status, width), left, 38 + extra)
  paintTrack(ctx, entry, left, width, h - 7)
}

/** Mini delivery bar along the foot of a plate. */
function paintTrack(ctx: CanvasRenderingContext2D, entry: SceneNode, left: number, width: number, y: number) {
  if (!entry.track) return
  const gap = 3, cell = (width - gap * 3) / 4
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = TRACK_COLORS[entry.track[i]]
    ctx.fillRect(left + i * (cell + gap), y, cell, 3)
  }
}

function drawPlate(ctx: CanvasRenderingContext2D, entry: SceneNode, rect: Rect, compact: boolean, scale: number) {
  const image = sprite(`plate|${compact}|${rect.w}x${rect.h}|${entry.plateKey}|${scale}`, rect.w + PAD * 2, rect.h + PAD * 2, scale,
    paint => paintPlate(paint, entry, rect.w, rect.h, compact))
  ctx.drawImage(image, rect.x - PAD, rect.y - PAD, rect.w + PAD * 2, rect.h + PAD * 2)
}

function pill(key: string, rect: Rect, text: string, color: string, hot: boolean, font: number, scale: number) {
  return sprite(`pill|${key}|${text}|${color}|${hot}|${rect.w}|${scale}`, rect.w + PAD * 2, rect.h + PAD * 2, scale, ctx => {
    ctx.translate(PAD, PAD)
    ctx.beginPath()
    ctx.roundRect(0, 0, rect.w, rect.h, 4)
    ctx.fillStyle = hot ? '#33220a' : '#051321'
    ctx.fill()
    ctx.strokeStyle = hot ? color : color + '80'
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.font = `600 ${font}px ${MONO}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = hot ? '#ffe0a0' : color
    ctx.fillText(text, rect.w / 2, rect.h / 2 + 0.5)
  })
}

/** The dark glass well behind a core's mark. */
function coreWell(radius: number, scale: number) {
  const r = Math.ceil(radius)
  return sprite(`well|${r}|${scale}`, r * 2, r * 2, scale, ctx => {
    const gradient = ctx.createRadialGradient(r * 0.7, r * 0.5, 0, r, r, r)
    gradient.addColorStop(0, '#10405f')
    gradient.addColorStop(1, '#030c17')
    ctx.beginPath()
    ctx.arc(r, r, r, 0, TAU)
    ctx.fillStyle = gradient
    ctx.fill()
  })
}

/** Team counters written around the lead, rasterised once and only rotated afterwards. */
function dataRingSprite(data: string, radius: number, scale: number) {
  const size = (radius + 6) * 2
  return sprite(`data|${radius}|${data}|${scale}`, size, size, scale, ctx => {
    ctx.translate(size / 2, size / 2)
    ctx.font = `7.5px ${MONO}`
    ctx.fillStyle = '#5fe1ff'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const characters = Array.from(`${data}${data}`)
    const widths = characters.map(character => measureTextCached(ctx, character) + 1)
    const total = widths.reduce((sum, width) => sum + width, 0)
    let angle = 0
    characters.forEach((character, i) => {
      const step = widths[i] / total * TAU
      ctx.save()
      ctx.rotate(angle + step / 2)
      ctx.translate(0, -radius)
      ctx.fillText(character, 0, 0)
      ctx.restore()
      angle += step
    })
  })
}

// ─── Primitives ────────────────────────────────────────────────────────────

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number) {
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, TAU)
}

function segments(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, count: number, start = 0, end = count) {
  ctx.beginPath()
  const step = TAU / count
  for (let i = start; i < end; i++) {
    const a = -Math.PI / 2 + (i + 0.12) * step
    ctx.moveTo(x + Math.cos(a) * radius, y + Math.sin(a) * radius)
    ctx.arc(x, y, radius, a, a + step * 0.7)
  }
}

// ─── Static pass ───────────────────────────────────────────────────────────

const SOLID: number[] = []
const TETHER = [3, 3]
const SLOT_DASH = [4, 6]

function drawCoreBase(ctx: CanvasRenderingContext2D, entry: SceneNode, scale: number, left: number) {
  const { x, y, r } = entry.box
  const lead = entry.node.role === 'lead'
  const alpha = entry.opacity * left
  const haloR = r + (lead ? 34 : 20)
  ctx.globalAlpha = alpha * (entry.tone === 'waiting' || entry.selected ? 1 : entry.stage === 'idle' ? 0.45 : 0.8)
  ctx.drawImage(getAgentGlowSprite(entry.color, Math.round(r * 0.4), haloR, entry.selected || entry.tone === 'waiting' ? '5c' : '3c'), x - haloR, y - haloR)
  ctx.globalAlpha = alpha
  const well = r * 0.74
  ctx.drawImage(coreWell(well, scale), x - well, y - well, well * 2, well * 2)
  circle(ctx, x, y, well)
  ctx.strokeStyle = entry.selected ? SELECTED : entry.color
  ctx.lineWidth = entry.selected ? 2.2 : 1.2
  ctx.stroke()
  if (entry.selected) {
    circle(ctx, x, y, entry.box.reach + 3)
    ctx.strokeStyle = SELECTED
    ctx.lineWidth = 1.2
    ctx.stroke()
  }
}

/** A plate sits against its core; only one that had to move away is tied back with the satellite stem. */
function drawStem(ctx: CanvasRenderingContext2D, entry: SceneNode, unit: number, left: number) {
  const { x, y, r, plate, pushed } = entry.box
  if (!pushed) return
  const tx = Math.max(plate.x, Math.min(plate.x + plate.w, x)), ty = Math.max(plate.y, Math.min(plate.y + plate.h, y))
  const length = Math.hypot(tx - x, ty - y)
  if (length <= r) return
  ctx.globalAlpha = 0.4 * entry.opacity * left
  ctx.setLineDash(TETHER)
  ctx.beginPath()
  ctx.moveTo(x + (tx - x) / length * r, y + (ty - y) / length * r)
  ctx.lineTo(tx, ty)
  ctx.strokeStyle = entry.color
  ctx.lineWidth = unit
  ctx.stroke()
  ctx.setLineDash(SOLID)
}

/** Small bodies in orbit: unread results bright, finished work faint. Still by design. */
function drawMoons(ctx: CanvasRenderingContext2D, scene: MissionScene, unit: number) {
  if (!scene.moons.length) return
  const chain = focusChain(scene, scene.selected)
  for (let i = 0; i < scene.moons.length; i++) {
    const moon = scene.moons[i]
    const outside = chain.size > 0 && !chain.has(moon.parentId)
    const alpha = (moon.settled ? 0.4 : 0.88) * (outside ? DIM_NODE : 1) * presence(scene, moon.parentId)
    ctx.globalAlpha = alpha
    circle(ctx, moon.x, moon.y, moon.r)
    ctx.fillStyle = '#06121f'
    ctx.fill()
    ctx.strokeStyle = moon.selected ? SELECTED : moon.color
    ctx.lineWidth = (moon.selected ? 2 : 1.4) * unit
    ctx.stroke()
    if (moon.more) {
      ctx.font = `700 7px ${MONO}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = '#f2f9ff'
      ctx.fillText(`+${moon.more}`, moon.x, moon.y + 0.5)
    } else {
      circle(ctx, moon.x, moon.y, moon.r * 0.38)
      ctx.fillStyle = moon.color
      ctx.fill()
    }
  }
}

export function drawMissionStatic(ctx: CanvasRenderingContext2D, scene: MissionScene, pixel: number, zoom = 1) {
  const scale = spriteScale(pixel)
  const unit = 1 / Math.max(0.1, zoom)
  const { layout } = scene
  ctx.save()
  ctx.shadowBlur = 0
  ctx.lineCap = 'round'
  const lead = scene.nodes[0]
  if (lead) {
    // Faint orbit rings, one per delegation depth, centred on the lead.
    ctx.strokeStyle = '#7fd4ff'
    ctx.lineWidth = unit
    ctx.setLineDash(ORBIT_DASH)
    layout.orbits.forEach((orbit, index) => {
      ctx.globalAlpha = index === 0 ? 0.1 : 0.06
      ctx.beginPath()
      ctx.ellipse(lead.box.x, lead.box.y, orbit.rx, orbit.ry, 0, 0, TAU)
      ctx.stroke()
    })
    ctx.setLineDash(SOLID)
  }
  if (layout.slot && lead) {
    const { slot } = layout
    const middle = slot.x + slot.w / 2
    ctx.globalAlpha = 1
    ctx.setLineDash(SLOT_DASH)
    ctx.beginPath()
    ctx.moveTo(middle, lead.box.plate.y + lead.box.plate.h + 6)
    ctx.lineTo(middle, slot.y - 4)
    ctx.strokeStyle = '#5fe1ff66'
    ctx.lineWidth = 1.3
    ctx.stroke()
    ctx.beginPath()
    ctx.roundRect(slot.x, slot.y, slot.w, slot.h, 10)
    ctx.fillStyle = '#08162699'
    ctx.fill()
    ctx.stroke()
    ctx.setLineDash(SOLID)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = `600 12px ${UI}`
    ctx.fillStyle = '#a8e9ff'
    ctx.fillText('⑂ Ready for delegated workers', middle, slot.y + slot.h / 2 - 9, slot.w - 16)
    ctx.font = `500 11px ${UI}`
    ctx.fillStyle = '#8fb0ca'
    ctx.fillText('They appear here when the lead delegates', middle, slot.y + slot.h / 2 + 11, slot.w - 16)
  }
  drawMissionRails(ctx, scene.beams, unit)
  drawMoons(ctx, scene, unit)
  for (const entry of scene.nodes) {
    const left = presence(scene, entry.box.id)
    drawStem(ctx, entry, unit, left)
    drawCoreBase(ctx, entry, scale, left)
    ctx.globalAlpha = entry.opacity * left
    drawPlate(ctx, entry, entry.box.plate, entry.compact, scale)
  }
  ctx.restore()
}

const ORBIT_DASH = [3, 7]

// ─── Dynamic pass ──────────────────────────────────────────────────────────

const RISING = ['0', '1', '>', '_', '$', '/', '1', '0']
const CODE_BARS = ['#c792ea', '#82aaff', '#c3e88d']

/**
 * One small effect per kind of work, so the core shows what the agent is doing.
 * Outside the status ring, short arcs and small dots mean links: effects shaped like those stay inside it.
 */
function drawActivityEffect(ctx: CanvasRenderingContext2D, entry: SceneNode, time: number) {
  const { x, y, r } = entry.box
  const seed = (x * 0.013 + y * 0.007) % 6.28
  const opacity = ctx.globalAlpha
  // The gap between the core's glass and its status ring.
  const inner = (r * 0.74 + r - 3.05) / 2
  // Without free room beside the core, the effect stays inside the ring.
  const activity = entry.clear ? entry.node.activity : 'tool'
  switch (activity) {
    case 'thinking': {
      // Twinkling sparks circle inside the ring.
      ctx.fillStyle = '#f2eaff'
      for (let i = 0; i < 4; i++) {
        const angle = seed + i * 1.57 + time * 0.9 * (i % 2 ? 1 : -1)
        ctx.globalAlpha = opacity * (0.3 + 0.7 * Math.max(0, Math.sin(time * 3 + i * 2.1)))
        circle(ctx, x + Math.cos(angle) * inner, y + Math.sin(angle) * inner, 1.2)
        ctx.fill()
      }
      break
    }
    case 'command': {
      // Terminal output: characters stream up out of the core and fade.
      ctx.font = `bold 9px ${MONO}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = '#9dffc4'
      for (let i = 0; i < 4; i++) {
        const progress = (time * 0.55 + i * 0.25 + seed) % 1
        ctx.globalAlpha = opacity * Math.sin(progress * Math.PI) * 0.85
        ctx.fillText(RISING[(i + Math.floor(time * 3)) % RISING.length], x - 13 + i * 9, y - r - 6 - progress * 20)
      }
      break
    }
    case 'edit': {
      // Code being typed: three syntax-coloured lines grow beside the core.
      for (let i = 0; i < 3; i++) {
        const left = x + r + 6 + (i === 1 ? 4 : 0)
        ctx.globalAlpha = opacity * 0.9
        ctx.strokeStyle = CODE_BARS[i]
        ctx.lineWidth = 2.4
        ctx.beginPath()
        ctx.moveTo(left, y + 3 + i * 7)
        ctx.lineTo(left + 6 + ((time * 26 + i * 13 + seed * 10) % 22), y + 3 + i * 7)
        ctx.stroke()
      }
      break
    }
    case 'search': {
      const angle = time * 2.2 + seed
      ctx.fillStyle = '#5fe1ff'
      ctx.globalAlpha = opacity * 0.3
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.arc(x, y, r - 3, angle - 0.7, angle)
      ctx.closePath()
      ctx.fill()
      break
    }
    case 'tool': {
      // Electric pulses race around the ring.
      ctx.strokeStyle = '#9db9ff'
      ctx.lineWidth = 2.2
      ctx.globalAlpha = opacity * 0.9
      for (let i = 0; i < 3; i++) {
        const angle = time * 2.6 + seed + i * 2.094
        ctx.beginPath()
        ctx.arc(x, y, inner, angle, angle + 0.35)
        ctx.stroke()
      }
      break
    }
    case 'delegate': {
      // Sonar rings: work is being handed out.
      ctx.strokeStyle = '#5fe1ff'
      ctx.lineWidth = 1.2
      for (let i = 0; i < 2; i++) {
        const phase = (time * 0.6 + i * 0.5 + seed) % 1
        ctx.globalAlpha = opacity * (1 - phase) * 0.55
        circle(ctx, x, y, entry.box.reach + phase * 16)
        ctx.stroke()
      }
      break
    }
    case 'compacting': {
      ctx.strokeStyle = '#ffb627'
      ctx.lineWidth = 2
      ctx.globalAlpha = opacity * 0.85
      for (let i = 0; i < 2; i++) {
        const angle = -time * 3.2 + i * Math.PI
        ctx.beginPath()
        ctx.arc(x, y, inner, angle, angle + 1.1)
        ctx.stroke()
      }
      break
    }
  }
  ctx.globalAlpha = opacity
}

function drawLeadInstrument(ctx: CanvasRenderingContext2D, entry: SceneNode, data: string, time: number, motion: MissionMotion, scale: number) {
  const { x, y, r } = entry.box
  const alpha = ctx.globalAlpha
  const remaining = missionRemaining(entry.node)
  if (remaining !== null) {
    // Context gauge: white segments are what is left; amber while T3 compacts.
    const compacting = entry.node.activity === 'compacting'
    const count = 26, lit = Math.ceil(remaining * count)
    ctx.lineWidth = 4.5
    segments(ctx, x, y, r + 8, count)
    ctx.strokeStyle = '#15293c'
    ctx.stroke()
    segments(ctx, x, y, r + 8, count, 0, compacting ? count : lit)
    ctx.strokeStyle = compacting ? '#ffb627' : '#eaf6ff'
    if (compacting && motion !== 'still') ctx.globalAlpha = alpha * (0.5 + 0.3 * Math.sin(time * 7))
    ctx.stroke()
    ctx.globalAlpha = alpha
  }
  if (entry.box.reach - entry.box.r < 20) return
  const turn = motion === 'full' ? time : 0
  const ringRadius = entry.box.reach - 6
  const ring = dataRingSprite(data, ringRadius, scale)
  const size = (ringRadius + 6) * 2
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(-turn * 0.12)
  ctx.globalAlpha = alpha * 0.42
  ctx.drawImage(ring, -size / 2, -size / 2, size, size)
  ctx.restore()
  ctx.globalAlpha = alpha
}

function drawCoreLive(ctx: CanvasRenderingContext2D, entry: SceneNode, scene: MissionScene, time: number, motion: MissionMotion, scale: number) {
  const { x, y, r } = entry.box
  const lead = entry.node.role === 'lead'
  const left = presence(scene, entry.box.id)
  const alpha = entry.opacity * left
  const moving = motion !== 'still' && !entry.node.collapsed && !entry.dim && !entry.finished && left === 1
  const full = moving && motion === 'full'
  const busy = entry.stage === 'working' || entry.stage === 'waiting'
  if (full && (busy || entry.tone === 'waiting')) {
    const haloR = r + 20
    ctx.globalAlpha = alpha * 0.45 * (0.5 + 0.5 * Math.sin(time * 2.3 + x * 0.02))
    ctx.drawImage(getAgentGlowSprite(entry.color, Math.round(r * 0.4), haloR, '55'), x - haloR, y - haloR)
  }
  ctx.globalAlpha = alpha
  const runtime = isRuntime(entry.node.runtime) ? entry.node.runtime : null
  if (lead) {
    const well = r * 0.72
    drawCoreFx(ctx, x, y, well, entry.color, time, full && entry.stage === 'working', full)
  }
  // Rotating segmented status ring: with the work while busy, backwards while a result returns.
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(!full ? 0 : entry.stage === 'working' ? time * 0.7 : entry.stage === 'sent' ? -time * 0.35 : 0)
  segments(ctx, 0, 0, r - 1.5, lead ? 22 : 14)
  ctx.strokeStyle = entry.ringColor
  ctx.lineWidth = lead ? 3.6 : 3.1
  ctx.stroke()
  ctx.restore()
  if (moving && entry.node.attention === 'waiting') {
    // A quick ping on whoever is waiting for the user.
    ctx.strokeStyle = entry.color
    ctx.lineWidth = 1.2
    for (let i = 0; i < (full ? 2 : 1); i++) {
      const phase = (time * 0.9 + i * 0.5) % 1
      ctx.globalAlpha = alpha * (1 - phase) * 0.85
      circle(ctx, x, y, r + 3 + phase * 14)
      ctx.stroke()
    }
    ctx.globalAlpha = alpha
  }
  if (full && entry.node.activity) drawActivityEffect(ctx, entry, time)
  if (lead) drawLeadInstrument(ctx, entry, scene.dataRing, time, entry.dim ? 'still' : motion, scale)
  // Who: the runtime's own mark in the core. What state: a small badge on the rim.
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  if (entry.node.collapsed) {
    ctx.font = `700 12px ${MONO}`
    ctx.fillStyle = '#f2f9ff'
    ctx.fillText(`+${entry.node.hiddenChildren}`, x, y + 0.5)
  } else if (lead) {
    if (runtime) drawRuntimeMark(ctx, runtime, x, y - 4, r * 0.54)
    ctx.font = `800 9px ${MONO}`
    ctx.fillStyle = '#f2f9ff'
    ctx.fillText('LEAD', x, y + (runtime ? r * 0.36 : 0))
  } else if (runtime) drawRuntimeMark(ctx, runtime, x, y, r * 0.78)
  else {
    ctx.font = `700 11px ${MONO}`
    ctx.fillStyle = entry.color
    ctx.fillText(entry.node.glyph, x, y + 0.5)
  }
  if (entry.badge) {
    const bx = x + r * 0.74, by = y + r * 0.66
    circle(ctx, bx, by, 7.5)
    ctx.fillStyle = entry.color
    ctx.fill()
    ctx.lineWidth = 1.5
    ctx.strokeStyle = '#030a13'
    ctx.stroke()
    ctx.font = `800 10px ${MONO}`
    ctx.fillStyle = '#06111d'
    ctx.fillText(entry.badge, bx, by + 0.5)
  }
}

export function drawMissionDynamic(ctx: CanvasRenderingContext2D, scene: MissionScene, time: number, motion: MissionMotion, pixel: number, zoom = 1, hovered: string | null = null, view: Rect | null = null) {
  const scale = spriteScale(pixel)
  const unit = 1 / Math.max(0.1, zoom)
  const clock = motion === 'still' ? 0 : time
  ctx.save()
  ctx.shadowBlur = 0
  ctx.lineCap = 'round'
  setFocus(scene, hovered)
  if (motion !== 'still') drawMissionSignals(ctx, scene.beams, clock, motion, unit)
  for (let i = 0; i < scene.nodes.length; i++) drawCoreLive(ctx, scene.nodes[i], scene, clock, motion, scale)
  const chain = focusChain(scene, hovered)
  // A compact plate under the pointer, otherwise the selected one, opens to show its model line.
  const openId = hovered ?? scene.selected
  let open: SceneNode | undefined
  for (let i = 0; i < scene.nodes.length; i++) if (scene.nodes[i].box.id === openId && scene.nodes[i].expanded) open = scene.nodes[i]
  ctx.lineWidth = 1
  for (let i = 0; i < scene.satellites.length; i++) {
    const satellite = scene.satellites[i]
    // A tag that appears for the hovered chain takes the space.
    let covered = false
    for (let k = 0; k < satellite.covers.length; k++) if (tagShown(scene, satellite.covers[k], hovered)) covered = true
    if (covered || (open && overlapArea(open.expanded!, satellite.rect) > 0)) continue
    const { box, rect } = satellite
    const left = presence(scene, box.id)
    // A dotted tether from the rim of the core to the nearest point of the pill.
    const tx = Math.max(rect.x, Math.min(rect.x + rect.w, box.x)), ty = Math.max(rect.y, Math.min(rect.y + rect.h, box.y))
    const length = Math.hypot(tx - box.x, ty - box.y)
    ctx.globalAlpha = 0.55 * left
    if (length > box.r) {
      ctx.setLineDash(TETHER)
      ctx.beginPath()
      ctx.moveTo(box.x + (tx - box.x) / length * box.r, box.y + (ty - box.y) / length * box.r)
      ctx.lineTo(tx, ty)
      ctx.strokeStyle = satellite.color
      ctx.stroke()
      ctx.setLineDash(SOLID)
    }
    ctx.globalAlpha = left
    ctx.drawImage(pill('sat', rect, satellite.text, satellite.color, satellite.hot, SATELLITE_FONT, scale),
      rect.x - PAD, rect.y - PAD, rect.w + PAD * 2, rect.h + PAD * 2)
  }
  for (let i = 0; i < scene.tags.length; i++) {
    const tag = scene.tags[i]
    // A label the open plate would cut in half stays hidden.
    if (!tagShown(scene, i, hovered) || (open && overlapArea(open.expanded!, tag.rect) > 0)) continue
    ctx.globalAlpha = (scene.selected && !chain.has(tag.to) ? 0.45 : 1) * presence(scene, tag.to)
    ctx.drawImage(pill('tag', tag.rect, tag.text, tag.color, tag.hot, TAG_FONT, scale), tag.rect.x - PAD, tag.rect.y - PAD, tag.rect.w + PAD * 2, tag.rect.h + PAD * 2)
  }
  if (open) {
    ctx.globalAlpha = 1
    drawPlate(ctx, open, open.expanded!, false, scale)
  }
  // The hovered satellite names itself, otherwise the selected one.
  for (let i = 0; i < scene.moons.length; i++) {
    const moon = scene.moons[i]
    if (hovered ? moon.id !== hovered : !moon.selected) continue
    const w = Math.ceil(monoWidth(moon.label, SATELLITE_FONT) + 14), h = 19
    let x = moon.x - w / 2, y = moon.y - moon.r - h - 5
    if (view) {
      // Kept inside the pane.
      x = Math.max(view.x + 3, Math.min(view.x + view.w - w - 3, x))
      if (y < view.y + 3) y = moon.y + moon.r + 5
    }
    ctx.globalAlpha = 1
    ctx.drawImage(pill('moon', { x, y, w, h }, moon.label, moon.color, false, SATELLITE_FONT, scale), x - PAD, y - PAD, w + PAD * 2, h + PAD * 2)
  }
  ctx.restore()
}

// ─── Background ────────────────────────────────────────────────────────────

/** Deep space with a deterministic starfield, painted once per canvas size. */
export function paintStarfield(ctx: CanvasRenderingContext2D, width: number, height: number) {
  const gradient = ctx.createRadialGradient(width * 0.5, height * 0.22, 10, width * 0.5, height * 0.45, Math.max(width, height) * 0.85)
  gradient.addColorStop(0, '#0e203a')
  gradient.addColorStop(0.55, '#07111f')
  gradient.addColorStop(1, '#03070e')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, width, height)
  const count = Math.min(220, Math.round(width * height / 5200))
  ctx.fillStyle = '#b4e1ff'
  for (let i = 0; i < count; i++) {
    const x = ((i * 733 + 191) % 997) / 997 * width, y = ((i * 1373 + 431) % 991) / 991 * height
    ctx.globalAlpha = 0.18 + ((i * 37) % 11) / 11 * 0.42
    circle(ctx, x, y, i % 9 === 0 ? 1.25 : 0.7)
    ctx.fill()
  }
  ctx.globalAlpha = 1
}

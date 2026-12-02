/**
 * Geometry of the Mission Map "orbital constellation".
 *
 * The lead sits at the centre. Its reports circle it on a first orbit, each in a sector sized by its
 * sub-team; their reports sit on the next orbit, fanned around their parent's angle. Orbits are ellipses
 * so a portrait or landscape pane is filled. A solver tries orbit sizes and rotations and keeps the
 * largest picture in which cores, code plates and links do not touch. Plates sit against their core.
 *
 * The solve depends only on the shape of the team and the pane, never on status, so an agent does not
 * move when its work changes. Edge tags and activity satellites are placed afterwards, also without
 * overlaps. Pure: no canvas, no DOM. World units are CSS pixels at zoom 1.
 */
import type { MissionNode, MissionView } from './mission-model'
import { linkTag, satelliteText } from './constellation-model'

export interface Rect { x: number; y: number; w: number; h: number }
export interface Viewport { width: number; height: number }
export type Side = 'right' | 'left' | 'below' | 'above'

export interface NodeBox {
  id: string
  x: number
  y: number
  /** Outer radius of the status ring. */
  r: number
  /** Radius of everything drawn around the core (the lead's gauge and data ring). */
  reach: number
  plate: Rect
  /** Which side of the core the plate ended up on. */
  side: Side
  /** The plate had to move away from the rim, so a stem ties it back. */
  pushed: boolean
  /** Outer radius of everything round the core, satellites included. Equals `reach` without any. */
  belt: number
}

export interface MoonDot { id: string; parentId: string; x: number; y: number; r: number; /** Agents this dot stands for beyond itself. */ more: number }

export interface Beam {
  from: string
  to: string
  /** (x, y) pairs, evenly spaced along the path from parent to child. */
  points: Float32Array
}

export interface Label { id: string; text: string; rect: Rect }
export interface Orbit { rx: number; ry: number }

export interface ConstellationLayout {
  /** Narrow panes: two-line plates; the model line shows on hover or selection. */
  compact: boolean
  nodes: Map<string, NodeBox>
  beams: Beam[]
  /** Satellites: quiet and finished agents circling their parent's core. */
  moons: MoonDot[]
  /** Faint guide ellipses centred on the lead. */
  orbits: Orbit[]
  /** Keyed by the child agent of the link. */
  tags: Map<string, Label>
  /** Keyed by agent; only where there is free room. */
  satellites: Map<string, Label>
  /** A solo lead shows where its workers will appear. */
  slot: Rect | null
  bounds: Rect
  /** Team shape this was solved for, and the pane it was solved in. */
  signature: string
  viewport: Viewport
  /** Cores, plates and links that still touch; 0 unless the solver ran out of room. */
  crowding: number
}

export const beamSamples = (beam: Pick<Beam, 'points'>) => beam.points.length / 2
const MIN_SAMPLES = 33, MAX_SAMPLES = 161, SAMPLE_SPACING = 6

export const TAG_H = 15
export const TAG_FONT = 10
export const SATELLITE_H = 19
export const SATELLITE_FONT = 10.5
/** The lead's core is never drawn smaller than this across at the automatic zoom. */
export const MIN_LEAD_PIXELS = 56
/** A small team is zoomed in to fill the pane, a larger one stays near full size. */
const MAX_FIT = 1.25, MAX_FIT_SMALL = 1.6
const SMALL_TEAM = 3
export const MOON_R = 6
const MOON_PITCH = 16
const MOON_RINGS = 3
const COMPACT_WIDTH = 640
const MARGIN = 10
const FILL_WEIGHT = 0.1
/** A hop shorter than this, rim to rim, has no room to show its beam and tag. */
const MIN_HOP = 44
/** A plate sits this far from its core's rim. */
const PIN = 8
const PUSHES = [18, 36]

interface Sizes {
  plate: { w: number; h: number }
  /** The lead's plate grows to hold its whole title, up to this width and then onto a second line. */
  lead: { min: number; max: number; h: number; character: number }
  core: Record<MissionNode['role'], number>
  leadReach: number
}
export const FULL_SIZES: Sizes = { plate: { w: 172, h: 62 }, lead: { min: 176, max: 200, h: 62, character: 6.9 }, core: { lead: 34, sublead: 26, worker: 22 }, leadReach: 22 }
export const COMPACT_SIZES: Sizes = { plate: { w: 136, h: 42 }, lead: { min: 150, max: 200, h: 42, character: 6.6 }, core: { lead: 34, sublead: 20, worker: 18 }, leadReach: 18 }
export const TITLE_LINE = 15

/** Plate size for the lead. The estimate errs wide, so the real text never needs more room than planned. */
export function leadPlate(sizes: Sizes, name: string): { w: number; h: number } {
  const text = Array.from(name.normalize('NFC').replace(/\p{Mn}/gu, '')).length * sizes.lead.character + 22
  const w = Math.ceil(Math.max(sizes.lead.min, Math.min(sizes.lead.max, text)))
  return { w, h: sizes.lead.h + (text > sizes.lead.max ? TITLE_LINE : 0) }
}

const ringRadius = (reach: number, ring: number) => reach + 13 + ring * MOON_PITCH
const ringRoom = (reach: number, ring: number) => Math.floor(Math.PI * 2 * ringRadius(reach, ring) / MOON_PITCH)

/** Rings of satellites needed round a core, up to the most it carries. */
export function beltRings(reach: number, count: number): number {
  let rings = 0
  for (let left = count; left > 0 && rings < MOON_RINGS; rings++) left -= ringRoom(reach, rings)
  return rings
}
export const beltRadius = (reach: number, count: number) => count ? ringRadius(reach, beltRings(reach, count) - 1) + MOON_R + 2 : reach

/** Place each agent's satellites evenly on its rings; the last dot of a full belt stands for the rest. */
export function placeMoons(boxes: ReadonlyMap<string, NodeBox>, moons: readonly { id: string; parentId: string; kind: string }[]): MoonDot[] {
  const byParent = new Map<string, { id: string; kind: string }[]>()
  for (const moon of moons) {
    const list = byParent.get(moon.parentId)
    if (list) list.push(moon)
    else byParent.set(moon.parentId, [moon])
  }
  const dots: MoonDot[] = []
  for (const [parentId, list] of byParent) {
    const box = boxes.get(parentId)
    if (!box) continue
    // Unread results ride the inner ring; finished ones further out.
    const ordered = [...list].sort((a, b) => Number(a.kind === 'settled') - Number(b.kind === 'settled'))
    const rings = beltRings(box.reach, ordered.length)
    let room = 0
    for (let ring = 0; ring < rings; ring++) room += ringRoom(box.reach, ring)
    const shown = Math.min(ordered.length, room)
    let next = 0
    for (let ring = 0; ring < rings && next < shown; ring++) {
      const onRing = Math.min(ringRoom(box.reach, ring), shown - next)
      const radius = ringRadius(box.reach, ring)
      for (let i = 0; i < onRing; i++, next++) {
        const angle = -Math.PI / 2 + (i + (ring % 2) * 0.5) * Math.PI * 2 / onRing
        dots.push({ id: ordered[next].id, parentId, x: box.x + Math.cos(angle) * radius, y: box.y + Math.sin(angle) * radius, r: MOON_R,
          more: next === shown - 1 ? ordered.length - shown : 0 })
      }
    }
  }
  return dots
}

/** Cascadia Mono and Consolas advance about 0.6em. */
export const monoWidth = (text: string, size: number) => Array.from(text).length * size * 0.6

export const overlapArea = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))

function overlapCost(rect: Rect, obstacles: readonly Rect[], limit = Infinity): number {
  let cost = 0
  for (let i = 0; i < obstacles.length; i++) {
    const other = obstacles[i]
    const w = Math.min(rect.x + rect.w, other.x + other.w) - Math.max(rect.x, other.x)
    if (w <= 0) continue
    const h = Math.min(rect.y + rect.h, other.y + other.h) - Math.max(rect.y, other.y)
    if (h <= 0) continue
    cost += w * h
    if (cost >= limit) break
  }
  return cost
}

/**
 * First candidate that touches no obstacle. With `required`, a label that cannot be placed cleanly
 * takes the candidate with the least overlap; otherwise it is left out.
 */
export function placeLabel(candidates: readonly Rect[], obstacles: readonly Rect[], required = false): Rect | null {
  let best: Rect | null = null, bestCost = Infinity
  for (const candidate of candidates) {
    const cost = overlapCost(candidate, obstacles, bestCost)
    if (cost === 0) return candidate
    if (cost < bestCost) { best = candidate; bestCost = cost }
  }
  return required ? best : null
}

// ─── Team shape ────────────────────────────────────────────────────────────

interface Tree {
  root: string
  children: Map<string, string[]>
  depth: Map<string, number>
  parent: Map<string, string>
  /** Depth-first from the lead. */
  order: string[]
}

function buildTree(mission: MissionView): Tree | null {
  let root: string | undefined
  for (const node of mission.nodes.values()) if (node.role === 'lead') { root = node.id; break }
  if (!root) return null
  const linked = new Map<string, string[]>()
  for (const link of mission.links) {
    if (!mission.nodes.has(link.to)) continue
    const list = linked.get(link.from)
    if (list) list.push(link.to)
    else linked.set(link.from, [link.to])
  }
  const children = new Map<string, string[]>(), depth = new Map<string, number>(), parent = new Map<string, string>(), order: string[] = []
  // The visited check also breaks malformed cycles.
  const visit = (id: string, level: number) => {
    depth.set(id, level)
    order.push(id)
    const kids: string[] = []
    children.set(id, kids)
    for (const kid of linked.get(id) ?? []) {
      if (depth.has(kid)) continue
      kids.push(kid)
      parent.set(kid, id)
      visit(kid, level + 1)
    }
  }
  visit(root, 0)
  return { root, children, depth, parent, order }
}

function moonCounts(mission: MissionView): Map<string, number> {
  const counts = new Map<string, number>()
  for (const moon of mission.moons ?? []) counts.set(moon.parentId, (counts.get(moon.parentId) ?? 0) + 1)
  return counts
}

// Only the number of satellite rings counts, so one satellite more or less never moves an agent.
const signatureOf = (mission: MissionView, tree: Tree) => {
  const moons = moonCounts(mission)
  return `${mission.nodes.get(tree.root)!.name}#` + tree.order.map(id => {
    const node = mission.nodes.get(id)!
    const rings = beltRings(node.role === 'lead' ? 56 : 28, moons.get(id) ?? 0)
    return `${id}<${tree.parent.get(id) ?? ''}:${node.role}${node.collapsed ? 'c' : ''}${rings || ''}`
  }).join('|')
}

interface Slots {
  /** The lead's reports in clockwise order: where each sits (0 to 1) along the free arc, and its share of it. */
  ring: { id: string; at: number; share: number }[]
  /** Everyone further out, parents first: offset from the parent's bearing as a part of the parent's own arc. */
  outer: { id: string; parent: string; at: number; share: number; reports: number }[]
}

/** Weighted sectors: a report with a busy sub-team gets a wider slice of the sky. */
export function orbitSlots(tree: Pick<Tree, 'root' | 'children'>): Slots {
  const weights = new Map<string, number>()
  const weigh = (id: string): number => {
    const kids = tree.children.get(id) ?? []
    const leaves = kids.reduce((sum, kid) => sum + weigh(kid), 0) || 1
    weights.set(id, leaves)
    return leaves
  }
  weigh(tree.root)
  const slice = (id: string) => 1 + (weights.get(id)! - 1) * 0.65
  const split = (kids: readonly string[]) => {
    const total = kids.reduce((sum, kid) => sum + slice(kid), 0)
    let cursor = 0
    return kids.map(id => {
      const share = slice(id) / total
      cursor += share
      return { id, share, at: cursor - share / 2 }
    })
  }
  const ring = split(tree.children.get(tree.root) ?? [])
  const outer: Slots['outer'] = []
  const queue = ring.map(slot => slot.id)
  for (let i = 0; i < queue.length; i++) {
    const kids = tree.children.get(queue[i]) ?? []
    for (const slot of split(kids)) {
      outer.push({ id: slot.id, parent: queue[i], at: slot.at - 0.5, share: slot.share, reports: kids.length })
      queue.push(slot.id)
    }
  }
  return { ring, outer }
}

interface Fan {
  /** Half of the on-screen angle left free below the lead for its plate. */
  half: number
  /** Turns the whole figure a little off the vertical. */
  shift: number
  /** 1 clockwise, -1 mirrored. */
  mirror: number
}

/**
 * Bearings on orbits of a given shape. The sector under the lead is specified as it looks on screen, so
 * on a tall or flat ellipse its orbit angle is wider or narrower to match.
 */
export function orbitAngles(slots: Slots, fan: Fan, aspect: number): Map<string, number> {
  const gap = Math.atan(Math.tan(fan.half) * aspect)
  const free = Math.PI * 2 - gap * 2
  const angle = new Map<string, number>(), arc = new Map<string, number>()
  for (const slot of slots.ring) {
    angle.set(slot.id, Math.PI / 2 + fan.mirror * (gap + slot.at * free) + fan.shift)
    arc.set(slot.id, slot.share * free)
  }
  for (const slot of slots.outer) {
    // An outer arc stays near its parent's bearing, and opens with the number of reports.
    const span = Math.min(Math.PI * 0.78, Math.max(arc.get(slot.parent)!, Math.min(slot.reports, 4) * 0.42))
    angle.set(slot.id, angle.get(slot.parent)! + fan.mirror * slot.at * span)
    arc.set(slot.id, slot.share * span)
  }
  return angle
}

// ─── Beams ─────────────────────────────────────────────────────────────────

type Curve = readonly [number, number, number, number, number, number, number, number]
const cubic = (a: number, b: number, c: number, d: number, t: number) => {
  const m = 1 - t
  return m * m * m * a + 3 * m * m * t * b + 3 * m * t * t * c + t * t * t * d
}

type Core = Pick<NodeBox, 'x' | 'y' | 'reach'>

/** The path of a link: a gentle arc that leaves and arrives on the rim, bending the same way round for every link. */
export function beamCurve(from: Core, to: Core): Curve {
  const dx = to.x - from.x, dy = to.y - from.y
  const length = Math.hypot(dx, dy) || 1
  const bend = Math.min(42, length * 0.17)
  const nx = -dy / length * bend, ny = dx / length * bend
  const c1x = from.x + dx * 0.3 + nx, c1y = from.y + dy * 0.3 + ny
  const c2x = from.x + dx * 0.72 + nx * 0.75, c2y = from.y + dy * 0.72 + ny * 0.75
  const rim = (core: Core, towardX: number, towardY: number, pad: number): [number, number] => {
    const vx = towardX - core.x, vy = towardY - core.y
    const size = Math.hypot(vx, vy) || 1
    const distance = Math.min(core.reach + pad, size)
    return [core.x + vx / size * distance, core.y + vy / size * distance]
  }
  const [x1, y1] = rim(from, c1x, c1y, 2), [x2, y2] = rim(to, c2x, c2y, 2)
  return [x1, y1, c1x, c1y, c2x, c2y, x2, y2]
}

const curveX = (c: Curve, t: number) => cubic(c[0], c[2], c[4], c[6], t)
const curveY = (c: Curve, t: number) => cubic(c[1], c[3], c[5], c[7], t)

/** Resample a curve so equal steps are equal distances: comets then travel at one speed. */
function sampleCurve(curve: Curve): Float32Array {
  const steps = 80
  const dense: number[] = [curve[0], curve[1]], lengths: number[] = [0]
  for (let i = 1; i <= steps; i++) {
    const x = curveX(curve, i / steps), y = curveY(curve, i / steps)
    lengths.push(lengths[i - 1] + Math.hypot(x - dense[dense.length - 2], y - dense[dense.length - 1]))
    dense.push(x, y)
  }
  const total = lengths[steps]
  const count = Math.max(MIN_SAMPLES, Math.min(MAX_SAMPLES, Math.ceil(total / SAMPLE_SPACING) + 1))
  const points = new Float32Array(count * 2)
  let at = 1
  for (let i = 0; i < count; i++) {
    const target = total * i / (count - 1)
    while (at < steps && lengths[at] < target) at++
    const span = lengths[at] - lengths[at - 1]
    const mix = span > 0 ? Math.max(0, Math.min(1, (target - lengths[at - 1]) / span)) : 0
    points[i * 2] = dense[(at - 1) * 2] + (dense[at * 2] - dense[(at - 1) * 2]) * mix
    points[i * 2 + 1] = dense[(at - 1) * 2 + 1] + (dense[at * 2 + 1] - dense[(at - 1) * 2 + 1]) * mix
  }
  return points
}

// ─── Solver ────────────────────────────────────────────────────────────────

const coreRect = (box: Pick<NodeBox, 'x' | 'y' | 'belt'>, pad: number): Rect => ({ x: box.x - box.belt - pad, y: box.y - box.belt - pad, w: (box.belt + pad) * 2, h: (box.belt + pad) * 2 })
const dot = (x: number, y: number, size = 5): Rect => ({ x: x - size / 2, y: y - size / 2, w: size, h: size })

interface PlateSpot { rect: Rect; side: Side; dx: number; dy: number; pushed: boolean }

/** Places a plate can sit around a core, each with the direction it points: against the rim, then pushed out. */
function plateSpots(box: Pick<NodeBox, 'x' | 'y' | 'r' | 'reach' | 'belt'>, w: number, h: number): PlateSpot[] {
  const { x, y } = box
  // Against the rim; round satellites when the core has them.
  const r = box.belt > box.reach ? box.belt - PIN + 3 : box.r
  const spot = (px: number, py: number, side: Side, dx: number, dy: number, pushed = false): PlateSpot => {
    const length = Math.hypot(dx, dy)
    return { rect: { x: px, y: py, w, h }, side, dx: dx / length, dy: dy / length, pushed }
  }
  const near = r + PIN, slant = r * 0.72 + PIN
  const spots = [
    spot(x + near, y - h / 2, 'right', 1, 0),
    spot(x - near - w, y - h / 2, 'left', -1, 0),
    spot(x - w / 2, y + near, 'below', 0, 1),
    spot(x - w / 2, y - near - h, 'above', 0, -1),
    spot(x + slant, y + 2, 'right', 1, 0.45),
    spot(x + slant, y - h - 2, 'right', 1, -0.45),
    spot(x - slant - w, y + 2, 'left', -1, 0.45),
    spot(x - slant - w, y - h - 2, 'left', -1, -0.45),
    spot(x - w * 0.22, y + near, 'below', 0.55, 0.85),
    spot(x - w * 0.78, y + near, 'below', -0.55, 0.85),
    spot(x - w * 0.22, y - near - h, 'above', 0.55, -0.85),
    spot(x - w * 0.78, y - near - h, 'above', -0.55, -0.85),
  ]
  for (const push of PUSHES) {
    const far = near + push
    spots.push(
      spot(x + far, y - h / 2, 'right', 1, 0, true),
      spot(x - far - w, y - h / 2, 'left', -1, 0, true),
      spot(x - w / 2, y + far, 'below', 0, 1, true),
      spot(x - w / 2, y - far - h, 'above', 0, -1, true),
    )
  }
  return spots
}

interface Params extends Fan { rx: number; ry: number; step: number; stagger: number }

interface Solved {
  nodes: Map<string, NodeBox>
  curves: { from: string; to: string; curve: Curve }[]
  orbits: Orbit[]
  crowding: number
  bounds: Rect
  params?: Params
}

function corePositions(mission: MissionView, tree: Tree, slots: Slots, sizes: Sizes, params: Params): Map<string, NodeBox> {
  const nodes = new Map<string, NodeBox>()
  const moons = moonCounts(mission)
  const angles = orbitAngles(slots, params, params.ry / params.rx)
  const staggered = new Map(slots.ring.map((slot, index) => [slot.id, index % 2 ? params.stagger : 1]))
  for (const id of tree.order) {
    const node = mission.nodes.get(id)!
    const depth = tree.depth.get(id)!
    const r = sizes.core[node.role]
    const reach = node.role === 'lead' ? r + sizes.leadReach : r + 6
    const belt = beltRadius(reach, moons.get(id) ?? 0)
    let x = 0, y = 0
    if (depth > 0) {
      const angle = angles.get(id)!
      const far = depth === 1 ? staggered.get(id)! : params.stagger + (depth - 1) * params.step
      x = Math.cos(angle) * params.rx * far
      y = Math.sin(angle) * params.ry * far
    }
    nodes.set(id, { id, x, y, r, reach, belt, plate: { x: 0, y: 0, w: 0, h: 0 }, side: 'below', pushed: false })
  }
  return nodes
}

function extent(rects: readonly Rect[]): Rect {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const rect of rects) {
    if (rect.x < minX) minX = rect.x
    if (rect.y < minY) minY = rect.y
    if (rect.x + rect.w > maxX) maxX = rect.x + rect.w
    if (rect.y + rect.h > maxY) maxY = rect.y + rect.h
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

/** Running extent of everything laid so far. It only grows, so it bounds how good a candidate can still be. */
interface Box { minX: number; minY: number; maxX: number; maxY: number }
const grow = (box: Box, rect: Rect) => {
  if (rect.x < box.minX) box.minX = rect.x
  if (rect.y < box.minY) box.minY = rect.y
  if (rect.x + rect.w > box.maxX) box.maxX = rect.x + rect.w
  if (rect.y + rect.h > box.maxY) box.maxY = rect.y + rect.h
}

const fitScale = (bounds: Pick<Rect, 'w' | 'h'>, viewport: Viewport) =>
  Math.min(Math.max(1, viewport.width - MARGIN * 2) / bounds.w, Math.max(1, viewport.height - MARGIN * 2) / bounds.h)

/** Penalty, never above 0.2, for links much longer than the rest and for long links overall. */
function sprawl(curves: Solved['curves'], viewport: Viewport) {
  if (!curves.length) return 0
  const lengths = curves.map(({ curve }) => Math.hypot(curve[6] - curve[0], curve[7] - curve[1])).sort((a, b) => a - b)
  const typical = Math.max(40, lengths[Math.floor((lengths.length - 1) / 2)])
  const mean = lengths.reduce((sum, length) => sum + length, 0) / lengths.length
  return Math.min(1, Math.max(0, lengths[lengths.length - 1] / typical - 1.25)) * 0.12 + Math.min(1, mean / Math.hypot(viewport.width, viewport.height)) * 0.08
}

/** Penalty, never above 0.1, for pushing the lead (at the origin) away from the middle of the picture. */
const offCentre = ({ x, y, w, h }: Rect) => Math.min(1, Math.hypot((x + w / 2) / w, (y + h / 2) / h) * 2.5) * 0.1

const rate = (solved: Solved, viewport: Viewport) => quality(solved.bounds.w, solved.bounds.h, viewport) - sprawl(solved.curves, viewport) - offCentre(solved.bounds)

/** Bigger on screen first; among pictures that already show at full size, the one that fills the pane. */
function quality(w: number, h: number, viewport: Viewport) {
  const shown = Math.min(1, Math.min((viewport.width - MARGIN * 2) / w, (viewport.height - MARGIN * 2) / h))
  const fill = Math.min(1, w * shown / viewport.width) * Math.min(1, h * shown / viewport.height)
  return shown + FILL_WEIGHT * fill
}

/** The same, ignoring the fill bonus: what a half-built picture can still reach. */
const ceiling = (box: Box, viewport: Viewport) =>
  Math.min(1, (viewport.width - MARGIN * 2) / (box.maxX - box.minX), (viewport.height - MARGIN * 2) / (box.maxY - box.minY)) + FILL_WEIGHT

/**
 * Lay plates and tag slots around fixed cores. Gives up once it is more crowded than `limit`,
 * or, with a clean picture already in hand (`beat`), once it can no longer be better.
 */
function furnish(tree: Tree, sizes: Sizes, nodes: Map<string, NodeBox>, title: { w: number; h: number }, params: Params, viewport: Viewport, limit: number, beat: number): Solved | null {
  const cores: Rect[] = []
  const reach: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const box of nodes.values()) {
    const rect = coreRect(box, 1)
    cores.push(rect)
    grow(reach, rect)
  }
  // Cores that touch each other rule a candidate out before any plate is tried.
  let crowding = 0
  for (let i = 0; i < cores.length; i++) for (let j = i + 1; j < cores.length; j++) crowding += overlapArea(cores[i], cores[j]) * 4
  if (crowding > limit) return null
  const curves: Solved['curves'] = []
  const beamDots: Rect[][] = []
  const beamBoxes: Rect[] = []
  /** Overlap with every beam but `skip`, looking inside a beam only when its box is touched. */
  const beamCost = (rect: Rect, limit: number, skip = -1) => {
    let cost = 0
    for (let i = 0; i < beamDots.length && cost < limit; i++) {
      if (i !== skip && overlapArea(rect, beamBoxes[i]) > 0) cost += overlapCost(rect, beamDots[i], limit - cost)
    }
    return cost
  }
  for (const id of tree.order) {
    const from = tree.parent.get(id)
    if (!from) continue
    const curve = beamCurve(nodes.get(from)!, nodes.get(id)!)
    curves.push({ from, to: id, curve })
    const dots: Rect[] = []
    const count = Math.max(8, Math.min(24, Math.round(Math.hypot(curve[6] - curve[0], curve[7] - curve[1]) / 14)))
    for (let i = 0; i <= count; i++) {
      const rect = dot(curveX(curve, i / count), curveY(curve, i / count))
      dots.push(rect)
      grow(reach, rect)
    }
    beamDots.push(dots)
    beamBoxes.push(extent(dots))
  }
  const solid: Rect[] = [...cores]
  for (let index = 0; index < curves.length; index++) {
    // Rim to rim, a hop needs room for a burst to be seen.
    const { curve } = curves[index]
    const hop = Math.hypot(curve[6] - curve[0], curve[7] - curve[1])
    if (hop < MIN_HOP) crowding += (MIN_HOP - hop) * 12
  }
  if (crowding > limit) return null
  if (beat > -Infinity && ceiling(reach, viewport) <= beat) return null
  const roomW = viewport.width - MARGIN * 2, roomH = viewport.height - MARGIN * 2
  for (const id of tree.order) {
    const box = nodes.get(id)!
    const parent = tree.parent.get(id)
    let spots: PlateSpot[]
    let ux = 0, uy = 1
    if (!parent) {
      // The lead's plate always sits under its core, clear of the instrument rings.
      spots = [{ rect: { x: box.x - title.w / 2, y: box.y + box.belt + 2, w: title.w, h: title.h }, side: 'below', dx: 0, dy: 1, pushed: false }]
    } else {
      // Outward means away from the parent.
      const from = nodes.get(parent)!
      const length = Math.hypot(box.x - from.x, box.y - from.y) || 1
      ux = (box.x - from.x) / length
      uy = (box.y - from.y) / length
      spots = plateSpots(box, sizes.plate.w, sizes.plate.h)
    }
    let chosen: PlateSpot | null = null, chosenCost = Infinity, chosenScore = -Infinity
    for (const spot of spots) {
      const outward = spot.dx * ux + spot.dy * uy
      // A plate that would sit between a core and its parent is a last resort.
      let cost = (outward < -0.35 ? 400 : 0) + overlapCost(spot.rect, solid, chosenCost + 1)
      if (cost <= chosenCost) cost += beamCost(spot.rect, chosenCost - cost + 1) * 3
      if (cost > chosenCost) continue
      // Among free spots: against the rim, then the one that keeps the map large, then the outer side.
      const shown = Math.min(1,
        roomW / (Math.max(reach.maxX, spot.rect.x + spot.rect.w) - Math.min(reach.minX, spot.rect.x)),
        roomH / (Math.max(reach.maxY, spot.rect.y + spot.rect.h) - Math.min(reach.minY, spot.rect.y)))
      const score = shown * 6 + outward * 0.4 - (spot.pushed ? 1.1 : 0)
      if (cost < chosenCost || score > chosenScore) { chosen = spot; chosenCost = cost; chosenScore = score }
    }
    crowding += chosenCost
    if (crowding > limit) return null
    box.plate = chosen!.rect
    box.side = chosen!.side
    box.pushed = chosen!.pushed
    solid.push(chosen!.rect)
    grow(reach, chosen!.rect)
    if (beat > -Infinity && ceiling(reach, viewport) <= beat) return null
  }
  const orbits: Orbit[] = []
  const depths = Math.max(0, ...tree.depth.values())
  for (let depth = 1; depth <= depths; depth++) {
    const far = depth === 1 ? 1 : params.stagger + (depth - 1) * params.step
    orbits.push({ rx: params.rx * far, ry: params.ry * far })
  }
  return { nodes, curves, orbits, crowding, params, bounds: { x: reach.minX, y: reach.minY, w: reach.maxX - reach.minX, h: reach.maxY - reach.minY } }
}

const RADII = [58, 70, 82, 94, 106, 118, 131, 145, 161, 178, 197, 218, 242, 270, 302, 340, 385, 438, 500, 575, 660, 760]
/** Half-angles to try for the free sector under the lead, and how far to turn the figure. */
const HALVES = [38, 50, 64].map(degrees => degrees * Math.PI / 180)
const SHIFTS = [0, -0.3, 0.3]
/** Work limits per solve, counted in candidates furnished. */
const AFTER_CLEAN = 360, WITHOUT_CLEAN = 1600

function solve(mission: MissionView, tree: Tree, viewport: Viewport, sizes: Sizes): Solved {
  const slots = orbitSlots(tree)
  const title = leadPlate(sizes, mission.nodes.get(tree.root)!.name)
  const depths = Math.max(...tree.depth.values())
  const big = tree.order.length > 20
  const steps = depths > 1 ? [0.45, 0.62, 0.84] : [1]
  const reports = slots.ring.length
  const staggers = reports >= 7 ? [1, 1.45, 1.85] : sizes === COMPACT_SIZES && reports >= 3 ? [1, 1.4] : [1]
  // A lone report has few places to go, so it may swing right round to the side.
  const shifts = reports === 1 ? [0, -1.1, 1.1, -0.55, 0.55] : big ? [0] : SHIFTS
  const mirrors = reports > 1 && !big ? [1, -1] : [1]
  const radii = big || reports >= 7 ? RADII.filter((_, i) => i % 2 === 1) : RADII
  // Rank every candidate by what its cores alone allow, without building it.
  const candidates: { params: Params; bound: number }[] = []
  const index = new Map(tree.order.map((id, i) => [id, i]))
  const ringAt = slots.ring.map(slot => index.get(slot.id)!)
  const outerAt = slots.outer.map(slot => ({ self: index.get(slot.id)!, parent: index.get(slot.parent)! }))
  const bearing = new Float64Array(tree.order.length), arc = new Float64Array(tree.order.length)
  const depthOf = tree.order.map(id => tree.depth.get(id)!)
  const leadReach = beltRadius(sizes.core.lead + sizes.leadReach, moonCounts(mission).get(tree.root) ?? 0)
  for (const rx of radii) {
    for (const ry of radii) {
      // Keep orbits recognisably round-ish.
      if (rx > ry * 3.2 || ry > rx * 3.2) continue
      for (const half of HALVES) {
        const gap = Math.atan(Math.tan(half) * ry / rx), free = Math.PI * 2 - gap * 2
        for (const shift of shifts) {
          for (const mirror of mirrors) {
            for (let i = 0; i < ringAt.length; i++) {
              bearing[ringAt[i]] = Math.PI / 2 + mirror * (gap + slots.ring[i].at * free) + shift
              arc[ringAt[i]] = slots.ring[i].share * free
            }
            for (let i = 0; i < outerAt.length; i++) {
              const slot = slots.outer[i], { self, parent } = outerAt[i]
              const span = Math.min(Math.PI * 0.78, Math.max(arc[parent], Math.min(slot.reports, 4) * 0.42))
              bearing[self] = bearing[parent] + mirror * slot.at * span
              arc[self] = slot.share * span
            }
            for (const step of steps) {
              for (const stagger of staggers) {
                let left = 0, right = 0, top = 0, bottom = 0
                for (let i = 1; i < depthOf.length; i++) {
                  const ring = depthOf[i] === 1 ? ringAt.indexOf(i) : -1
                  const far = ring >= 0 ? (ring % 2 ? stagger : 1) : stagger + (depthOf[i] - 1) * step
                  const x = Math.cos(bearing[i]) * far * rx, y = Math.sin(bearing[i]) * far * ry
                  if (x < left) left = x
                  if (x > right) right = x
                  if (y < top) top = y
                  if (y > bottom) bottom = y
                }
                const w = Math.max(right - left + sizes.core.worker * 2 + 12, title.w)
                // Under the lead there is always at least its plate.
                const under = Math.max(bottom + sizes.core.worker, leadReach + title.h)
                const h = under - top + Math.max(leadReach, sizes.core.worker) + 12
                // Small orbits first among equals: they are the ones that can still grow.
                candidates.push({ params: { rx, ry, half, shift, mirror, step, stagger }, bound: quality(w, h + sizes.plate.h, viewport) + FILL_WEIGHT * 0.5 - (rx + ry) * 1e-6 })
              }
            }
          }
        }
      }
    }
  }
  candidates.sort((a, b) => b.bound - a.bound)
  let clean: Solved | null = null, best = -Infinity
  let rough: Solved | null = null
  let tried = 0, sinceClean = 0
  for (const { params, bound } of candidates) {
    if (clean ? best >= bound || sinceClean > AFTER_CLEAN : tried > WITHOUT_CLEAN && rough !== null) break
    const result = furnish(tree, sizes, corePositions(mission, tree, slots, sizes, params), title, params, viewport, clean ? 0 : rough ? rough.crowding : Infinity, best)
    tried++
    if (clean) sinceClean++
    if (!result) continue
    if (result.crowding === 0) {
      const score = rate(result, viewport)
      if (score > best) { clean = result; best = score }
    } else if (!clean && (!rough || result.crowding < rough.crowding)) rough = result
  }
  if (clean) return stretch(tree, sizes, title, tighten(tree, sizes, title, clean, viewport), viewport)
  // Nothing fitted cleanly: open the roughest candidate's orbits until everything separates.
  let result = rough!
  const from = result.params!
  for (let spread = 1.15; result.crowding > 0 && spread < 3; spread *= 1.15) {
    const params = { ...from, rx: from.rx * spread, ry: from.ry * spread }
    const wider = furnish(tree, sizes, corePositions(mission, tree, slots, sizes, params), title, params, viewport, result.crowding - 1, -Infinity)
    if (wider) result = wider
  }
  return result
}

/** A picture at least this large needs no second attempt. */
const GOOD_FIT = 0.9

function solveBest(mission: MissionView, tree: Tree, viewport: Viewport): { solved: Solved; compact: boolean } {
  const narrow = viewport.width < COMPACT_WIDTH
  let compact = narrow
  let solved = solve(mission, tree, viewport, narrow ? COMPACT_SIZES : FULL_SIZES)
  let scale = fitScale(solved.bounds, viewport)
  const consider = (sizes: Sizes, shape: Viewport, margin: number) => {
    const other = solve(mission, tree, shape, sizes)
    const next = fitScale(other.bounds, viewport)
    // A clean picture beats a crowded one; between equals the larger wins.
    const better = other.crowding === 0 && solved.crowding > 0 ? true : other.crowding > 0 && solved.crowding === 0 ? false : next > scale + margin
    if (better) { solved = other; scale = next; compact = sizes === COMPACT_SIZES }
  }
  // A very wide pane can strand a big team on flat orbits; a squarer solve often fits it far better.
  if (scale < GOOD_FIT && viewport.width > viewport.height * 1.25) consider(narrow ? COMPACT_SIZES : FULL_SIZES, { width: viewport.height * 1.15, height: viewport.height }, 0.02)
  if (!narrow && (scale < 0.82 || solved.crowding > 0)) consider(COMPACT_SIZES, viewport, 0.06)
  return { solved, compact }
}

const PULLS = [0.62, 0.72, 0.82, 0.91]
const SWINGS = [0, 0.22, -0.22]

/**
 * The orbits are shared, so one agent can be left far from its parent. Move each one closer, deepest
 * first, while nothing touches and the picture does not get smaller on screen.
 */
function tighten(tree: Tree, sizes: Sizes, title: { w: number; h: number }, start: Solved, viewport: Viewport): Solved {
  if (tree.order.length > 20) return start
  const shown = (solved: Solved) => Math.min(1, fitScale(solved.bounds, viewport))
  const length = (solved: Solved, id: string) => {
    const box = solved.nodes.get(id)!, parent = solved.nodes.get(tree.parent.get(id)!)!
    return Math.hypot(box.x - parent.x, box.y - parent.y)
  }
  let current = start
  for (let pass = 0; pass < 2; pass++) {
    // The longest links first: they are what unbalances the picture.
    const order = tree.order.slice(1).sort((a, b) => length(current, b) - length(current, a))
    let moved = false
    for (const id of order) {
      search: for (const pull of PULLS) {
        for (const swing of SWINGS) {
          const nodes = new Map<string, NodeBox>()
          for (const box of current.nodes.values()) nodes.set(box.id, { ...box })
          const box = nodes.get(id)!, parent = nodes.get(tree.parent.get(id)!)!
          const angle = Math.atan2(box.y - parent.y, box.x - parent.x) + swing
          const distance = Math.hypot(box.x - parent.x, box.y - parent.y) * pull
          const dx = parent.x + Math.cos(angle) * distance - box.x, dy = parent.y + Math.sin(angle) * distance - box.y
          // Its own reports travel with it.
          const queue = [id]
          while (queue.length) {
            const next = queue.pop()!
            const moving = nodes.get(next)!
            moving.x += dx
            moving.y += dy
            queue.push(...(tree.children.get(next) ?? []))
          }
          const result = furnish(tree, sizes, nodes, title, current.params!, viewport, 0, -Infinity)
          if (result && result.crowding === 0 && shown(result) >= shown(current) - 0.004 && rate(result, viewport) > rate(current, viewport) + 0.002) {
            current = result
            moved = true
            break search
          }
        }
      }
    }
    if (!moved) break
  }
  return { ...current, orbits: guideOrbits(tree, current) }
}

const STRETCHES = [1.75, 1.55, 1.4, 1.25, 1.12]

/**
 * A pane much taller (or wider) than the picture would show mostly empty sky. Spread the agents along the
 * spare direction while nothing touches and nothing gets smaller on screen.
 */
function stretch(tree: Tree, sizes: Sizes, title: { w: number; h: number }, start: Solved, viewport: Viewport): Solved {
  const shown = (solved: Solved) => Math.min(1, fitScale(solved.bounds, viewport))
  let current = start
  for (const axis of ['y', 'x'] as const) {
    for (const factor of STRETCHES) {
      const nodes = new Map<string, NodeBox>()
      for (const box of current.nodes.values()) nodes.set(box.id, { ...box, [axis]: box[axis] * factor })
      const result = furnish(tree, sizes, nodes, title, current.params!, viewport, 0, -Infinity)
      if (!result || result.crowding > 0 || shown(result) < shown(current) - 0.004) continue
      const grown = { ...current.params!, [axis === 'x' ? 'rx' : 'ry']: current.params![axis === 'x' ? 'rx' : 'ry'] * factor }
      current = { ...result, params: grown, orbits: current.orbits.map(orbit => axis === 'x' ? { rx: orbit.rx * factor, ry: orbit.ry } : { rx: orbit.rx, ry: orbit.ry * factor }) }
      break
    }
  }
  return current
}

/** Guide rings follow where each depth actually ended up, keeping the solved ellipse's shape. */
function guideOrbits(tree: Tree, solved: Solved): Orbit[] {
  const { rx, ry } = solved.params!
  const sums: number[] = [], counts: number[] = []
  for (const id of tree.order.slice(1)) {
    const box = solved.nodes.get(id)!, depth = tree.depth.get(id)!
    sums[depth] = (sums[depth] ?? 0) + Math.hypot(box.x / rx, box.y / ry)
    counts[depth] = (counts[depth] ?? 0) + 1
  }
  const orbits: Orbit[] = []
  for (let depth = 1; depth < sums.length; depth++) if (counts[depth]) orbits.push({ rx: rx * sums[depth] / counts[depth], ry: ry * sums[depth] / counts[depth] })
  return orbits
}

// ─── Solo ──────────────────────────────────────────────────────────────────

function solveSolo(tree: Tree, viewport: Viewport, name: string, satellites: number): { solved: Solved; slot: Rect } {
  const w = Math.max(240, Math.min(300, viewport.width - MARGIN * 4))
  const r = 44, reach = r + 24, belt = beltRadius(reach, satellites)
  const wraps = leadPlate({ ...FULL_SIZES, lead: { ...FULL_SIZES.lead, max: w } }, name).h > FULL_SIZES.lead.h
  const plate = { x: -w / 2, y: belt + 8, w, h: FULL_SIZES.lead.h + (wraps ? TITLE_LINE : 0) }
  const slotW = Math.max(w, Math.min(340, viewport.width - MARGIN * 3))
  const slot = { x: -slotW / 2, y: plate.y + plate.h + 56, w: slotW, h: 58 }
  const box: NodeBox = { id: tree.root, x: 0, y: 0, r, reach, belt, plate, side: 'below', pushed: false }
  return { slot, solved: { nodes: new Map([[box.id, box]]), curves: [], orbits: [{ rx: belt + 34, ry: belt + 34 }, { rx: belt + 108, ry: belt + 108 }], crowding: 0,
    bounds: extent([coreRect(box, 4), plate, slot]) } }
}

/** The hop into an agent that is itself waiting for the user wears its tag all the time. */
export const needsTag = (mission: Pick<MissionView, 'nodes'>, childId: string) => {
  const status = mission.nodes.get(childId)?.status
  return status === 'waiting_approval' || status === 'waiting_input'
}

// ─── Edge tags and satellites ──────────────────────────────────────────────

function placeLabels(mission: MissionView, compact: boolean, nodes: Map<string, NodeBox>, beams: Beam[]) {
  const solid: Rect[] = []
  for (const box of nodes.values()) solid.push(box.plate, coreRect(box, 0))
  const beamDots = beams.map(beam => {
    const dots: Rect[] = []
    for (let i = 0; i < beamSamples(beam); i++) dots.push(dot(beam.points[i * 2], beam.points[i * 2 + 1]))
    return dots
  })
  const tags = new Map<string, Label>(), satellites = new Map<string, Label>()
  const taken: Rect[] = []
  const links = new Map(mission.links.map(link => [link.to, link]))
  // The needs-you path gets the best spots first.
  const ranked = beams.map((beam, index) => ({ beam, index })).sort((a, b) => Number(links.get(b.beam.to)?.alert === 'waiting') - Number(links.get(a.beam.to)?.alert === 'waiting'))
  for (const { beam, index } of ranked) {
    const link = links.get(beam.to)
    if (!link) continue
    const text = linkTag(link)
    const w = monoWidth(text, TAG_FONT) + (compact ? 6 : 8)
    const candidates: Rect[] = []
    const at = (stop: number, shiftX: number, shiftY: number) => {
      const i = Math.round(stop * (beamSamples(beam) - 1)) * 2
      candidates.push({ x: beam.points[i] - w / 2 + shiftX, y: beam.points[i + 1] - TAG_H / 2 + shiftY, w, h: TAG_H })
    }
    // Centred on the beam first, then just beside it.
    for (const stop of [0.52, 0.6, 0.44, 0.68, 0.36, 0.76, 0.28]) at(stop, 0, 0)
    for (const stop of [0.52, 0.66, 0.38]) { at(stop, w / 2 + 5, 0); at(stop, -w / 2 - 5, 0); at(stop, 0, TAG_H / 2 + 4); at(stop, 0, -TAG_H / 2 - 4) }
    const others = beamDots.filter((_, i) => i !== index).flat()
    const rect = placeLabel(candidates, [...solid, ...taken, ...others], true)!
    tags.set(beam.to, { id: beam.to, text, rect })
    taken.push(rect)
  }
  // Activity pills keep clear of every link and of the tags that show without hovering.
  const standing = [...tags].filter(([id]) => needsTag(mission, id)).map(([, label]) => label.rect)
  const clearance = beams.flatMap(beam => Array.from({ length: beamSamples(beam) }, (_, i) => dot(beam.points[i * 2], beam.points[i * 2 + 1], 8)))
  const boxes = [...nodes.values()].sort((a, b) => Number(mission.nodes.get(b.id)!.attention === 'waiting') - Number(mission.nodes.get(a.id)!.attention === 'waiting'))
  const placed: Rect[] = []
  for (const box of boxes) {
    const text = satelliteText(mission.nodes.get(box.id)!)
    if (!text) continue
    const w = monoWidth(text, SATELLITE_FONT) + 14, h = SATELLITE_H
    const candidates: Rect[] = []
    for (const far of [8, 20]) {
      for (const [dx, dy] of [[0.8, -0.6], [-0.8, -0.6], [1, 0], [-1, 0], [0.8, 0.6], [-0.8, 0.6], [0, -1], [0, 1]]) {
        const distance = box.reach + far
        const cx = box.x + dx * distance, cy = box.y + dy * distance
        candidates.push({ x: dx > 0.1 ? cx : dx < -0.1 ? cx - w : cx - w / 2, y: dy > 0.9 ? cy : dy < -0.9 ? cy - h : cy - h / 2, w, h })
      }
    }
    // Every solid thing, beam and tag is off limits; without free room the status line says it alone.
    const rect = placeLabel(candidates, [...solid, ...standing, ...placed, ...clearance])
    if (!rect) continue
    satellites.set(box.id, { id: box.id, text, rect })
    placed.push(rect)
  }
  return { tags, satellites }
}

// ─── Layout ────────────────────────────────────────────────────────────────

/** A solve is kept while its pane only shrinks a little (the detail panel opening), so nothing jumps. */
function reusable(previous: ConstellationLayout, signature: string, viewport: Viewport) {
  if (previous.signature !== signature) return false
  const { width, height } = previous.viewport
  if (viewport.width === width && viewport.height === height) return true
  return viewport.width <= width + 1 && viewport.width >= width * 0.6 && viewport.height <= height * 1.08 && viewport.height >= height * 0.8
    && fitScale(previous.bounds, viewport) >= 0.8
}

export function layoutConstellation(mission: MissionView, viewport: Viewport, previous?: ConstellationLayout | null): ConstellationLayout | null {
  const tree = buildTree(mission)
  if (!tree) return null
  const signature = signatureOf(mission, tree)
  let base: Pick<ConstellationLayout, 'compact' | 'nodes' | 'beams' | 'orbits' | 'slot' | 'viewport' | 'crowding'> & { solvedBounds: Rect }
  if (previous && reusable(previous, signature, viewport)) {
    base = { ...previous, solvedBounds: previous.bounds }
  } else {
    let solved: Solved, slot: Rect | null = null, compact = false
    if (tree.order.length === 1) ({ solved, slot } = solveSolo(tree, viewport, mission.nodes.get(tree.root)!.name, moonCounts(mission).get(tree.root) ?? 0))
    else {
      ;({ solved, compact } = solveBest(mission, tree, viewport))
    }
    base = { compact, nodes: solved.nodes, orbits: solved.orbits, slot, viewport, crowding: solved.crowding, solvedBounds: solved.bounds,
      beams: solved.curves.map(({ from, to, curve }) => ({ from, to, points: sampleCurve(curve) })) }
  }
  const { tags, satellites } = placeLabels(mission, base.compact, base.nodes, base.beams)
  const rects: Rect[] = []
  // The fit frames what is always on screen. Tags that appear on demand do not shrink the map.
  for (const box of base.nodes.values()) rects.push(box.plate, coreRect(box, 4))
  for (const [id, label] of tags) if (needsTag(mission, id)) rects.push(label.rect)
  for (const label of satellites.values()) rects.push(label.rect)
  for (const beam of base.beams) for (let i = 0; i < beamSamples(beam); i++) rects.push(dot(beam.points[i * 2], beam.points[i * 2 + 1]))
  if (base.slot) rects.push(base.slot)
  return { compact: base.compact, nodes: base.nodes, beams: base.beams, orbits: base.orbits, slot: base.slot, viewport: base.viewport,
    moons: placeMoons(base.nodes, mission.moons ?? []),
    crowding: base.crowding, tags, satellites, signature, bounds: extent(rects) }
}

export interface Camera { x: number; y: number; scale: number }

/** Centre the whole constellation. A team too big for readable zoom keeps the lead in view and pans. */
export function constellationFit(layout: Pick<ConstellationLayout, 'bounds' | 'nodes'>, viewport: Viewport): Camera {
  const { bounds } = layout
  const lead: NodeBox | undefined = layout.nodes.values().next().value
  // Never so far out that the lead becomes a dot, never so close that a lone lead fills the window.
  const floor = lead ? MIN_LEAD_PIXELS / (lead.r * 2) : 1
  const ceiling = layout.nodes.size <= SMALL_TEAM ? MAX_FIT_SMALL : MAX_FIT
  const scale = Math.max(floor, Math.min(ceiling, fitScale(bounds, viewport)))
  const axis = (start: number, size: number, room: number, leadAt: number) => {
    if (size * scale <= room - MARGIN * 2 + 0.5) return (room - size * scale) / 2 - start * scale
    // Overflowing: put the lead in the middle, without opening a gap at either end.
    return Math.max(room - MARGIN - (start + size) * scale, Math.min(MARGIN - start * scale, room / 2 - leadAt * scale))
  }
  return { x: axis(bounds.x, bounds.w, viewport.width, lead?.x ?? 0), y: axis(bounds.y, bounds.h, viewport.height, lead?.y ?? 0), scale }
}

/** Camera that brings an agent's core and plate into view, moving only as far as it has to. */
export function revealCamera(camera: Camera, box: NodeBox, viewport: Viewport): Camera {
  const left = Math.min(box.x - box.reach, box.plate.x), right = Math.max(box.x + box.reach, box.plate.x + box.plate.w)
  const top = Math.min(box.y - box.reach, box.plate.y) - 4, bottom = Math.max(box.y + box.reach, box.plate.y + box.plate.h)
  const shift = (start: number, end: number, size: number) => {
    if (end - start > size - MARGIN * 2) return MARGIN - start
    if (start < MARGIN) return MARGIN - start
    return end > size - MARGIN ? size - MARGIN - end : 0
  }
  return {
    scale: camera.scale,
    x: camera.x + shift(left * camera.scale + camera.x, right * camera.scale + camera.x, viewport.width),
    y: camera.y + shift(top * camera.scale + camera.y, bottom * camera.scale + camera.y, viewport.height),
  }
}

const inside = (x: number, y: number, rect: Rect) => x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h

/** The agent whose core, plate, activity pill or satellite dot is at a world position. */
export function hitConstellation(layout: ConstellationLayout, x: number, y: number): string | null {
  for (const moon of layout.moons) if (Math.hypot(x - moon.x, y - moon.y) <= moon.r + 2.5) return moon.id
  for (const box of layout.nodes.values()) {
    if (Math.hypot(x - box.x, y - box.y) <= box.reach + 4 || inside(x, y, box.plate)) return box.id
  }
  for (const label of layout.satellites.values()) if (inside(x, y, label.rect)) return label.id
  return null
}

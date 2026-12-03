import type { TeamCrossLink, AgentRuntime, TeamDelivery, TeamSnapshot } from '@/lib/team-types'

export const TAU = Math.PI * 2
export const STILL_T = 4.3
export const MERGE_DURATION_SEC = 1.85
export const EMERGE_DURATION_SEC = 1.15
export const LEAD_IGNITE_DURATION_SEC = 1.45
export const LEAD_COMPLETE_DURATION_SEC = 1.75
export const LEAD_FAIL_DURATION_SEC = 1.25
export const SANS = '"Segoe UI Variable Text", "Segoe UI", "Leelawadee UI", system-ui, -apple-system, "Noto Sans Thai", sans-serif'
export const MONO = '"Cascadia Mono", Consolas, "SFMono-Regular", monospace'

export type NeuralStatus =
  | 'running'
  | 'thinking'
  | 'background'
  | 'waiting_approval'
  | 'waiting_input'
  | 'sent'
  | 'received'
  | 'failed'
  | 'cancelled'
  | 'idle'

export type NeuralActivity = 'command' | 'edit' | 'search' | 'compacting' | 'tool' | null
export type NeuralMotion = 'full' | 'low' | 'still'
export type NeuralBrand = 'claude' | 'codex' | 'gemini' | 'grok' | 'copilot' | 'cursor' | 'generic'

export interface NeuralBrandMeta {
  primary: string
  secondary: string
  label: string
  shortLabel: string
}

export const BRAND_META: Record<NeuralBrand, NeuralBrandMeta> = {
  claude: { primary: '#f0b356', secondary: '#ffd896', label: 'Claude', shortLabel: 'CLAUDE' },
  codex: { primary: '#5ea4ff', secondary: '#a8d4ff', label: 'GPT / Codex', shortLabel: 'GPT' },
  gemini: { primary: '#4de0d2', secondary: '#a992ff', label: 'Gemini', shortLabel: 'GEMINI' },
  grok: { primary: '#e8ecf4', secondary: '#ff7a45', label: 'Grok', shortLabel: 'GROK' },
  copilot: { primary: '#7ed48c', secondary: '#b8f0c2', label: 'Copilot', shortLabel: 'COPILOT' },
  cursor: { primary: '#c978ff', secondary: '#e4b8ff', label: 'Cursor', shortLabel: 'CURSOR' },
  generic: { primary: '#f4be62', secondary: '#fff2cc', label: 'Agent', shortLabel: 'AGENT' },
}

/** Resolve recognizable AI brand from T3 runtime or reported model ID (never guessed from display name). */
export function resolveBrand(runtime: AgentRuntime | null, model: string | null): NeuralBrand {
  if (runtime === 'claude' || runtime === 'codex' || runtime === 'gemini' || runtime === 'copilot' || runtime === 'cursor') {
    return runtime
  }
  const m = (model ?? '').toLowerCase()
  if (/claude|opus|sonnet|haiku/.test(m)) return 'claude'
  if (/gpt|codex|\bo[134]\b/.test(m)) return 'codex'
  if (/gemini|antigravity/.test(m)) return 'gemini'
  if (/grok/.test(m)) return 'grok'
  if (/copilot/.test(m)) return 'copilot'
  if (/cursor/.test(m)) return 'cursor'
  return 'generic'
}

export const NEURAL_PALETTE = {
  bgTop: '#121411',
  bgMid: '#0e100e',
  bgBot: '#0b0c0b',
  ivory: '#f2ead9',
  muted: '#9b9380',
  lead: '#f4be62',
  call: '#f7dca0',
  run: '#4de0d2',
  think: '#b89cf5',
  sent: '#7cc0ff',
  ask: '#ffb338',
  fail: '#f06f77',
  settle: '#cfc5ae',
  bgTask: '#8d9cf5',
  cancel: '#857f72',
  idle: '#b8b09c',
} as const

export const RUNTIME_COLORS: Record<AgentRuntime, string> = {
  claude: '#f0b356',
  codex: '#5ea4ff',
  cursor: '#c978ff',
  gemini: '#4de0d2',
  copilot: '#7ed48c',
}

export const RUNTIME_ORDER: readonly AgentRuntime[] = ['claude', 'codex', 'cursor', 'gemini', 'copilot']

export function statusColor(status: NeuralStatus): string {
  switch (status) {
    case 'running': return NEURAL_PALETTE.run
    case 'thinking': return NEURAL_PALETTE.think
    case 'background': return NEURAL_PALETTE.bgTask
    case 'waiting_approval':
    case 'waiting_input': return NEURAL_PALETTE.ask
    case 'sent': return NEURAL_PALETTE.sent
    case 'received': return NEURAL_PALETTE.settle
    case 'failed': return NEURAL_PALETTE.fail
    case 'cancelled': return NEURAL_PALETTE.cancel
    default: return NEURAL_PALETTE.idle
  }
}

export const isAskStatus = (status: NeuralStatus): boolean => status === 'waiting_approval' || status === 'waiting_input'
export const isMovingStatus = (status: NeuralStatus): boolean =>
  status === 'running' || status === 'thinking' || status === 'background' || status === 'sent' || isAskStatus(status)

export interface NeuralNode {
  id: string
  parentId: string | null
  role: 'lead' | 'worker'
  kind: 'lead' | 'sub' | 'worker' | 'dust'
  name: string
  runtime: AgentRuntime | null
  brand: NeuralBrand
  model: string | null
  status: NeuralStatus
  act: NeuralActivity
  actLabel: string | null
  requestKind: string | null
  tools: number
  task: string | null
  delivery: TeamDelivery | null
  order: number
  decorative?: boolean
  kids: NeuralNode[]
  // 3D tilted multi-axis orbit parameters (live outer nodes)
  baseAng: number
  orbitF: number
  orbitIncX: number
  orbitIncY: number
  orbitDir: -1 | 1
  orbitSpd: number
  orbitZ: number
  orbitScale: number
  wobbleAmp: number
  wobbleSpd: number
  wobblePh: number
  curAng: number
  // Screen-space projected / live position
  x: number
  y: number
  r: number
  // 3D Fibonacci sphere coordinates (settled shell vertices)
  ux: number
  uy: number
  uz: number
  vx: number
  vy: number
  vz: number
  z: number
  color: string
  tw: number
  ph: number
  merging?: boolean
  mergeRef?: MergeTransition | null
}

export interface NeuralLink {
  id: string
  p: NeuralNode
  n: NeuralNode
  x0: number
  y0: number
  x1: number
  y1: number
  len: number
  nx: number
  ny: number
  side: -1 | 1
  bend: number
  kind: 'converse' | 'think' | 'return' | 'wait' | 'fray' | 'quiet'
  color: string
  period: number
  phase: number
  seed: number
}

export interface NeuralShellEdge {
  a: NeuralNode
  b: NeuralNode
  mergeRef?: MergeTransition | null
}

export interface NeuralShellChord {
  a: NeuralNode
  b: NeuralNode
  spd: number
  ph: number
  col: string
}

export interface NeuralShellMote {
  tiltX: number
  tiltY: number
  tiltZ: number
  spd: number
  ph: number
  rF: number
  col: string
}

export interface NeuralShellGeometry {
  r: number
  brand: NeuralBrand
  verts: NeuralNode[]
  edges: NeuralShellEdge[]
  spokes: NeuralNode[]
  chords: NeuralShellChord[]
  motes: NeuralShellMote[]
}

export interface NeuralCounts {
  working: number
  needsYou: number
  returning: number
  failed: number
  settled: number
  total: number
}

export interface NeuralModel {
  sessionId: string
  title: string
  project: string | null
  lead: NeuralNode
  leadActive: boolean
  leadBrand: NeuralBrand
  nodes: NeuralNode[]
  byId: Map<string, NeuralNode>
  live: NeuralNode[]
  dust: NeuralNode[]
  links: NeuralLink[]
  crossLinks: TeamCrossLink[]
  shell: NeuralShellGeometry
  needsYouNodes: NeuralNode[]
  counts: NeuralCounts
  solo: boolean
  hasMotion: boolean
  hasSubLeads: boolean
}

export interface MergeTransition {
  id: string
  vert: NeuralNode
  startX: number
  startY: number
  startR: number
  startCol: string
  rtCol: string
  p: number
  newEdges: NeuralShellEdge[]
}

export interface EmergeTransition {
  id: string
  node: NeuralNode
  startX: number
  startY: number
  color: string
  p: number
}

export interface LeadTransition {
  kind: 'ignite' | 'complete' | 'fail'
  p: number
  color: string
  accent: string
  seed: number
}

export interface NeuralViewport {
  width: number
  height: number
}

export interface NeuralCamera {
  x: number
  y: number
  scale: number
}

export interface NeuralRenderState {
  model: NeuralModel
  viewport: NeuralViewport
  narrow: boolean
  k: number
  cx: number
  cy: number
  rx: number
  ry: number
  viewTiltX: number
  viewTiltY: number
  orbitPhase: number
  orbitVel: number
  corePulse: number
  merges: MergeTransition[]
  emerges: EmergeTransition[]
  leadEffects: LeadTransition[]
  tidalPull?: { ux: number; uy: number; strength: number; accent?: string } | null
  siphonIn?: { strength: number; accent: string; ux?: number; uy?: number } | null
}

export interface OverviewSessionEntry {
  sessionId: string
  title: string
  project: string | null
  active: boolean
  updatedAt: number
  model: NeuralModel
  cx: number
  cy: number
  cellW: number
  cellH: number
  cellX: number
  cellY: number
  shellR: number
  rx: number
  ry: number
}

export interface PlacedPill {
  node: NeuralNode
  sprite: Sprite
  x: number
  y: number
  w: number
  h: number
}

export interface Sprite {
  c: HTMLCanvasElement
  w: number
  h: number
}

export interface LiveCosmosSystem {
  sessionId: string
  title: string
  project: string | null
  state: NeuralRenderState
  targetCx: number
  targetCy: number
  budget: number
  labelY: number
  isFallbackIdle: boolean
}

export interface LiveDepartingSystem {
  sessionId: string
  state: NeuralRenderState
  elapsed: number
  duration: number
}

export interface LiveCosmosState {
  systems: LiveCosmosSystem[]
  departing: LiveDepartingSystem[]
  slotOrder: string[]
  viewport: NeuralViewport
  hasMotion: boolean
  isFallbackIdle: boolean
  totalWorking: number
  totalNeedsYou: number
}

export interface LiveTarget {
  sessionId: string
  nodeId: string | null
}

export interface LiveCrossTether {
  fromSessionId: string
  toSessionId: string
  fromNode: NeuralNode
  toNode: NeuralNode
  kind: TeamCrossLink['kind']
  updatedAt: number
  fromSysCx?: number
  fromSysCy?: number
  toSysCx?: number
  toSysCy?: number
  originX?: number
  originY?: number
  originColor?: string
  pinX?: number
  pinY?: number
  pinned?: boolean
}

/* ------------------------------------------------------------ color & math helpers */

const hexCache = new Map<string, [number, number, number]>()
export function parseHex(hex: string): [number, number, number] {
  const cached = hexCache.get(hex)
  if (cached) return cached
  const clean = hex.startsWith('#') ? hex.slice(1) : hex
  const n = parseInt(clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean, 16)
  const out: [number, number, number] = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  hexCache.set(hex, out)
  return out
}

export function rgba(hex: string, alpha: number): string {
  const [r, g, b] = parseHex(hex)
  return `rgba(${r},${g},${b},${alpha})`
}

export function mixHex(h1: string, h2: string, t: number): string {
  const a = parseHex(h1), b = parseHex(h2)
  const r = Math.round(a[0] + (b[0] - a[0]) * t).toString(16).padStart(2, '0')
  const g = Math.round(a[1] + (b[1] - a[1]) * t).toString(16).padStart(2, '0')
  const bl = Math.round(a[2] + (b[2] - a[2]) * t).toString(16).padStart(2, '0')
  return `#${r}${g}${bl}`
}

export function hash01(str: string): number {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) / 4294967295
}

export function prng(seed: number): () => number {
  let s = (seed >>> 0) || 1
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 4294967296
  }
}

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)
export const easeIO = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * x)

export function neuralStatusText(node: Pick<NeuralNode, 'status' | 'act' | 'actLabel' | 'requestKind'>): string {
  switch (node.status) {
    case 'running':
      if (node.act === 'edit') return 'Editing files'
      if (node.act === 'search') return 'Searching code'
      if (node.act === 'command') return 'Running command'
      if (node.act === 'compacting') return 'Compacting context'
      return node.actLabel || 'Using a tool'
    case 'thinking': return 'Thinking'
    case 'background': return 'Background task'
    case 'waiting_approval': {
      const clean = node.requestKind?.replace(/[_-]+/g, ' ').replace(/\s*(approval|request)$/i, '').trim()
      return clean ? `Needs approval · ${clean}` : 'Needs approval'
    }
    case 'waiting_input': return 'Needs your answer'
    case 'sent': return 'Result returning'
    case 'received': return 'Settled'
    case 'failed': return 'Failed'
    case 'cancelled': return 'Cancelled'
    default: return 'Idle'
  }
}

/** 2D orbital helper preserved for Overview grid cards and backdrop tracks. */
export function orbitPoint(cx: number, cy: number, rx: number, ry: number, narrow: boolean, f: number, ang: number): [number, number] {
  const w = narrow ? ang + 0.06 * Math.sin(2 * ang) : ang
  return [cx + rx * f * Math.cos(w), cy + ry * f * Math.sin(w)]
}

/** Project an orbital angle onto a tilted 3D orbital plane around (cx, cy), returning [screenX, screenY, normZ ∈ [-1, 1], perspScale]. */
export function orbitPoint3D(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  narrow: boolean,
  f: number,
  incX: number,
  incY: number,
  ang: number,
  viewTiltX = 0,
  viewTiltY = 0,
): [number, number, number, number] {
  const w = narrow ? ang + 0.05 * Math.sin(2 * ang) : ang
  const ca = Math.cos(w), sa = Math.sin(w)
  const ci = Math.cos(incX), si = Math.sin(incX)
  const cr = Math.cos(incY), sr = Math.sin(incY)
  const lx = ca
  const ly = sa * ci
  const lz = sa * si
  let px = lx * cr - ly * sr
  let py = lx * sr + ly * cr
  let pz = lz
  if (viewTiltY !== 0) {
    const cyV = Math.cos(viewTiltY), syV = Math.sin(viewTiltY)
    const nx = px * cyV + pz * syV
    pz = -px * syV + pz * cyV
    px = nx
  }
  if (viewTiltX !== 0) {
    const cxV = Math.cos(viewTiltX), sxV = Math.sin(viewTiltX)
    const ny = py * cxV - pz * sxV
    pz = py * sxV + pz * cxV
    py = ny
  }
  const zClamped = clamp(pz, -1, 1)
  const perspPos = 1 / (1 - zClamped * 0.24)
  const scale = 0.64 + ((zClamped + 1) * 0.5) * 0.62
  return [cx + rx * f * px * perspPos, cy + ry * f * py * perspPos, zClamped, scale]
}

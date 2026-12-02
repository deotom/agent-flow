/**
 * Pure Canvas 2D engine for the Graph tab's "Neural Shell" visualization:
 * - Radiant weightless golden Lead core (no opaque 3D spheres anywhere)
 * - 3D Fibonacci geodesic shell of settled T3 agents colored by real runtime
 * - Gently orbiting outer active/returning/failed/waiting agents with magnetic hover braking
 * - 3-beat merge-into-shell choreography when active agents transition to settled
 * - Hover-only canvas labels (permanent pill only for Needs-You agents)
 * - Multi-session Focus (single shell) + Overview (mini shells grid) renderers
 *
 * Strictly zero `shadowBlur` and zero gradient allocations on the live canvas context.
 */
import type { SessionInfo } from '@/lib/bridge-types'
import { plainToolLabel, teamTitle } from '@/lib/team-model'
import type { AgentRuntime, TeamActivity, TeamAgentRow, TeamAgentStatus, TeamDelivery, TeamSnapshot, TeamTaskRow } from '@/lib/team-types'
import type { AnimationMode } from '@/lib/viewer-preferences'

const TAU = Math.PI * 2
const STILL_T = 4.3
const MERGE_DURATION_SEC = 1.85
const EMERGE_DURATION_SEC = 1.15
const SANS = '"Segoe UI Variable Text", "Segoe UI", "Leelawadee UI", system-ui, -apple-system, "Noto Sans Thai", sans-serif'
const MONO = '"Cascadia Mono", Consolas, "SFMono-Regular", monospace'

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

const RUNTIME_ORDER: readonly AgentRuntime[] = ['claude', 'codex', 'cursor', 'gemini', 'copilot']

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
  // Polar orbit parameters (live outer nodes)
  baseAng: number
  orbitF: number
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
  orbitPhase: number
  orbitVel: number
  corePulse: number
  merges: MergeTransition[]
  emerges: EmergeTransition[]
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

/* ------------------------------------------------------------ color & math helpers */

const hexCache = new Map<string, [number, number, number]>()
function parseHex(hex: string): [number, number, number] {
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

function mixHex(h1: string, h2: string, t: number): string {
  const a = parseHex(h1), b = parseHex(h2)
  const r = Math.round(a[0] + (b[0] - a[0]) * t).toString(16).padStart(2, '0')
  const g = Math.round(a[1] + (b[1] - a[1]) * t).toString(16).padStart(2, '0')
  const bl = Math.round(a[2] + (b[2] - a[2]) * t).toString(16).padStart(2, '0')
  return `#${r}${g}${bl}`
}

function hash01(str: string): number {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) / 4294967295
}

function prng(seed: number): () => number {
  let s = (seed >>> 0) || 1
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 4294967296
  }
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)
const easeIO = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * x)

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

function mapActivity(activities: TeamActivity[] | undefined): { act: NeuralActivity; label: string | null } {
  const first = activities?.[0]
  if (!first) return { act: null, label: null }
  const raw = `${first.toolName ?? ''} ${first.type ?? ''}`.toLowerCase()
  const label = plainToolLabel(first.toolName, first.type)
  if (raw.includes('compact')) return { act: 'compacting', label }
  if (/\b(command_execution|bash|shell|powershell|exec|exec_command|background_command)\b/.test(raw) || raw.includes('command')) {
    return { act: 'command', label }
  }
  if (/\b(file_change|edit|multiedit|write|notebookedit|apply_patch)\b/.test(raw)) {
    return { act: 'edit', label }
  }
  if (/\b(web_search|websearch|webfetch|search|grep|glob|ls)\b/.test(raw)) {
    return { act: 'search', label }
  }
  return { act: 'tool', label }
}

function mapAgentStatus(agent: TeamAgentRow, task: TeamTaskRow | undefined, isLead: boolean): NeuralStatus {
  const st: TeamAgentStatus = agent.status
  if (st === 'waiting_approval' || st === 'waiting_input') return st
  if (st === 'running' || st === 'thinking' || st === 'background') return st
  if (st === 'failed') return 'failed'
  if (isLead) return st === 'idle' || st === 'done' || st === 'cancelled' ? 'idle' : 'running'
  if (st === 'cancelled') return 'cancelled'
  if (st === 'done') return task?.delivery === 'delivered' ? 'sent' : 'received'
  return 'idle'
}

/* ------------------------------------------------------------ 3D Fibonacci geometry & snapshot mapper */

function fibUnit(index: number, count: number, seed: string): [number, number, number] {
  const golden = Math.PI * (3 - Math.sqrt(5))
  const y = count <= 1 ? 0.18 : 1 - (index / (count - 1)) * 2
  const r = Math.sqrt(Math.max(0, 1 - y * y))
  const theta = golden * index
  const amp = 0.88 + hash01(seed) * 0.18
  return [Math.cos(theta) * r * amp, y * amp, Math.sin(theta) * r * amp]
}

/** Deform Fibonacci unit coordinates cleanly per Lead brand so 3D shells carry distinct silhouettes. */
function shapeUnitByBrand(ux: number, uy: number, uz: number, brand: NeuralBrand): [number, number, number] {
  if (brand === 'codex') {
    const sect = Math.PI / 3
    const ang = Math.atan2(uz, ux)
    const aMod = ((ang % sect) + sect) % sect - sect * 0.5
    const hex = clamp(0.9 / Math.cos(aMod), 0.86, 1.04)
    const yFacet = Math.sign(uy) * Math.pow(Math.abs(uy), 0.8) * 0.96
    return [ux * hex, yFacet, uz * hex]
  }
  if (brand === 'gemini') {
    const peak = Math.max(Math.abs(ux), Math.abs(uy), Math.abs(uz))
    const starScale = 0.8 + 0.3 * peak * peak
    return [ux * starScale, uy * starScale, uz * starScale]
  }
  if (brand === 'grok') {
    return [ux * 0.92, uy * 0.92, uz * 0.92]
  }
  if (brand === 'copilot') {
    return [ux * 1.1, uy * 0.86, uz * 0.96]
  }
  if (brand === 'cursor') {
    const p4 = Math.pow(ux, 4) + Math.pow(uy, 4) + Math.pow(uz, 4)
    const boxScale = 0.96 / Math.pow(Math.max(1e-4, p4), 0.14)
    return [ux * boxScale, uy * boxScale, uz * boxScale]
  }
  return [ux, uy, uz]
}

export function buildShellGeometry(
  dust: NeuralNode[],
  solo: boolean,
  radius = 90,
  brand: NeuralBrand = 'generic',
): NeuralShellGeometry {
  const verts: NeuralNode[] = []
  const bMeta = BRAND_META[brand]
  if (solo) {
    const decorCount = 22
    for (let i = 0; i < decorCount; i++) {
      const [rawX, rawY, rawZ] = fibUnit(i, decorCount, `solo${i}`)
      const [ux, uy, uz] = shapeUnitByBrand(rawX, rawY, rawZ, brand)
      const rt = RUNTIME_ORDER[i % 2 ? 1 : 3]
      verts.push({
        id: `_decor${i}`,
        parentId: null,
        role: 'worker',
        kind: 'dust',
        name: '',
        runtime: rt,
        brand,
        model: null,
        status: 'received',
        act: null,
        actLabel: null,
        requestKind: null,
        tools: 0,
        task: null,
        delivery: null,
        order: i,
        decorative: true,
        kids: [],
        baseAng: 0,
        orbitF: 0,
        wobbleAmp: 0,
        wobbleSpd: 0,
        wobblePh: 0,
        curAng: 0,
        x: 0,
        y: 0,
        r: 4,
        ux,
        uy,
        uz,
        vx: ux * radius,
        vy: uy * radius,
        vz: uz * radius,
        z: 0,
        color: i % 3 === 0 ? bMeta.primary : i % 3 === 1 ? bMeta.secondary : NEURAL_PALETTE.run,
        tw: 1.0 + (i % 4) * 0.4,
        ph: i * 1.1,
      })
    }
  } else {
    const ordered = [...dust].sort((a, b) => {
      const ra = RUNTIME_ORDER.indexOf(a.runtime ?? 'claude')
      const rb = RUNTIME_ORDER.indexOf(b.runtime ?? 'claude')
      return ra !== rb ? ra - rb : a.order - b.order
    })
    ordered.forEach((d, idx) => {
      const [rawX, rawY, rawZ] = fibUnit(idx, ordered.length, `${d.id}sh`)
      const [ux, uy, uz] = shapeUnitByBrand(rawX, rawY, rawZ, brand)
      d.kind = 'dust'
      d.ux = ux
      d.uy = uy
      d.uz = uz
      d.vx = ux * radius
      d.vy = uy * radius
      d.vz = uz * radius
      d.color = d.status === 'failed'
        ? NEURAL_PALETTE.fail
        : d.brand !== 'generic'
        ? BRAND_META[d.brand].primary
        : NEURAL_PALETTE.settle
      d.tw = d.status === 'failed' ? 1.8 : hash01(`${d.id}tw`) < 0.36 ? 1.2 + hash01(`${d.id}tv`) * 1.4 : 0
      d.ph = hash01(`${d.id}ph`) * TAU
      d.r = 5
      verts.push(d)
    })
  }

  const kNeighbors = verts.length > 26 ? 3 : 2
  const maxDist2 = Math.pow(radius * (verts.length > 26 ? 0.92 : 1.18), 2)
  const edgeSet = new Set<string>()
  const edges: NeuralShellEdge[] = []
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i]
    const cand: { j: number; d2: number }[] = []
    for (let j = 0; j < verts.length; j++) {
      if (i === j) continue
      const b = verts[j]
      const dx = a.vx - b.vx, dy = a.vy - b.vy, dz = a.vz - b.vz
      const d2 = dx * dx + dy * dy + dz * dz
      if (d2 <= maxDist2) cand.push({ j, d2 })
    }
    cand.sort((u, v) => u.d2 - v.d2)
    for (let m = 0; m < Math.min(kNeighbors, cand.length); m++) {
      const j = cand[m].j
      const key = i < j ? `${i}-${j}` : `${j}-${i}`
      if (edgeSet.has(key)) continue
      edgeSet.add(key)
      edges.push({ a: verts[i], b: verts[j] })
    }
  }

  const step = Math.max(1, Math.floor(verts.length / (solo ? 10 : 16)))
  const spokes: NeuralNode[] = []
  for (let i = 0; i < verts.length; i += step) spokes.push(verts[i])

  // Deterministic cross-hemisphere neural chords & skimming 3D micro-motes
  const chords: NeuralShellChord[] = []
  if (verts.length >= 4) {
    const chordCount = Math.min(20, Math.max(8, Math.floor(verts.length * 0.6)))
    const chordPairs: { i: number; j: number; d2: number }[] = []
    for (let i = 0; i < verts.length; i++) {
      const j = (i + Math.max(2, Math.floor(verts.length * 0.42))) % verts.length
      if (i === j) continue
      const a = verts[i], b = verts[j]
      const dx = a.ux - b.ux, dy = a.uy - b.uy, dz = a.uz - b.uz
      chordPairs.push({ i, j, d2: dx * dx + dy * dy + dz * dz })
    }
    chordPairs.sort((u, v) => v.d2 - u.d2)
    for (let k = 0; k < Math.min(chordCount, chordPairs.length); k++) {
      const { i, j } = chordPairs[k]
      const a = verts[i], b = verts[j]
      const seed = `${a.id}-${b.id}`
      chords.push({
        a,
        b,
        spd: 2.2 + hash01(`${seed}cs`) * 3.0,
        ph: hash01(`${seed}cp`) * TAU,
        col: a.color === NEURAL_PALETTE.fail || b.color === NEURAL_PALETTE.fail ? NEURAL_PALETTE.fail : b.color,
      })
    }
  }

  const moteSeed = Math.max(1, Math.floor(hash01(verts[0]?.id ?? 'mote') * 999983))
  const moteRand = prng(moteSeed)
  const motes: NeuralShellMote[] = Array.from({ length: 18 }, (_, idx) => ({
    tiltX: (moteRand() - 0.5) * 2.4,
    tiltY: (moteRand() - 0.5) * 2.4,
    tiltZ: (moteRand() - 0.5) * 2.4,
    spd: (idx % 2 === 0 ? 1 : -1) * (1.25 + moteRand() * 1.65),
    ph: moteRand() * TAU,
    rF: 0.86 + moteRand() * 0.3,
    col: idx % 5 === 0 ? bMeta.primary : idx % 3 === 0 ? NEURAL_PALETTE.think : NEURAL_PALETTE.run,
  }))

  return { r: radius, brand, verts, edges, spokes, chords, motes }
}

export function scaleShellGeometry(shell: NeuralShellGeometry, radius: number): void {
  shell.r = radius
  for (const v of shell.verts) {
    v.vx = v.ux * radius
    v.vy = v.uy * radius
    v.vz = v.uz * radius
  }
}

export function buildNeuralModel(snapshot: TeamSnapshot): NeuralModel {
  const latestTaskByChild = new Map<string, TeamTaskRow>()
  for (const task of snapshot.tasks) {
    const prev = latestTaskByChild.get(task.childId)
    const tNew = task.updatedAt ?? task.completedAt ?? task.startedAt ?? 0
    const tOld = prev ? (prev.updatedAt ?? prev.completedAt ?? prev.startedAt ?? 0) : -1
    if (!prev || tNew >= tOld) latestTaskByChild.set(task.childId, task)
  }

  const leadAgent = snapshot.agents.find(a => a.role === 'lead' || !a.parentId) ?? snapshot.agents[0]
  const rawNodes: NeuralNode[] = []
  const byId = new Map<string, NeuralNode>()

  snapshot.agents.forEach((agent, idx) => {
    const isLead = leadAgent ? agent.id === leadAgent.id : idx === 0
    const task = latestTaskByChild.get(agent.id)
    const status = mapAgentStatus(agent, task, isLead)
    const { act, label } = mapActivity(agent.activities)
    const orderVal = agent.completedAt ?? agent.updatedAt ?? agent.startedAt ?? idx
    const brand = resolveBrand(agent.runtime, agent.model)
    const node: NeuralNode = {
      id: agent.id,
      parentId: isLead ? null : (agent.parentId ?? leadAgent?.id ?? null),
      role: isLead ? 'lead' : 'worker',
      kind: isLead ? 'lead' : 'worker',
      name: agent.name,
      runtime: agent.runtime,
      brand,
      model: agent.model,
      status,
      act,
      actLabel: label,
      requestKind: agent.requestKind,
      tools: agent.toolCallCount,
      task: agent.task ?? task?.task ?? null,
      delivery: task?.delivery ?? null,
      order: orderVal,
      kids: [],
      baseAng: 0,
      orbitF: 1,
      wobbleAmp: 0,
      wobbleSpd: 0.5,
      wobblePh: 0,
      curAng: 0,
      x: 0,
      y: 0,
      r: isLead ? 14 : 8.5,
      ux: 0,
      uy: 0,
      uz: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      z: 0,
      color: isLead ? BRAND_META[brand].primary : statusColor(status),
      tw: 0,
      ph: hash01(`${agent.id}ph`) * TAU,
    }
    rawNodes.push(node)
    byId.set(node.id, node)
  })

  if (rawNodes.length === 0) {
    const fallbackLead: NeuralNode = {
      id: `${snapshot.sessionId || 'session'}:lead`,
      parentId: null,
      role: 'lead',
      kind: 'lead',
      name: snapshot.title || teamTitle(snapshot.sessionId),
      runtime: 'claude',
      brand: 'generic',
      model: null,
      status: 'idle',
      act: null,
      actLabel: null,
      requestKind: null,
      tools: 0,
      task: null,
      delivery: null,
      order: 0,
      kids: [],
      baseAng: 0,
      orbitF: 1,
      wobbleAmp: 0,
      wobbleSpd: 0.5,
      wobblePh: 0,
      curAng: 0,
      x: 0,
      y: 0,
      r: 14,
      ux: 0,
      uy: 0,
      uz: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      z: 0,
      color: NEURAL_PALETTE.lead,
      tw: 0,
      ph: 0,
    }
    rawNodes.push(fallbackLead)
    byId.set(fallbackLead.id, fallbackLead)
  }

  // Break any accidental self/cycle parent pointers cleanly to lead
  const lead = (leadAgent ? byId.get(leadAgent.id) : rawNodes[0])!
  for (const n of rawNodes) {
    if (n.id === lead.id) { n.parentId = null; continue }
    let cur = n.parentId ? byId.get(n.parentId) : lead
    const seen = new Set<string>([n.id])
    while (cur && cur.id !== lead.id) {
      if (seen.has(cur.id)) { cur = lead; break }
      seen.add(cur.id)
      cur = cur.parentId ? byId.get(cur.parentId) : lead
    }
    if (!cur || !n.parentId || !byId.has(n.parentId)) n.parentId = lead.id
    byId.get(n.parentId)!.kids.push(n)
  }

  // Workers that are settled, idle, cancelled, or failed fold onto the 3D shell unless holding active descendants
  const isShellLeaf = (st: NeuralStatus) => st === 'received' || st === 'cancelled' || st === 'failed' || st === 'idle'
  const staysOuter = new Set<string>([lead.id])
  const markAncestors = (n: NeuralNode) => {
    let cur: NeuralNode | undefined = n
    while (cur) {
      staysOuter.add(cur.id)
      cur = cur.parentId ? byId.get(cur.parentId) : undefined
    }
  }
  for (const n of rawNodes) {
    if (n.id !== lead.id && !isShellLeaf(n.status)) markAncestors(n)
  }

  const live: NeuralNode[] = []
  const dust: NeuralNode[] = []
  for (const n of rawNodes) {
    if (staysOuter.has(n.id)) {
      if (n.id === lead.id) n.kind = 'lead'
      else if (n.kids.some(c => staysOuter.has(c.id))) n.kind = 'sub'
      else n.kind = 'worker'
      live.push(n)
    } else {
      n.kind = 'dust'
      dust.push(n)
    }
  }

  const counts: NeuralCounts = { working: 0, needsYou: 0, returning: 0, failed: 0, settled: 0, total: Math.max(0, rawNodes.length - 1) }
  for (const n of rawNodes) {
    if (n.id === lead.id) continue
    if (n.status === 'running' || n.status === 'thinking' || n.status === 'background') counts.working++
    else if (isAskStatus(n.status)) counts.needsYou++
    else if (n.status === 'sent') counts.returning++
    else if (n.status === 'failed') counts.failed++
    else counts.settled++
  }

  const solo = rawNodes.length <= 1
  const leadBrand = lead.brand
  const shell = buildShellGeometry(dust, solo, solo || dust.length >= 24 ? 96 : 64, leadBrand)

  const links: NeuralLink[] = []
  for (const n of live) {
    if (!n.parentId) continue
    const p = byId.get(n.parentId)
    if (!p) continue
    const st = n.status
    const kind: NeuralLink['kind'] =
      st === 'running' || st === 'background' ? 'converse'
      : st === 'thinking' ? 'think'
      : st === 'sent' ? 'return'
      : isAskStatus(st) ? 'wait'
      : st === 'failed' ? 'fray'
      : 'quiet'
    links.push({
      id: n.id,
      p,
      n,
      x0: 0,
      y0: 0,
      x1: 0,
      y1: 0,
      len: 1,
      nx: 0,
      ny: 0,
      side: hash01(`${n.id}b`) < 0.5 ? -1 : 1,
      bend: 0.1 + hash01(`${n.id}c`) * 0.09,
      kind,
      color: statusColor(st),
      period: kind === 'return' ? 1.65 : kind === 'think' ? 3.2 + hash01(n.id) * 0.9 : 2.2 + hash01(n.id) * 0.85,
      phase: hash01(`${n.id}ph`) * 8,
      seed: hash01(`${n.id}sd`),
    })
  }

  const needsYouNodes = live.filter(n => n.id !== lead.id && isAskStatus(n.status))
  const hasSubLeads = live.some(n => n.kind === 'sub')
  const leadActive = isMovingStatus(lead.status)
  const hasMotion = leadActive || live.some(n => n.id !== lead.id && isMovingStatus(n.status))

  return {
    sessionId: snapshot.sessionId,
    title: snapshot.title || teamTitle(snapshot.sessionId),
    project: snapshot.project ?? null,
    lead,
    leadActive,
    leadBrand,
    nodes: rawNodes,
    byId,
    live,
    dust,
    links,
    shell,
    needsYouNodes,
    counts,
    solo,
    hasMotion,
    hasSubLeads,
  }
}

export function neuralMotionInterval(
  hasMotion: boolean,
  opts: { visible: boolean; live: boolean; mode: AnimationMode; hasMerges?: boolean; animatingCamera?: boolean; pulsingCore?: boolean },
): number | null {
  if (!opts.visible || !opts.live || opts.mode === 'off') return null
  if (!hasMotion && !opts.hasMerges && !opts.animatingCamera && !opts.pulsingCore) return null
  return opts.mode === 'low' ? 33 : 16
}

/* ------------------------------------------------------------ layout & live polar orbits */

function orbitPoint(cx: number, cy: number, rx: number, ry: number, narrow: boolean, f: number, ang: number): [number, number] {
  const w = narrow ? ang + 0.06 * Math.sin(2 * ang) : ang
  return [cx + rx * f * Math.cos(w), cy + ry * f * Math.sin(w)]
}

export function layoutNeuralScene(
  model: NeuralModel,
  viewport: NeuralViewport,
  prev?: NeuralRenderState | null,
  custom?: { cx: number; cy: number; rx: number; ry: number; shellR: number; k?: number },
): NeuralRenderState {
  const { width, height } = viewport
  const narrow = width < 520
  const k = custom?.k ?? (narrow ? 0.86 : clamp(Math.min(width, height) / 580, 0.9, 1.15))
  const cx = custom?.cx ?? width / 2
  const cy = custom?.cy ?? height / 2
  const minDim = Math.min(width, height)

  const shellR = custom?.shellR ?? (
    model.solo
      ? clamp(minDim * (narrow ? 0.24 : 0.21), 54, 114)
      : model.dust.length >= 24
      ? clamp(minDim * (narrow ? 0.22 : 0.20), 54, 110)
      : model.dust.length > 0
      ? clamp(minDim * (narrow ? 0.175 : 0.16), 40, 82)
      : Math.round(42 * k)
  )

  scaleShellGeometry(model.shell, shellR)

  const targetR = model.hasSubLeads
    ? shellR + clamp(minDim * 0.19, 60, 102)
    : shellR + clamp(minDim * 0.135, 40, 72)
  const boundX = Math.max(shellR + 34, width * 0.43 - 10)
  const boundY = Math.max(shellR + 34, height * 0.41 - 10)
  const rx = custom?.rx ?? Math.min(boundX, targetR * (narrow ? 1.02 : 1.12))
  const ry = custom?.ry ?? Math.min(boundY, targetR * (narrow ? 1.08 : 0.98))

  model.lead.x = cx
  model.lead.y = cy
  model.lead.r = (model.solo ? 16 : 13) * k

  const staysLive = new Set(model.live.map(n => n.id))
  const top = model.lead.kids.filter(c => staysLive.has(c.id))
  const subtreeWeight = (n: NeuralNode): number => {
    const kids = n.kids.filter(c => staysLive.has(c.id))
    return kids.length ? kids.reduce((sum, c) => sum + subtreeWeight(c), 0) : 1
  }
  const totalWeight = top.reduce((sum, c) => sum + subtreeWeight(c), 0) || 1

  let ang = -Math.PI * 0.56
  for (const c of top) {
    const span = TAU * subtreeWeight(c) / totalWeight
    const mid = ang + span / 2
    const kids = c.kids.filter(w => staysLive.has(w.id))
    c.baseAng = mid + (hash01(`${c.id}a`) - 0.5) * 0.12
    if (kids.length) {
      c.kind = 'sub'
      c.r = 9.5 * k
      c.orbitF = (narrow ? 0.58 : 0.52) * (1 + (hash01(`${c.id}f`) - 0.5) * 0.08)
      c.wobbleAmp = 0
      kids.forEach((w, i) => {
        w.kind = 'worker'
        w.r = (isAskStatus(w.status) ? 9.5 : 8) * k
        w.baseAng = mid + (kids.length === 1 ? 0 : (i / (kids.length - 1) - 0.5) * span * 0.72) + (hash01(`${w.id}a`) - 0.5) * 0.08
        w.orbitF = (i % 2 ? 0.95 : 1.02) * (1 + (hash01(`${w.id}f`) - 0.5) * 0.05)
        w.wobbleAmp = 0.045
        w.wobbleSpd = 0.45 + hash01(`${w.id}wb`) * 0.25
        w.wobblePh = hash01(`${w.id}wp`) * TAU
      })
    } else {
      c.kind = 'worker'
      c.r = (isAskStatus(c.status) ? 9.5 : 8) * k
      c.orbitF = 0.97 * (1 + (hash01(`${c.id}f`) - 0.5) * 0.07)
      c.wobbleAmp = 0
    }
    ang += span
  }

  const sameSession = prev?.model.sessionId === model.sessionId
  const state: NeuralRenderState = {
    model,
    viewport,
    narrow,
    k,
    cx,
    cy,
    rx,
    ry,
    orbitPhase: sameSession ? prev!.orbitPhase : 0,
    orbitVel: sameSession ? prev!.orbitVel : 0,
    corePulse: sameSession ? prev!.corePulse : 0,
    merges: sameSession ? prev!.merges : [],
    emerges: sameSession ? prev!.emerges : [],
  }

  updateNeuralOrbits(state, STILL_T, false)
  return state
}

export function updateNeuralOrbits(state: NeuralRenderState, T: number, live: boolean): void {
  const { model, cx, cy, rx, ry, narrow, k, orbitPhase } = state
  for (const n of model.live) {
    if (n.kind === 'lead') {
      n.x = cx
      n.y = cy
      continue
    }
    const wobble = live && n.wobbleAmp ? Math.sin(T * n.wobbleSpd + n.wobblePh) * n.wobbleAmp : 0
    n.curAng = n.baseAng + orbitPhase + wobble
    ;[n.x, n.y] = orbitPoint(cx, cy, rx, ry, narrow, n.orbitF, n.curAng)
  }

  for (const l of model.links) {
    const p = l.p, n = l.n
    const dx = n.x - p.x, dy = n.y - p.y, len = Math.hypot(dx, dy) || 1
    const ux = dx / len, uy = dy / len
    const pad0 = p.kind === 'lead' ? 13 * k : p.r + 3
    const pad1 = n.r + 4
    l.x0 = p.x + ux * pad0
    l.y0 = p.y + uy * pad0
    l.x1 = n.x - ux * pad1
    l.y1 = n.y - uy * pad1
    l.len = Math.hypot(l.x1 - l.x0, l.y1 - l.y0)
    l.nx = -uy * l.side
    l.ny = ux * l.side
  }
}

export function detectSettledTransitions(
  prevState: NeuralRenderState | null,
  nextState: NeuralRenderState,
  T: number,
  live: boolean,
  animated: boolean,
): void {
  if (!prevState || prevState.model.sessionId !== nextState.model.sessionId || !animated) {
    nextState.merges = []
    nextState.emerges = []
    return
  }
  const nextShellVerts = nextState.model.shell.verts
  const attachToShell = (m: MergeTransition, node: NeuralNode, vx: number, vy: number, vz: number) => {
    node.vx = vx
    node.vy = vy
    node.vz = vz
    node.ux = vx / Math.max(1, nextState.model.shell.r)
    node.uy = vy / Math.max(1, nextState.model.shell.r)
    node.uz = vz / Math.max(1, nextState.model.shell.r)
    const cand: { v: NeuralNode; d2: number }[] = []
    for (const v of nextShellVerts) {
      if (v.id === node.id) continue
      const ex = node.vx - v.vx, ey = node.vy - v.vy, ez = node.vz - v.vz
      cand.push({ v, d2: ex * ex + ey * ey + ez * ez })
    }
    cand.sort((a, b) => a.d2 - b.d2)
    node.merging = true
    node.mergeRef = m
    m.vert = node
    m.newEdges = []
    for (let i = 0; i < Math.min(3, cand.length); i++) {
      const edge: NeuralShellEdge = { a: node, b: cand[i].v, mergeRef: m }
      nextState.model.shell.edges.push(edge)
      m.newEdges.push(edge)
    }
    if (!nextState.model.shell.spokes.includes(node)) nextState.model.shell.spokes.push(node)
  }

  // Re-bind already in-flight merges to freshly constructed shell vertices
  for (let i = nextState.merges.length - 1; i >= 0; i--) {
    const m = nextState.merges[i]
    const nextNode = nextState.model.byId.get(m.id)
    if (!nextNode || nextNode.kind !== 'dust') {
      nextState.merges.splice(i, 1)
      continue
    }
    attachToShell(m, nextNode, m.vert.vx, m.vert.vy, m.vert.vz)
  }

  // Re-bind already in-flight emerges to freshly constructed outer live nodes
  for (let i = nextState.emerges.length - 1; i >= 0; i--) {
    const em = nextState.emerges[i]
    const nextNode = nextState.model.byId.get(em.id)
    if (!nextNode || nextNode.kind === 'dust' || nextNode.kind === 'lead') {
      nextState.emerges.splice(i, 1)
      continue
    }
    em.node = nextNode
    em.color = statusColor(nextNode.status)
  }

  // Outer active/waiting/sent -> 3D shell fold (including settled AND failed workers)
  for (const prevNode of prevState.model.live) {
    if (prevNode.kind === 'lead') continue
    if (!isMovingStatus(prevNode.status) && prevNode.status !== 'sent') continue
    const nextNode = nextState.model.byId.get(prevNode.id)
    if (!nextNode || nextNode.kind !== 'dust' || nextNode.merging) continue
    if (nextState.merges.some(m => m.id === prevNode.id)) continue

    // Align new shell vertex near the incoming screen direction on the front hemisphere
    const sx = prevNode.x || nextState.cx, sy = prevNode.y || nextState.cy
    const ry = -(live ? T * 0.24 : STILL_T * 0.08)
    const dx = sx - nextState.cx, dy = sy - nextState.cy, d = Math.hypot(dx, dy) || 1
    const wx = (dx / d) * 0.86, wy = (dy / d) * 0.86, wz = 0.51
    const cyR = Math.cos(-ry), syR = Math.sin(-ry)
    const sr = nextState.model.shell.r * (0.94 + hash01(`${nextNode.id}sr`) * 0.08)

    const m: MergeTransition = {
      id: nextNode.id,
      vert: nextNode,
      startX: sx,
      startY: sy,
      startR: prevNode.r,
      startCol: statusColor(prevNode.status),
      rtCol: nextNode.status === 'failed'
        ? NEURAL_PALETTE.fail
        : nextNode.brand !== 'generic'
        ? BRAND_META[nextNode.brand].primary
        : NEURAL_PALETTE.settle,
      p: 0,
      newEdges: [],
    }
    attachToShell(m, nextNode, (wx * cyR + wz * syR) * sr, wy * sr, (-wx * syR + wz * cyR) * sr)
    nextState.merges.push(m)
  }

  // 3D shell (settled or failed) -> outer orbit re-emergence when resumed
  for (const prevVert of prevState.model.dust) {
    const nextNode = nextState.model.byId.get(prevVert.id)
    if (!nextNode || nextNode.kind === 'dust' || nextNode.kind === 'lead') continue
    if (nextState.emerges.some(em => em.id === prevVert.id)) continue
    nextState.emerges.push({
      id: nextNode.id,
      node: nextNode,
      startX: prevVert.x || nextState.cx,
      startY: prevVert.y || nextState.cy,
      color: statusColor(nextNode.status),
      p: 0,
    })
  }
}

export function stepNeuralSimulation(
  state: NeuralRenderState,
  dtSec: number,
  motion: NeuralMotion,
  hoverId: string | null,
  selectedId: string | null,
): void {
  if (motion === 'still') {
    state.orbitVel = 0
    return
  }
  const braked = hoverId !== null || selectedId !== null
  const targetVel = braked ? 0 : motion === 'low' ? 0.055 : 0.125
  state.orbitVel += (targetVel - state.orbitVel) * Math.min(1, dtSec * 6)
  state.orbitPhase += dtSec * state.orbitVel
  state.corePulse = Math.max(0, state.corePulse - dtSec * 1.6)

  for (let i = state.merges.length - 1; i >= 0; i--) {
    const m = state.merges[i]
    m.p += dtSec / MERGE_DURATION_SEC
    if (m.p >= 1) {
      m.vert.merging = false
      m.vert.mergeRef = null
      for (const e of m.newEdges) e.mergeRef = null
      state.corePulse = Math.max(state.corePulse, 0.85)
      state.merges.splice(i, 1)
    }
  }

  for (let i = state.emerges.length - 1; i >= 0; i--) {
    const em = state.emerges[i]
    em.p += dtSec / EMERGE_DURATION_SEC
    if (em.p >= 1) state.emerges.splice(i, 1)
  }
}

/* ------------------------------------------------------------ offscreen sprites & backdrop (zero shadowBlur) */

interface Sprite {
  c: HTMLCanvasElement
  w: number
  h: number
}

const spriteCache = new Map<string, Sprite>()
const labelSpriteCache = new Map<string, Sprite>()
let measureCtx: CanvasRenderingContext2D | null = null

function getMeasureCtx(): CanvasRenderingContext2D {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')!
  return measureCtx
}

function measure(text: string, font: string): number {
  const m = getMeasureCtx()
  m.font = font
  return m.measureText(text).width
}

function fitText(text: string, font: string, maxW: number): string {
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

function roundRectPath(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath()
  g.moveTo(x + r, y)
  g.arcTo(x + w, y, x + w, y + h, r)
  g.arcTo(x + w, y + h, x, y + h, r)
  g.arcTo(x, y + h, x, y, r)
  g.arcTo(x, y, x + w, y, r)
  g.closePath()
}

function offscreenSprite(key: string, w: number, h: number, dpr: number, paint: (g: CanvasRenderingContext2D, w: number, h: number) => void): Sprite {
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

function glowS(color: string, dpr: number): Sprite {
  return offscreenSprite(`g:${color}`, 128, 128, dpr, (g, s) => {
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
}

function pinS(color: string, dpr: number): Sprite {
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

function rayS(color: string, dpr: number): Sprite {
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

function labelSprite(n: NeuralNode, narrow: boolean, dpr: number): Sprite {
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

function blit(ctx: CanvasRenderingContext2D, s: Sprite, x: number, y: number, size: number, alpha: number): void {
  if (alpha <= 0.003) return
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
  rx: number,
  ry: number,
  solo: boolean,
  hasSubLeads: boolean,
  narrow: boolean,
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

  // Reticle & faint axis lines centered cleanly on Lead core
  g.strokeStyle = rgba('#ebe0c6', 0.045)
  g.lineWidth = 0.8
  g.beginPath()
  g.arc(cx, cy, shellR * 1.15, 0, TAU)
  g.stroke()

  if (!solo) {
    const orbits = hasSubLeads ? [narrow ? 0.58 : 0.52, 0.97] : [0.97]
    g.strokeStyle = rgba('#ebe0c6', 0.055)
    g.lineWidth = 0.8
    g.setLineDash([2, 5])
    for (const f of orbits) {
      g.beginPath()
      for (let i = 0; i <= 72; i++) {
        const [ox, oy] = orbitPoint(cx, cy, rx, ry, narrow, f, (i / 72) * TAU)
        if (i === 0) g.moveTo(ox, oy)
        else g.lineTo(ox, oy)
      }
      g.closePath()
      g.stroke()
    }
    g.setLineDash([])
  }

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

/* ------------------------------------------------------------ 3D shell projection & rendering */

function projectShell(state: NeuralRenderState, T: number, live: boolean): void {
  const { cx, cy, model: { shell } } = state
  const ry = -(live ? T * 0.24 : STILL_T * 0.08)
  const rx = 0.28 + (live ? Math.sin(T * 0.37) * 0.22 : 0)
  const rz = -0.16 + (live ? Math.cos(T * 0.29) * 0.14 : 0)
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
    const persp = 1 + z2 / Math.max(1, shell.r * 5.5)
    v.x = cx + x3 * persp
    v.y = cy + y3 * persp
    v.z = z2 / Math.max(1, shell.r)
  }
}

function lineage(model: NeuralModel, focusId: string | null): Set<string> | null {
  if (!focusId || !model.byId.has(focusId)) return null
  const set = new Set<string>()
  let cur: NeuralNode | undefined = model.byId.get(focusId)
  set.add(focusId)
  while (cur?.parentId) {
    set.add(cur.parentId)
    cur = model.byId.get(cur.parentId)
  }
  const down = (n: NeuralNode) => {
    for (const c of n.kids) {
      set.add(c.id)
      down(c)
    }
  }
  down(model.byId.get(focusId)!)
  return set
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
      ctx.rotate((live ? T * spin : 0.25 * radF))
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

/** Paint the Lead's brand-specific center silhouette (shared between full Lead core and mini Overview cards). */
function drawBrandLeadMark(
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

function renderShell(
  ctx: CanvasRenderingContext2D,
  state: NeuralRenderState,
  T: number,
  live: boolean,
  rich: boolean,
  fam: Set<string> | null,
  focusId: string | null,
  dpr: number,
  sysDim = 1,
): void {
  const { cx, cy, k, model } = state
  const { lead, shell } = model
  const focusNode = focusId ? model.byId.get(focusId) : null
  const shellDim = (fam && (!focusNode || focusNode.kind !== 'dust') && focusId !== lead.id ? 0.25 : 1) * sysDim

  ctx.globalCompositeOperation = 'lighter'
  drawShellGyroRings(ctx, cx, cy, shell, T, live, shellDim)

  ctx.lineCap = 'round'
  for (const e of shell.edges) {
    if (e.mergeRef && e.mergeRef.p < 1) continue
    if ((e.a.merging && (e.a.mergeRef?.p ?? 0) < 0.74) || (e.b.merging && (e.b.mergeRef?.p ?? 0) < 0.74)) continue
    const az = (e.a.z + e.b.z) * 0.5
    if (az >= 0) continue
    const depth = clamp((az + 1) * 0.5, 0, 1)
    const hitFoc = focusId && (e.a.id === focusId || e.b.id === focusId)
    ctx.strokeStyle = hitFoc ? NEURAL_PALETTE.lead : e.a.color
    ctx.lineWidth = hitFoc ? 1.1 : 0.6
    ctx.globalAlpha = (hitFoc ? 0.65 : 0.06 + depth * 0.13) * (hitFoc ? sysDim : shellDim)
    ctx.beginPath()
    ctx.moveTo(e.a.x, e.a.y)
    ctx.lineTo(e.b.x, e.b.y)
    ctx.stroke()
  }

  for (const v of shell.spokes) {
    if (v.merging || v.z >= 0) continue
    const hitFoc = focusId && v.id === focusId
    ctx.strokeStyle = hitFoc ? NEURAL_PALETTE.lead : mixHex(BRAND_META[lead.brand].primary, v.color, 0.45)
    ctx.lineWidth = hitFoc ? 1.0 : 0.55
    ctx.globalAlpha = (hitFoc ? 0.7 : 0.09) * (hitFoc ? sysDim : shellDim)
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.lineTo(v.x, v.y)
    ctx.stroke()
  }

  // Flickering cross-hemisphere internal neural chords when live
  if (live) {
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

  // Radiant weightless brand-typed Lead core (ZERO opaque spheres)
  let mergePulse = state.corePulse
  for (const m of state.merges) {
    if (m.p >= 0.76 && m.p <= 1) {
      mergePulse = Math.max(mergePulse, Math.sin(clamp((m.p - 0.76) / 0.24, 0, 1) * Math.PI) * 0.9)
    }
  }
  const bMeta = BRAND_META[lead.brand]
  const brandPrimary = bMeta.primary
  const leadDim = (!fam ? 1 : fam.has(lead.id) ? 1 : 0.24) * sysDim
  const br = live ? Math.sin(T * 1.4) : 0.35
  const lc = (lead.status === 'idle' ? 0.62 : 0.96) + mergePulse * 0.28
  const glowScale = 1 + 0.06 * br + mergePulse * 0.22
  blit(ctx, glowS(brandPrimary, dpr), cx, cy, (model.solo ? 156 : 114) * k * glowScale, Math.min(1, 0.44 * lc * leadDim))

  ctx.save()
  ctx.translate(cx, cy)
  ctx.rotate(live ? T * 0.14 : 0.35)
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

  for (const e of shell.edges) {
    if (e.mergeRef && e.mergeRef.p < 1) continue
    if ((e.a.merging && (e.a.mergeRef?.p ?? 0) < 0.74) || (e.b.merging && (e.b.mergeRef?.p ?? 0) < 0.74)) continue
    const az = (e.a.z + e.b.z) * 0.5
    if (az < 0) continue
    const depth = clamp((az + 1) * 0.5, 0, 1)
    const hitFoc = focusId && (e.a.id === focusId || e.b.id === focusId)
    ctx.strokeStyle = hitFoc ? NEURAL_PALETTE.lead : mixHex(e.a.color, e.b.color, 0.5)
    ctx.lineWidth = hitFoc ? 1.15 : 0.7
    ctx.globalAlpha = (hitFoc ? 0.85 : 0.14 + depth * 0.24) * (hitFoc ? sysDim : shellDim)
    ctx.beginPath()
    ctx.moveTo(e.a.x, e.a.y)
    ctx.lineTo(e.b.x, e.b.y)
    ctx.stroke()
  }
  for (const v of shell.spokes) {
    if (v.merging || v.z < 0) continue
    const hitFoc = focusId && v.id === focusId
    ctx.strokeStyle = hitFoc ? NEURAL_PALETTE.lead : mixHex(brandPrimary, v.color, 0.4)
    ctx.lineWidth = hitFoc ? 1.1 : 0.6
    ctx.globalAlpha = (hitFoc ? 0.85 : 0.15) * (hitFoc ? sysDim : shellDim)
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.lineTo(v.x, v.y)
    ctx.stroke()
  }

  // Zipping 3D edge & spoke synaptic signal sparks + skimming micro-motes when live
  if (live && shell.edges.length) {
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

  const sortedVerts = [...shell.verts].sort((a, b) => a.z - b.z)
  for (const v of sortedVerts) {
    if (v.merging && (v.mergeRef?.p ?? 0) < 0.74) continue
    const depth = clamp((v.z + 1) * 0.5, 0, 1)
    const hitFoc = focusId && v.id === focusId
    const isFail = !v.decorative && v.status === 'failed'
    let alpha = (0.34 + depth * 0.62) * (hitFoc ? sysDim : shellDim)
    const twWave = v.tw && live && rich ? Math.sin(T * v.tw * 1.4 + v.ph) : 0
    if (v.tw && live && rich) alpha *= 0.72 + 0.28 * twWave
    const ps = (9 + depth * 6) * (v.decorative ? 0.82 : 1) * (hitFoc ? 1.45 : 1) * k
    blit(ctx, pinS(v.color, dpr), v.x, v.y, ps, clamp(alpha, 0, 1))
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = clamp(alpha * 0.95, 0, 1)
    ctx.fillStyle = hitFoc ? '#ffffff' : isFail ? NEURAL_PALETTE.fail : mixHex(v.color, '#ffffff', 0.55)
    ctx.beginPath()
    ctx.arc(v.x, v.y, (1.1 + depth * 1.1) * (hitFoc ? 1.4 : 1) * k, 0, TAU)
    ctx.fill()
    ctx.globalCompositeOperation = 'lighter'

    if (rich && live && v.z > 0.1 && twWave > 0.84) {
      const fPulse = (twWave - 0.84) / 0.16
      ctx.strokeStyle = mixHex(v.color, '#ffffff', 0.4)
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
}

/* ------------------------------------------------------------ pulses & merge-into-shell */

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
    // Dispatch feed from parent -> worker
    if (ph < 0.46) out.push({ p: easeIO(ph / 0.46), dir: 1, color: NEURAL_PALETTE.call, small: true })
    // Two staggered continuous energy-siphon streams flowing from working sub-agent back into parent/shell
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
      blit(ctx, glowS(curCol, dpr), hx0, hy0, 38 * k, 0.52 * sysDim)
      blit(ctx, pinS(curCol, dpr), hx0, hy0, 18 * k, 0.98 * sysDim)
      for (let s = 1; s <= 5; s++) {
        const [sx, sy] = qxy(clamp(e - 0.035 * s, 0, 1))
        const jitter = (hash01(`${m.id}${s}${Math.floor(T * 10)}`) - 0.5) * 6 * k
        blit(ctx, pinS(curCol, dpr), sx + nx * jitter, sy + ny * jitter, (8 - s) * k, 0.55 * (1 - s / 6) * sysDim)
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
  }
}

/* ------------------------------------------------------------ Focus mode labels (Hover-only + Needs-You) */

export interface PlacedPill {
  node: NeuralNode
  sprite: Sprite
  x: number
  y: number
  w: number
  h: number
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
  const fixedPins = model.live.filter(m => m.id !== model.lead.id).map(m => ({
    id: m.id, x: m.x - m.r - 5, y: m.y - m.r - 5, w: m.r * 2 + 10, h: m.r * 2 + 10,
  }))

  // Sort focus node first (if hovered), then Needs-You nodes deterministically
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

    const dx = n.x - cx, dy = n.y - cy, dist = Math.hypot(dx, dy) || 1
    const ux = dx / dist, uy = dy / dist
    const gap = n.r + 11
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
      // Also avoid covering own pinpoint after wall clamp
      const ownIx = Math.min(c.x + s.w + 3, n.x + n.r + 4) - Math.max(c.x - 3, n.x - n.r - 4)
      const ownIy = Math.min(c.y + s.h + 3, n.y + n.r + 4) - Math.max(c.y - 3, n.y - n.r - 4)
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

function drawBrandNodeGlyph(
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
  const { brand, x, y, r, kind } = n
  const { primary, secondary } = BRAND_META[brand]
  const frameCol = isSel ? NEURAL_PALETTE.ivory : brand !== 'generic' ? primary : statusCol
  const rr = r + (n.status === 'running' ? 0.55 * br * k : 0)

  ctx.globalCompositeOperation = 'lighter'
  if (kind === 'sub') {
    const sr = rr + 2.2 * k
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
      ctx.lineWidth = (maj ? 1.25 : 0.85) * k
      ctx.globalAlpha = (maj ? 0.92 : 0.7) * dm
      ctx.beginPath()
      ctx.moveTo(Math.cos(a) * 1.6 * k, Math.sin(a) * 1.6 * k)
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
    ctx.lineWidth = 0.8 * k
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
    ctx.lineWidth = 1.35 * k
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
      ctx.arc(sx, 0, 1.45 * k, 0, TAU)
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
    ctx.lineWidth = 1.1 * k
    ctx.globalAlpha = 0.92 * dm
    ctx.beginPath()
    ctx.moveTo(-3.2 * k, -4.2 * k)
    ctx.lineTo(4.4 * k, 0.3 * k)
    ctx.lineTo(-0.3 * k, 1.1 * k)
    ctx.lineTo(-2.0 * k, 4.9 * k)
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
    ctx.arc(0, 0, rr + 2.4 * k, 0, TAU)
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

  ctx.globalCompositeOperation = 'lighter'
  if (n.status === 'running' || n.status === 'background') {
    const spd1 = n.act === 'command' ? 2.6 : n.act === 'search' ? 2.1 : n.act === 'edit' ? 1.85 : n.act === 'compacting' ? -1.25 : 1.65
    const spd2 = n.act === 'command' ? -1.9 : n.act === 'search' ? -1.45 : -1.2
    const rot1 = live ? T * spd1 + ph : ph
    const rot2 = live ? T * spd2 - ph * 0.5 : -ph * 0.5
    const rInner = n.r + (n.act === 'compacting' && live ? (1 - ((T * 0.9) % 1)) * 4.5 : 3.0) * k
    const rOuter = n.r + 5.6 * k

    ctx.lineCap = 'round'
    ctx.strokeStyle = statusCol
    ctx.lineWidth = 1.15 * k
    ctx.globalAlpha = 0.72 * dm
    for (let i = 0; i < 3; i++) {
      const a0 = rot1 + (i * TAU) / 3
      ctx.beginPath()
      ctx.arc(n.x, n.y, rInner, a0, a0 + 1.15)
      ctx.stroke()
    }

    ctx.strokeStyle = brandCol
    ctx.lineWidth = 0.85 * k
    ctx.globalAlpha = 0.52 * dm
    for (let i = 0; i < 2; i++) {
      const a0 = rot2 + i * Math.PI
      ctx.beginPath()
      ctx.arc(n.x, n.y, rOuter, a0, a0 + 0.95)
      ctx.stroke()
    }

    // Parent-facing energy-siphon emitter funneling processed energy toward parent conduit
    ctx.strokeStyle = mixHex(statusCol, '#ffffff', 0.35)
    ctx.lineWidth = 1.25 * k
    ctx.globalAlpha = 0.78 * dm
    ctx.beginPath()
    ctx.arc(n.x, n.y, rOuter + 1.4 * k, parentAng - 0.44, parentAng + 0.44)
    ctx.stroke()

    if (live) {
      const sparkCount = rich ? 3 : 2
      for (let i = 0; i < sparkCount; i++) {
        const ang = T * (i % 2 === 0 ? 2.4 : -2.1) + ph + (i * TAU) / sparkCount
        const sr = n.r + (4.2 + (i % 2) * 2.2) * k
        const sx = n.x + Math.cos(ang) * sr
        const sy = n.y + Math.sin(ang) * sr
        blit(ctx, pinS(i % 2 === 0 ? statusCol : brandCol, dpr), sx, sy, 9.5 * k, 0.92 * dm)
      }
      const sip = ((T * 1.45 + ph) % 1 + 1) % 1
      const sipR = n.r + 2.5 * k + sip * 7.5 * k
      blit(ctx, pinS(statusCol, dpr), n.x + Math.cos(parentAng) * sipR, n.y + Math.sin(parentAng) * sipR, 10 * k, (1 - sip * 0.5) * 0.92 * dm)
    }
    return
  }

  if (n.status === 'thinking') {
    const rot = live ? T * 0.95 + ph : ph
    ctx.lineCap = 'round'
    ctx.strokeStyle = NEURAL_PALETTE.think
    ctx.lineWidth = 1.0 * k
    ctx.globalAlpha = 0.58 * dm
    for (let i = 0; i < 2; i++) {
      const a0 = rot + i * Math.PI
      ctx.beginPath()
      ctx.arc(n.x, n.y, n.r + 3.6 * k, a0, a0 + 1.35)
      ctx.stroke()
    }
    if (live) {
      for (let i = 0; i < 2; i++) {
        const ang = T * (i === 0 ? 1.35 : -1.1) + ph + i * Math.PI
        const sr = n.r + 4.8 * k
        blit(ctx, pinS(i === 0 ? NEURAL_PALETTE.think : brandCol, dpr), n.x + Math.cos(ang) * sr, n.y + Math.sin(ang) * sr, 8.5 * k, 0.85 * dm)
      }
    }
    return
  }

  if (n.status === 'sent' && live) {
    ctx.strokeStyle = NEURAL_PALETTE.sent
    ctx.lineWidth = 1.0 * k
    for (let i = 0; i < 2; i++) {
      const q = ((T * 1.15) + i * 0.5 + ph * 0.1) % 1
      ctx.globalAlpha = 0.62 * q * dm
      ctx.beginPath()
      ctx.arc(n.x, n.y, n.r + (1 - q) * 9 * k, 0, TAU)
      ctx.stroke()
    }
  }
}

/* ------------------------------------------------------------ Focus frame render & hit-test */

export function renderNeuralFrame(
  ctx: CanvasRenderingContext2D,
  state: NeuralRenderState,
  time: number,
  motion: NeuralMotion,
  hoverId: string | null,
  selectedId: string | null,
  dpr: number,
  opts?: { sysDim?: number },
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
      const pad0 = l.p.kind === 'lead' ? 13 * state.k : l.p.r + 3
      const pad1 = l.n.r + 4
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
  renderShell(ctx, state, T, live, rich, fam, focusId, dpr, sysDim)

  const { k, model } = state

  // Active curved synaptic filaments + tapered call/reply light streaks (zero live gradients!)
  ctx.globalCompositeOperation = 'lighter'
  for (const l of model.links) {
    const dl = dimL(l)
    const sway = live && rich ? Math.sin(T * 0.35 + l.seed * 8) * 0.038 : 0
    const bend = (l.bend + sway) * l.len
    const mx = (l.x0 + l.x1) / 2 + l.nx * bend
    const my = (l.y0 + l.y1) / 2 + l.ny * bend
    const quiet = l.kind === 'fray' ? 0.42 : l.kind === 'wait' ? 0.62 : 1

    ctx.strokeStyle = l.color
    ctx.globalAlpha = Math.min(1, 0.34 * dl * quiet)
    ctx.lineWidth = 0.95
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
          blit(ctx, pinS(l.color, dpr), sx, sy, 8.5 * k, 0.72 * Math.min(1.2, dl))
        }
      }
    }

    if (live || l.kind === 'converse' || l.kind === 'return') {
      const pul = pulsesFor(l, T)
      for (const h of pul) {
        if (h.p !== undefined && h.dir !== undefined) {
          const amp = (h.small ? 0.55 : h.soft ? 0.65 : 1) * Math.min(1.2, dl)
          drawStreak(ctx, l, mx, my, clamp(h.p, 0, 1), h.dir, h.color, h.small ? 0.09 : 0.15, (h.small ? 0.75 : 1) * k, amp, dpr)
        } else if (h.q !== undefined && live) {
          const targetNode = h.ripple === 'n' ? l.n : l.p
          ctx.globalAlpha = (h.faint ? 0.25 : 0.48) * Math.pow(1 - h.q, 1.6) * Math.min(1.2, dl)
          ctx.strokeStyle = h.color
          ctx.lineWidth = 0.95
          ctx.beginPath()
          ctx.arc(targetNode.x, targetNode.y, targetNode.r + 2 + h.q * 13 * k, 0, TAU)
          ctx.stroke()
        }
      }
    }
  }

  // Fading celestial orbital wake arcs behind outer live agents
  if (!model.solo) {
    ctx.lineCap = 'round'
    for (const n of model.live) {
      if (n.kind === 'lead') continue
      const c = statusColor(n.status)
      const dm = isAskStatus(n.status) ? Math.max(0.65, dimN(n.id)) : dimN(n.id)
      for (let s = 0; s < 10; s++) {
        const a0 = n.curAng - 0.36 * (1 - s / 10)
        const a1 = n.curAng - 0.36 * (1 - (s + 1) / 10) - (s === 9 ? 0.03 : 0)
        const [wx0, wy0] = orbitPoint(state.cx, state.cy, state.rx, state.ry, state.narrow, n.orbitF, a0)
        const [wx1, wy1] = orbitPoint(state.cx, state.cy, state.rx, state.ry, state.narrow, n.orbitF, a1)
        const q = (s + 1) / 10
        ctx.strokeStyle = c
        ctx.globalAlpha = 0.34 * q * q * dm
        ctx.lineWidth = (0.4 + 0.75 * q) * k
        ctx.beginPath()
        ctx.moveTo(wx0, wy0)
        ctx.lineTo(wx1, wy1)
        ctx.stroke()
      }
    }
  }

  // Outer live vertices: brand-distinct glyphs + active energy-siphon turbines (ZERO opaque balls!)
  for (const n of model.live) {
    if (n.kind === 'lead') continue
    const c = statusColor(n.status)
    const brandCol = n.brand !== 'generic' ? BRAND_META[n.brand].primary : c
    const isSel = selectedId === n.id || hoverId === n.id
    const dm = isAskStatus(n.status) ? Math.max(0.65, dimN(n.id)) : dimN(n.id)
    const ph = hash01(n.id) * TAU
    const br = live ? Math.sin(T * 1.4 + ph) : 0.35

    ctx.globalCompositeOperation = 'lighter'
    if (isAskStatus(n.status)) {
      blit(ctx, glowS(NEURAL_PALETTE.ask, dpr), n.x, n.y, 76 * k * (1 + 0.06 * br), 0.42 * dm)
      ctx.strokeStyle = NEURAL_PALETTE.ask
      ctx.lineWidth = 0.95
      for (let i = 0; i < 3; i++) {
        const q = ((T / 2.8) + i / 3) % 1
        ctx.globalAlpha = 0.56 * Math.pow(1 - q, 1.7) * dm
        ctx.beginPath()
        ctx.arc(n.x, n.y, n.r + q * 24 * k, 0, TAU)
        ctx.stroke()
      }
    } else {
      blit(ctx, glowS(brandCol, dpr), n.x, n.y, (isSel ? 54 : 38) * k * (1 + 0.05 * br), (n.status === 'failed' ? 0.18 : 0.28) * dm)
    }

    blit(ctx, pinS(brandCol, dpr), n.x, n.y, (n.kind === 'sub' ? 20 : 17) * k * (isSel ? 1.2 : 1), 0.95 * dm)
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = dm
    ctx.fillStyle = n.status === 'failed' ? c : mixHex(brandCol, '#ffffff', 0.65)
    ctx.beginPath()
    ctx.arc(n.x, n.y, (n.kind === 'sub' ? 3.2 : 2.6) * k, 0, TAU)
    ctx.fill()

    if (n.status === 'failed') {
      ctx.globalCompositeOperation = 'lighter'
      ctx.strokeStyle = NEURAL_PALETTE.fail
      ctx.lineWidth = 1.05
      ctx.globalAlpha = 0.7 * dm
      for (let i = 0; i < 3; i++) {
        const a0 = ph + (i * TAU) / 3
        ctx.beginPath()
        ctx.arc(n.x, n.y, n.r, a0, a0 + 1.3)
        ctx.stroke()
      }
      ctx.beginPath()
      ctx.moveTo(n.x - 4 * k, n.y - 4 * k)
      ctx.lineTo(n.x + 4 * k, n.y + 4 * k)
      ctx.moveTo(n.x + 4 * k, n.y - 4 * k)
      ctx.lineTo(n.x - 4 * k, n.y + 4 * k)
      ctx.stroke()
    } else {
      drawBrandNodeGlyph(ctx, n, c, isSel, T, live, br, dm, k)
      const parent = (n.parentId ? model.byId.get(n.parentId) : null) ?? model.lead
      drawWorkingAura(ctx, n, parent, c, T, live, rich, dm, dpr, k)
    }
  }

  // Solo lead orbital listening sparks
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

  // Hover-only labels + Needs-You exception
  const visiblePills = computeVisibleLabels(state, focusId, dpr)
  ctx.globalCompositeOperation = 'source-over'
  for (const pill of visiblePills) {
    const { node: n, sprite: sp, x, y, w, h } = pill
    if (n.kind !== 'lead') {
      const lx = clamp(n.x, x + 2, x + w - 2)
      const ly = clamp(n.y, y + 2, y + h - 2)
      const dx = lx - n.x, dy = ly - n.y, dist = Math.hypot(dx, dy)
      if (dist > n.r + 3) {
        const sx = n.x + (dx / dist) * (n.r + 2)
        const sy = n.y + (dy / dist) * (n.r + 2)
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

  ctx.globalAlpha = 1
  return visiblePills
}

export function hitNeuralNode(state: NeuralRenderState, x: number, y: number, pills: readonly PlacedPill[]): string | null {
  let bestId: string | null = null
  let bestDist = Infinity
  for (const n of state.model.live) {
    if (n.kind === 'lead') continue
    const d = Math.hypot(n.x - x, n.y - y)
    if (d < n.r + 11 && d < bestDist) {
      bestDist = d
      bestId = n.id
    }
  }
  if (bestId) return bestId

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
  if (frontVert) return frontVert.id

  if (Math.hypot(state.cx - x, state.cy - y) < 18 * state.k) return state.model.lead.id
  return null
}

/* ------------------------------------------------------------ Multi-Session Overview ('All' mode) */

export function buildOverviewCards(
  sessions: readonly SessionInfo[],
  teamSnapshots: Record<string, TeamSnapshot>,
  viewport: NeuralViewport,
): OverviewSessionEntry[] {
  const withTeams = sessions
    .map(s => ({ session: s, snapshot: teamSnapshots[s.id] }))
    .filter((entry): entry is { session: SessionInfo; snapshot: TeamSnapshot } => Boolean(entry.snapshot))

  const models = withTeams.map(({ session, snapshot }) => ({
    session,
    snapshot,
    model: buildNeuralModel(snapshot),
    updatedAt: snapshot.updatedAt ?? session.lastActivityTime ?? 0,
  }))

  models.sort((a, b) => {
    const waitDiff = Number(b.model.counts.needsYou > 0) - Number(a.model.counts.needsYou > 0)
    if (waitDiff !== 0) return waitDiff
    const activeDiff = Number(b.model.hasMotion) - Number(a.model.hasMotion)
    if (activeDiff !== 0) return activeDiff
    return b.updatedAt - a.updatedAt
  })

  const maxCards = viewport.width < 520 ? 6 : 9
  const slice = models.slice(0, maxCards)
  if (!slice.length) return []

  const cols = viewport.width < 520 ? (slice.length <= 2 ? 1 : 2) : slice.length <= 2 ? slice.length : slice.length <= 4 ? 2 : 3
  const rows = Math.ceil(slice.length / cols)
  const pad = 12, gap = 10
  const cellW = Math.max(120, (viewport.width - pad * 2 - gap * (cols - 1)) / cols)
  const cellH = Math.max(120, (viewport.height - pad * 2 - gap * (rows - 1)) / rows)

  return slice.map((item, idx) => {
    const col = idx % cols, row = Math.floor(idx / cols)
    const cellX = pad + col * (cellW + gap)
    const cellY = pad + row * (cellH + gap)
    const footerH = 34
    const innerH = Math.max(70, cellH - footerH)
    const cx = cellX + cellW / 2
    const cy = cellY + innerH * 0.5 + 4
    const maxR = Math.min(cellW * 0.42, innerH * 0.44)
    const shellR = clamp(maxR * 0.48, 22, 48)
    const rx = Math.max(shellR + 18, maxR * 0.9)
    const ry = Math.max(shellR + 18, Math.min(maxR * 0.9, innerH * 0.42))
    scaleShellGeometry(item.model.shell, shellR)

    return {
      sessionId: item.session.id,
      title: item.model.title,
      project: item.model.project,
      active: item.session.status === 'active' || item.model.hasMotion,
      updatedAt: item.updatedAt,
      model: item.model,
      cx,
      cy,
      cellW,
      cellH,
      cellX,
      cellY,
      shellR,
      rx,
      ry,
    }
  })
}

export function renderOverviewFrame(
  ctx: CanvasRenderingContext2D,
  cards: readonly OverviewSessionEntry[],
  viewport: NeuralViewport,
  time: number,
  motion: NeuralMotion,
  hoveredSessionId: string | null,
  selectedSessionId: string | null,
  dpr: number,
): void {
  const live = motion !== 'still'
  const T = live ? time : STILL_T

  // Subtle matte background wash (zero gradients on live ctx)
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = 1
  ctx.fillStyle = NEURAL_PALETTE.bgMid
  ctx.fillRect(0, 0, viewport.width, viewport.height)

  for (const card of cards) {
    const hovered = hoveredSessionId === card.sessionId
    const selected = selectedSessionId === card.sessionId
    const hasWait = card.model.counts.needsYou > 0
    const borderCol = hasWait ? NEURAL_PALETTE.ask : hovered ? NEURAL_PALETTE.lead : selected ? NEURAL_PALETTE.run : '#ebe0c6'
    const borderAlpha = hasWait ? (hovered ? 0.85 : 0.55) : hovered ? 0.52 : selected ? 0.42 : 0.11

    ctx.globalCompositeOperation = 'source-over'
    ctx.fillStyle = hovered ? 'rgba(28, 30, 25, 0.88)' : 'rgba(17, 19, 16, 0.82)'
    roundRectPath(ctx, card.cellX + 0.5, card.cellY + 0.5, card.cellW - 1, card.cellH - 1, 8)
    ctx.fill()
    ctx.strokeStyle = rgba(borderCol, borderAlpha)
    ctx.lineWidth = hovered || hasWait ? 1.2 : 1
    ctx.stroke()

    // Miniature counter-rotating 3D Neural Shell
    const shell = card.model.shell
    const ryRot = -(live && card.model.hasMotion ? T * 0.08 : STILL_T * 0.08)
    const rxRot = 0.28
    const cyR = Math.cos(ryRot), syR = Math.sin(ryRot)
    const cxR = Math.cos(rxRot), sxR = Math.sin(rxRot)
    for (const v of shell.verts) {
      const x1 = v.vx * cyR + v.vz * syR
      const z1 = -v.vx * syR + v.vz * cyR
      const y2 = v.vy * cxR - z1 * sxR
      const z2 = v.vy * sxR + z1 * cxR
      const persp = 1 + z2 / Math.max(1, card.shellR * 5)
      v.x = card.cx + x1 * persp
      v.y = card.cy + y2 * persp
      v.z = z2 / Math.max(1, card.shellR)
    }

    ctx.globalCompositeOperation = 'lighter'
    for (const e of shell.edges) {
      const az = (e.a.z + e.b.z) * 0.5
      ctx.strokeStyle = e.a.color
      ctx.lineWidth = 0.55
      ctx.globalAlpha = az < 0 ? 0.08 : 0.22
      ctx.beginPath()
      ctx.moveTo(e.a.x, e.a.y)
      ctx.lineTo(e.b.x, e.b.y)
      ctx.stroke()
    }

    const scaleK = clamp(card.shellR / 78, 0.45, 0.8)
    const leadPrimary = BRAND_META[card.model.leadBrand].primary
    blit(ctx, glowS(hasWait ? NEURAL_PALETTE.ask : leadPrimary, dpr), card.cx, card.cy, 76 * scaleK, 0.5)
    blit(ctx, rayS(leadPrimary, dpr), card.cx, card.cy, 58 * scaleK, 0.62)
    blit(ctx, pinS(leadPrimary, dpr), card.cx, card.cy, 12 * scaleK, 0.95)
    drawBrandLeadMark(ctx, card.cx, card.cy, scaleK * 0.92, card.model.leadBrand, hasWait ? NEURAL_PALETTE.ask : leadPrimary, T, live, 0.9, false)

    for (const v of shell.verts) {
      const dAlpha = 0.28 + ((v.z + 1) * 0.5) * 0.55
      blit(ctx, pinS(v.color, dpr), v.x, v.y, 7 * scaleK, dAlpha)
    }

    // Mini orbiting live workers
    const outer = card.model.live.filter(n => n.kind !== 'lead')
    const orbitRot = live && card.model.hasMotion ? T * 0.085 : 0
    outer.forEach((n, idx) => {
      const ang = (idx / Math.max(1, outer.length)) * TAU - Math.PI * 0.5 + orbitRot
      const ox = card.cx + card.rx * Math.cos(ang)
      const oy = card.cy + card.ry * Math.sin(ang)
      const col = statusColor(n.status)
      const pinCol = n.brand !== 'generic' ? BRAND_META[n.brand].primary : col
      ctx.strokeStyle = col
      ctx.lineWidth = 0.7
      ctx.globalAlpha = 0.24
      ctx.beginPath()
      ctx.moveTo(card.cx, card.cy)
      ctx.lineTo(ox, oy)
      ctx.stroke()

      blit(ctx, pinS(pinCol, dpr), ox, oy, 11 * scaleK, 0.92)
      if (isAskStatus(n.status)) {
        const q = ((T / 2.6) + idx * 0.3) % 1
        ctx.strokeStyle = NEURAL_PALETTE.ask
        ctx.lineWidth = 0.85
        ctx.globalAlpha = 0.65 * (1 - q)
        ctx.beginPath()
        ctx.arc(ox, oy, 4 + q * 11, 0, TAU)
        ctx.stroke()
      }
    })

    // Needs-you badge at top-right if waiting
    ctx.globalCompositeOperation = 'source-over'
    if (hasWait) {
      const badge = `▲ ${card.model.counts.needsYou} NEEDS YOU`
      ctx.font = `700 8px ${MONO}`
      const bw = Math.ceil(measure(badge, ctx.font)) + 10
      const bx = card.cellX + card.cellW - bw - 8, by = card.cellY + 8
      ctx.fillStyle = NEURAL_PALETTE.ask
      roundRectPath(ctx, bx, by, bw, 15, 3)
      ctx.fill()
      ctx.fillStyle = '#171105'
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'center'
      ctx.fillText(badge, bx + bw / 2, by + 8)
    }

    // Card footer title & counts
    const fTitle = `600 11px ${SANS}`
    const titleStr = fitText(card.title, fTitle, card.cellW - 20)
    ctx.font = fTitle
    ctx.fillStyle = NEURAL_PALETTE.ivory
    ctx.globalAlpha = 0.95
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    ctx.fillText(titleStr, card.cx, card.cellY + card.cellH - 18)

    const c = card.model.counts
    const fullParts: string[] = []
    if (c.working) fullParts.push(`${c.working} working`)
    else if (card.model.leadActive) fullParts.push(card.model.lead.status === 'thinking' ? 'lead thinking' : 'lead working')
    if (c.returning) fullParts.push(`${c.returning} returning`)
    if (c.failed) fullParts.push(`${c.failed} failed`)
    if (c.settled) fullParts.push(`${c.settled} settled`)
    const fullSub = fullParts.length ? fullParts.join(' · ') : 'idle'
    const subFont = `600 9px ${MONO}`
    let sub = fullSub
    if (fullParts.length && measure(fullSub, subFont) > card.cellW - 14) {
      const compactParts: string[] = []
      if (c.working) compactParts.push(`${c.working} work`)
      else if (card.model.leadActive) compactParts.push('lead work')
      if (c.returning) compactParts.push(`${c.returning} ret`)
      if (c.failed) compactParts.push(`${c.failed} fail`)
      if (c.settled) compactParts.push(`${c.settled} done`)
      sub = compactParts.join(' · ')
    }
    ctx.font = subFont
    ctx.fillStyle = hasWait ? NEURAL_PALETTE.ask : c.working || card.model.leadActive ? NEURAL_PALETTE.run : NEURAL_PALETTE.muted
    ctx.globalAlpha = 0.82
    ctx.fillText(fitText(sub, ctx.font, card.cellW - 14), card.cx, card.cellY + card.cellH - 6)
  }

  ctx.globalAlpha = 1
  ctx.textAlign = 'left'
}

export function hitOverviewSession(cards: readonly OverviewSessionEntry[], x: number, y: number): string | null {
  for (const card of cards) {
    if (x >= card.cellX && x <= card.cellX + card.cellW && y >= card.cellY && y <= card.cellY + card.cellH) {
      return card.sessionId
    }
  }
  return null
}

/* ------------------------------------------------------------ Seamless Live Working Cosmos ('Live' mode) */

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

export interface LiveCosmosState {
  systems: LiveCosmosSystem[]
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

/** True only when two sessions explicitly share a named workspace/project (never empty or "No project"). */
export function sameRealProject(a: string | null | undefined, b: string | null | undefined): boolean {
  const pa = a?.trim() ?? ''
  const pb = b?.trim() ?? ''
  if (!pa || !pb) return false
  if (pa.toLowerCase() === 'no project' || pb.toLowerCase() === 'no project') return false
  return pa === pb
}

/** Pairs of adjacent Live systems that belong to the same real project and earn a subtle constellation bridge. */
export function liveCosmosBridges(cosmos: LiveCosmosState): [number, number][] {
  const pairs: [number, number][] = []
  for (let i = 0; i < cosmos.systems.length - 1; i++) {
    if (sameRealProject(cosmos.systems[i].state.model.project, cosmos.systems[i + 1].state.model.project)) {
      pairs.push([i, i + 1])
    }
  }
  return pairs
}

function cosmosAnchors(count: number, width: number, height: number): [number, number][] {
  const padX = 16
  const padTop = 18
  const padBot = 36
  const usableW = Math.max(80, width - padX * 2)
  const usableH = Math.max(80, height - padTop - padBot)
  const portrait = height > width * 1.12

  if (count <= 1) return [[width / 2, height / 2]]
  if (count === 2) {
    return portrait
      ? [[width * 0.45, padTop + usableH * 0.25], [width * 0.55, padTop + usableH * 0.74]]
      : [[padX + usableW * 0.27, padTop + usableH * 0.47], [padX + usableW * 0.73, padTop + usableH * 0.51]]
  }
  if (count === 3) {
    return portrait
      ? [[width * 0.44, padTop + usableH * 0.16], [width * 0.56, padTop + usableH * 0.49], [width * 0.44, padTop + usableH * 0.82]]
      : [[width * 0.5, padTop + usableH * 0.27], [padX + usableW * 0.24, padTop + usableH * 0.70], [padX + usableW * 0.76, padTop + usableH * 0.70]]
  }
  if (count === 4) {
    return portrait && width < 500
      ? [
          [width * 0.43, padTop + usableH * 0.12],
          [width * 0.57, padTop + usableH * 0.37],
          [width * 0.43, padTop + usableH * 0.62],
          [width * 0.57, padTop + usableH * 0.87],
        ]
      : [
          [padX + usableW * 0.26, padTop + usableH * 0.25],
          [padX + usableW * 0.74, padTop + usableH * 0.29],
          [padX + usableW * 0.26, padTop + usableH * 0.72],
          [padX + usableW * 0.74, padTop + usableH * 0.76],
        ]
  }

  const cols = width < 520 ? 2 : count <= 6 ? 3 : 4
  const rows = Math.ceil(count / cols)
  const cellW = usableW / cols
  const cellH = usableH / rows
  const out: [number, number][] = []
  for (let i = 0; i < count; i++) {
    const col = i % cols
    const row = Math.floor(i / cols)
    const rowCount = row === rows - 1 ? count - row * cols : cols
    const rowStartX = padX + ((cols - rowCount) * cellW) / 2
    const cx = rowStartX + (col + 0.5) * cellW
    const stagger = (col % 2 === 1 ? 0.045 : -0.045) * cellH
    const cy = padTop + (row + 0.48) * cellH + stagger
    out.push([cx, cy])
  }
  return out
}

export function buildLiveCosmos(
  sessions: readonly SessionInfo[],
  teamSnapshots: Record<string, TeamSnapshot>,
  viewport: NeuralViewport,
  prevStatesMap: Map<string, NeuralRenderState>,
  clock: number,
  animated: boolean,
  prevSlotOrder: readonly string[] = [],
): LiveCosmosState {
  const entries = sessions
    .map(s => {
      const snap = teamSnapshots[s.id]
      if (!snap) return null
      const model = buildNeuralModel(snap)
      return {
        session: s,
        snapshot: snap,
        model,
        updatedAt: snap.updatedAt ?? s.lastActivityTime ?? 0,
      }
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)

  const working = entries.filter(e => e.model.hasMotion)

  // Stable spatial slot ordering: never re-sort by volatile updatedAt/counts; keep active positions locked and cluster new additions by real project.
  let ordered: typeof working
  if (prevSlotOrder.length > 0 && working.length > 0) {
    const workingById = new Map(working.map(w => [w.session.id, w]))
    ordered = []
    for (const id of prevSlotOrder) {
      const w = workingById.get(id)
      if (w) {
        ordered.push(w)
        workingById.delete(id)
      }
    }
    const additions = [...workingById.values()].sort((a, b) =>
      (a.model.project ?? '').localeCompare(b.model.project ?? '') ||
      a.session.startTime - b.session.startTime ||
      a.session.id.localeCompare(b.session.id),
    )
    for (const add of additions) {
      let insertAt = -1
      for (let i = ordered.length - 1; i >= 0; i--) {
        if (sameRealProject(ordered[i].model.project, add.model.project)) {
          insertAt = i + 1
          break
        }
      }
      if (insertAt >= 0) ordered.splice(insertAt, 0, add)
      else ordered.push(add)
    }
  } else {
    const groupKey = (e: (typeof working)[number]) => {
      const p = e.model.project?.trim() ?? ''
      return p && p.toLowerCase() !== 'no project' ? `proj:${p}` : `solo:${e.session.id}`
    }
    const groups = new Map<string, typeof working>()
    for (const w of working) {
      const k = groupKey(w)
      const list = groups.get(k)
      if (list) list.push(w)
      else groups.set(k, [w])
    }
    const sortedGroups = [...groups.values()].map(list =>
      list.sort((a, b) => a.session.startTime - b.session.startTime || a.session.id.localeCompare(b.session.id)),
    )
    sortedGroups.sort((a, b) => a[0].session.startTime - b[0].session.startTime || a[0].session.id.localeCompare(b[0].session.id))
    ordered = sortedGroups.flat()
  }

  const isFallbackIdle = ordered.length === 0
  let chosen = ordered
  if (isFallbackIdle && entries.length) {
    const sorted = [...entries].sort((a, b) => b.updatedAt - a.updatedAt)
    chosen = [sorted[0]]
  }

  const maxSystems = viewport.width < 520 ? 6 : 8
  const slice = chosen.slice(0, maxSystems)
  if (!slice.length) {
    return { systems: [], slotOrder: [], viewport, hasMotion: false, isFallbackIdle, totalWorking: 0, totalNeedsYou: 0 }
  }

  if (slice.length === 1) {
    const item = slice[0]
    const prev = prevStatesMap.get(item.session.id) ?? null
    const state = layoutNeuralScene(item.model, viewport, prev)
    const targetCx = state.cx
    const targetCy = state.cy
    if (prev && animated && prev.viewport.width === viewport.width && prev.viewport.height === viewport.height) {
      state.cx = prev.cx
      state.cy = prev.cy
      updateNeuralOrbits(state, clock, animated)
    }
    detectSettledTransitions(prev, state, clock, state.model.hasMotion, animated)
    prevStatesMap.set(item.session.id, state)
    const labelY = clamp(state.cy + state.ry + 18, 28, viewport.height - 16)
    const budget = Math.max(state.rx, state.ry)
    return {
      systems: [{
        sessionId: item.session.id,
        title: item.model.title,
        project: item.model.project,
        state,
        targetCx,
        targetCy,
        budget,
        labelY,
        isFallbackIdle,
      }],
      slotOrder: isFallbackIdle ? [] : [item.session.id],
      viewport,
      hasMotion: item.model.hasMotion,
      isFallbackIdle,
      totalWorking: item.model.counts.working,
      totalNeedsYou: item.model.counts.needsYou,
    }
  }

  const anchors = cosmosAnchors(slice.length, viewport.width, viewport.height)
  const systems: LiveCosmosSystem[] = []
  let totalWorking = 0
  let totalNeedsYou = 0

  for (let i = 0; i < slice.length; i++) {
    const item = slice[i]
    const [targetCx, targetCy] = anchors[i]
    let minPairDist = Infinity
    for (let j = 0; j < anchors.length; j++) {
      if (i === j) continue
      const d = Math.hypot(targetCx - anchors[j][0], targetCy - anchors[j][1])
      if (d < minPairDist) minPairDist = d
    }
    const wallClear = Math.min(targetCx - 12, viewport.width - 12 - targetCx, targetCy - 12, viewport.height - 34 - targetCy)
    const budget = Math.max(28, Math.min(wallClear, minPairDist * 0.45))
    const k = clamp(budget / 135, 0.52, 0.96)
    const shellR = clamp(budget * (item.model.solo ? 0.50 : item.model.dust.length >= 24 ? 0.50 : 0.42), 18, 86)
    const rx = Math.min(budget * 0.94, shellR + Math.max(16, budget * 0.34))
    const ry = Math.min(budget * 0.86, shellR + Math.max(14, budget * 0.30))

    const prev = prevStatesMap.get(item.session.id) ?? null
    const state = layoutNeuralScene(item.model, viewport, prev, { cx: targetCx, cy: targetCy, rx, ry, shellR, k })
    if (prev && animated && prev.viewport.width === viewport.width && prev.viewport.height === viewport.height) {
      state.cx = prev.cx
      state.cy = prev.cy
      updateNeuralOrbits(state, clock, animated)
    }
    detectSettledTransitions(prev, state, clock, state.model.hasMotion, animated)
    prevStatesMap.set(item.session.id, state)

    const labelY = clamp(state.cy + ry + 15, state.cy + shellR + 14, viewport.height - 18)
    totalWorking += item.model.counts.working
    totalNeedsYou += item.model.counts.needsYou
    systems.push({
      sessionId: item.session.id,
      title: item.model.title,
      project: item.model.project,
      state,
      targetCx,
      targetCy,
      budget,
      labelY,
      isFallbackIdle: false,
    })
  }

  return {
    systems,
    slotOrder: slice.map(s => s.session.id),
    viewport,
    hasMotion: systems.some(s => s.state.model.hasMotion),
    isFallbackIdle: false,
    totalWorking,
    totalNeedsYou,
  }
}

export function stepLiveCosmos(
  cosmos: LiveCosmosState,
  dtSec: number,
  motion: NeuralMotion,
  hoverTarget: LiveTarget | null,
  selectedTarget: LiveTarget | null,
): void {
  const snap = motion === 'still'
  const lerp = snap ? 1 : Math.min(1, 1 - Math.exp(-9 * Math.max(0, dtSec)))
  const single = cosmos.systems.length === 1
  for (const sys of cosmos.systems) {
    const s = sys.state
    const dx = sys.targetCx - s.cx
    const dy = sys.targetCy - s.cy
    if (snap || Math.hypot(dx, dy) <= 0.5) {
      s.cx = sys.targetCx
      s.cy = sys.targetCy
    } else {
      s.cx += dx * lerp
      s.cy += dy * lerp
    }
    sys.labelY = single
      ? clamp(s.cy + s.ry + 18, 28, cosmos.viewport.height - 16)
      : clamp(s.cy + s.ry + 15, s.cy + s.model.shell.r + 14, cosmos.viewport.height - 18)
    const hId = hoverTarget?.sessionId === sys.sessionId ? hoverTarget.nodeId : null
    const sId = selectedTarget?.sessionId === sys.sessionId ? selectedTarget.nodeId : null
    stepNeuralSimulation(s, dtSec, motion, hId, sId)
  }
}

/** Paint ONE seamless nebula/starfield backdrop behind all active systems onto an OFFSCREEN canvas. */
export function paintLiveCosmosBackdrop(g: CanvasRenderingContext2D, cosmos: LiveCosmosState): void {
  const { width, height } = cosmos.viewport
  if (cosmos.systems.length === 1) {
    const s = cosmos.systems[0].state
    const brandCol = s.model.counts.needsYou > 0 ? NEURAL_PALETTE.ask : BRAND_META[s.model.leadBrand].primary
    paintNeuralBackdrop(g, width, height, s.cx, s.cy, s.model.shell.r, s.rx, s.ry, s.model.solo, s.model.hasSubLeads, s.narrow, brandCol)
    return
  }

  const M = Math.max(width, height)
  const bg = g.createLinearGradient(0, 0, 0, height)
  bg.addColorStop(0, NEURAL_PALETTE.bgTop)
  bg.addColorStop(0.55, NEURAL_PALETTE.bgMid)
  bg.addColorStop(1, NEURAL_PALETTE.bgBot)
  g.fillStyle = bg
  g.fillRect(0, 0, width, height)

  const step = 26
  for (let y = 18; y < height - 10; y += step) {
    for (let x = 18; x < width - 10; x += step) {
      g.fillStyle = rgba('#ebe0c6', 0.028)
      g.fillRect(x, y, 1, 1)
    }
  }

  // Overlapping soft ambient nebula halos per working system (tinted by Lead brand)
  for (const sys of cosmos.systems) {
    const { cx, cy, model, rx, ry, narrow } = sys.state
    const ask = model.counts.needsYou > 0
    const haloCol = ask ? NEURAL_PALETTE.ask : BRAND_META[model.leadBrand].primary
    const rad = Math.max(sys.budget * 1.35, 95)
    const neb = g.createRadialGradient(cx, cy, 4, cx, cy, rad)
    neb.addColorStop(0, rgba(haloCol, 0.09))
    neb.addColorStop(0.45, rgba(NEURAL_PALETTE.run, 0.032))
    neb.addColorStop(1, 'rgba(0,0,0,0)')
    g.fillStyle = neb
    g.beginPath()
    g.arc(cx, cy, rad, 0, TAU)
    g.fill()

    g.strokeStyle = rgba('#ebe0c6', 0.045)
    g.lineWidth = 0.75
    g.beginPath()
    g.arc(cx, cy, model.shell.r * 1.15, 0, TAU)
    g.stroke()

    if (!model.solo) {
      g.strokeStyle = rgba('#ebe0c6', 0.05)
      g.setLineDash([2, 5])
      g.beginPath()
      for (let i = 0; i <= 60; i++) {
        const [ox, oy] = orbitPoint(cx, cy, rx, ry, narrow, 0.97, (i / 60) * TAU)
        if (i === 0) g.moveTo(ox, oy)
        else g.lineTo(ox, oy)
      }
      g.closePath()
      g.stroke()
      g.setLineDash([])
    }
  }

  const vg = g.createRadialGradient(width / 2, height / 2, M * 0.28, width / 2, height / 2, M * 0.85)
  vg.addColorStop(0, 'rgba(0,0,0,0)')
  vg.addColorStop(1, 'rgba(4,5,4,0.52)')
  g.fillStyle = vg
  g.fillRect(0, 0, width, height)
}

export function renderLiveCosmosFrame(
  ctx: CanvasRenderingContext2D,
  cosmos: LiveCosmosState,
  time: number,
  motion: NeuralMotion,
  hoverTarget: LiveTarget | null,
  selectedTarget: LiveTarget | null,
  dpr: number,
): { sessionId: string; pill: PlacedPill }[] {
  const live = motion !== 'still'
  const T = live ? time : STILL_T
  const pills: { sessionId: string; pill: PlacedPill }[] = []

  // Connect adjacent active Leads ONLY when they belong to the same real workspace/project
  const bridges = liveCosmosBridges(cosmos)
  if (bridges.length > 0) {
    ctx.globalCompositeOperation = 'lighter'
    for (const [i, j] of bridges) {
      const a = cosmos.systems[i].state
      const b = cosmos.systems[j].state
      const dx = b.cx - a.cx, dy = b.cy - a.cy, len = Math.hypot(dx, dy) || 1
      const padA = a.model.shell.r * 1.05
      const padB = b.model.shell.r * 1.05
      if (len <= padA + padB) continue
      const ux = dx / len, uy = dy / len
      const x0 = a.cx + ux * padA, y0 = a.cy + uy * padA
      const x1 = b.cx - ux * padB, y1 = b.cy - uy * padB
      ctx.strokeStyle = NEURAL_PALETTE.call
      ctx.lineWidth = 0.75
      ctx.globalAlpha = 0.14
      ctx.setLineDash([2, 6])
      ctx.beginPath()
      ctx.moveTo(x0, y0)
      ctx.lineTo(x1, y1)
      ctx.stroke()
      ctx.setLineDash([])
      if (live) {
        const ph = ((T * 0.14 + i * 0.37) % 1 + 1) % 1
        blit(ctx, pinS(NEURAL_PALETTE.call, dpr), x0 + (x1 - x0) * ph, y0 + (y1 - y0) * ph, 8, 0.38)
      }
    }
  }

  const realProjects = new Set(
    cosmos.systems
      .map(s => s.project?.trim() ?? '')
      .filter(p => p.length > 0 && p.toLowerCase() !== 'no project'),
  )
  const multiProject = realProjects.size >= 2

  const focusSysId =
    (hoverTarget?.nodeId ? hoverTarget.sessionId : null) ??
    (selectedTarget?.nodeId ? selectedTarget.sessionId : null)

  for (const sys of cosmos.systems) {
    const sysDim = !focusSysId || focusSysId === sys.sessionId ? 1 : 0.42
    const hId = hoverTarget?.sessionId === sys.sessionId ? hoverTarget.nodeId : null
    const sId = selectedTarget?.sessionId === sys.sessionId ? selectedTarget.nodeId : null
    const sysPills = renderNeuralFrame(ctx, sys.state, time, motion, hId, sId, dpr, { sysDim })
    for (const pill of sysPills) pills.push({ sessionId: sys.sessionId, pill })

    if (cosmos.systems.length >= 2) {
      const maxLabelW = clamp(sys.budget * 1.85, 130, 260)
      const fTitle = `600 11px ${SANS}`
      const titleStr = fitText(sys.title, fTitle, maxLabelW)
      ctx.globalCompositeOperation = 'source-over'
      ctx.font = fTitle
      ctx.fillStyle = NEURAL_PALETTE.ivory
      ctx.globalAlpha = 0.92 * sysDim
      ctx.textAlign = 'center'
      ctx.textBaseline = 'alphabetic'
      ctx.fillText(titleStr, sys.state.cx, sys.labelY)

      const c = sys.state.model.counts
      const parts: string[] = []
      if (c.needsYou) parts.push(`▲ ${c.needsYou} needs you`)
      if (c.working) parts.push(`${c.working} working`)
      else if (sys.state.model.leadActive) parts.push(sys.state.model.lead.status === 'thinking' ? 'lead thinking' : 'lead working')
      if (c.returning) parts.push(`${c.returning} ret`)
      if (c.failed) parts.push(`${c.failed} fail`)
      if (c.settled) parts.push(`${c.settled} done`)
      const statusSummary = parts.length ? parts.join(' · ') : 'idle'
      const hasProj = Boolean(sys.project && sys.project.toLowerCase() !== 'no project')
      const sub = multiProject && hasProj ? `${sys.project} · ${statusSummary}` : statusSummary
      ctx.font = `600 9px ${MONO}`
      ctx.fillStyle = c.needsYou > 0
        ? NEURAL_PALETTE.ask
        : c.working > 0 || sys.state.model.leadActive
        ? NEURAL_PALETTE.run
        : NEURAL_PALETTE.muted
      ctx.globalAlpha = 0.85 * sysDim
      ctx.fillText(fitText(sub, ctx.font, maxLabelW), sys.state.cx, sys.labelY + 11)
    }
  }

  ctx.globalAlpha = 1
  ctx.textAlign = 'left'
  return pills
}

export function hitLiveCosmos(
  cosmos: LiveCosmosState,
  x: number,
  y: number,
  pills: readonly { sessionId: string; pill: PlacedPill }[],
): LiveTarget | null {
  for (const sys of cosmos.systems) {
    const sysPills = pills.filter(p => p.sessionId === sys.sessionId).map(p => p.pill)
    const nodeId = hitNeuralNode(sys.state, x, y, sysPills)
    if (nodeId) return { sessionId: sys.sessionId, nodeId }
  }
  for (const sys of cosmos.systems) {
    const s = sys.state
    const nx = (x - s.cx) / Math.max(1, s.rx + 16)
    const ny = (y - s.cy) / Math.max(1, s.ry + 28)
    if (nx * nx + ny * ny <= 1) return { sessionId: sys.sessionId, nodeId: null }
  }
  return null
}

export function clearNeuralSpriteCaches(): void {
  spriteCache.clear()
  labelSpriteCache.clear()
  measureCtx = null
}

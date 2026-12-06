import { isWorking } from '@/lib/team-model'
import type { OrbGraphAgent, OrbGraphCrossLink } from '@/lib/orb-model'
import type { TeamAgentStatus } from '@/lib/team-types'
import {
  BRAND_META,
  MONO,
  NEURAL_PALETTE,
  SANS,
  STILL_T,
  TAU,
  clamp,
  easeIO,
  hash01,
  isAskStatus,
  mixHex,
  neuralStatusText,
  orbitPoint3D,
  prng,
  resolveBrand,
  rgba,
  statusColor,
  type LeadTransition,
  type NeuralBrand,
  type NeuralNode,
  type NeuralStatus,
} from '../agent-visualizer/canvas/neural-shell/types'
import { ORB_SPARK_COLORS } from './orb-pedestal'
import { blit, fitText, glowS, measure, offscreenSprite, pinS, rayS, roundRectPath } from '../agent-visualizer/canvas/neural-shell/sprites'
import { drawBrandLeadMark, drawBrandNodeGlyph, drawLatticeShard, drawLeadBurst, drawPinLockReticle } from '../agent-visualizer/canvas/neural-shell/renderer'

export interface OrbLeadBurst {
  leadId: string
  effect: LeadTransition
  x?: number
  y?: number
}

export interface OrbWorkerBurst {
  workerId: string
  parentId: string | null
  kind: 'spawn' | 'settle' | 'fail'
  p: number
  color: string
  accent: string
  fromX: number
  fromY: number
  toX: number
  toY: number
}

const TEAM_COLORS = ['#79bbff', '#ffc477', '#73e7ca', '#c8adff', '#f6a3bd', '#d4e991']
const STANDBY_PRIMARY = '#9cb4a8'
const STANDBY_SECONDARY = '#d4c9b2'
const STANDBY_ACCENT = '#7ea3b8'
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
export const ORB_RADIUS = 110
const SHELL_R = 68
/** Shell vertices swell in latitude bands: bass at the bottom (uy=+1), treble at the top (uy=-1). */
export function orbResonance(uy: number, bands: readonly number[] | null): number {
  if (!bands || !bands.length) return 0
  if (bands.length === 1) return clamp(bands[0] ?? 0, 0, 1)
  const pos = (1 - clamp((uy + 1) * 0.5, 0, 1)) * (bands.length - 1)
  const lo = Math.floor(pos)
  const hi = Math.min(bands.length - 1, lo + 1)
  const frac = pos - lo
  return clamp((bands[lo] ?? 0) * (1 - frac) + (bands[hi] ?? 0) * frac, 0, 1)
}
const ORBIT_RX = 95
const ORBIT_RY = 88

function mapOrbStatus(status: TeamAgentStatus, isLead: boolean): NeuralStatus {
  if (status === 'waiting_approval' || status === 'waiting_input') return status
  if (status === 'running' || status === 'thinking' || status === 'background') return status
  if (status === 'failed') return 'failed'
  if (status === 'cancelled') return 'cancelled'
  if (isLead) return status === 'idle' || status === 'done' ? 'idle' : 'running'
  if (status === 'done') return 'received'
  return 'idle'
}

export interface OrbPoint {
  agent: OrbGraphAgent
  kind: 'core' | 'orbit' | 'shell'
  decorative?: boolean
  order: number
  brand: NeuralBrand
  neuralStatus: NeuralStatus
  working: boolean
  urgent: boolean
  orbitLive: boolean
  teamColor: string
  statusColor: string
  brandColor: string
  radius: number
  phase: number
  // 3D base coordinates for core Leads & geodesic shell vertices
  ux: number
  uy: number
  uz: number
  driftSpd: number
  driftAmp: number
  // 3D multi-axis orbital parameters for outer swarm
  baseAng: number
  curAng: number
  orbitF: number
  orbitIncX: number
  orbitIncY: number
  orbitDir: -1 | 1
  orbitVel: number
  wobblePh: number
  // Rest coordinates & projected live coordinates
  homeX: number
  homeY: number
  homeZ: number
  homeScale: number
  x: number
  y: number
  z: number
  orbitScale: number
  // Pinned pulled-out sub-agent state
  pinnedBy?: OrbPoint | null
  pinnedOriginLead?: OrbPoint | null
  pinnedFromOriginX?: number
  pinnedFromOriginY?: number
  siphonRole?: 'dormant-origin' | 'active-caller' | null
  tw: number
  neuralNode: NeuralNode
}

export interface OrbLink {
  point: OrbPoint
  parent: OrbPoint
  side: -1 | 1
  bend: number
  period: number
  seed: number
}

export interface OrbShellEdge {
  a: OrbPoint
  b: OrbPoint
}

export interface OrbShellChord {
  a: OrbPoint
  b: OrbPoint
  spd: number
  ph: number
  col: string
}

export interface OrbMote {
  tiltX: number
  tiltY: number
  tiltZ: number
  spd: number
  ph: number
  rF: number
  col: string
}

export interface OrbCrossEdge {
  from: OrbPoint
  to: OrbPoint
  kind: OrbGraphCrossLink['kind']
}

export interface OrbConstellationScene {
  points: OrbPoint[]
  links: OrbLink[]
  byId: Map<string, OrbPoint>
  core: OrbPoint[]
  movingWorkers: OrbPoint[]
  orbitWorkers: OrbPoint[]
  shellWorkers: OrbPoint[]
  decorVerts: OrbPoint[]
  shellEdges: OrbShellEdge[]
  shellSpokes: OrbPoint[]
  shellChords: OrbShellChord[]
  motes: OrbMote[]
  crossEdges: OrbCrossEdge[]
  hasWorking: boolean
  standby: boolean
}

function makeNeuralAdapter(
  agent: OrbGraphAgent,
  brand: NeuralBrand,
  neuralStatus: NeuralStatus,
  radius: number,
  phase: number,
  color: string,
  order: number,
): NeuralNode {
  return {
    id: agent.id,
    parentId: agent.parentId,
    role: agent.role,
    kind: agent.role === 'lead' ? 'lead' : 'worker',
    name: agent.name,
    runtime: agent.runtime,
    brand,
    model: agent.model,
    status: neuralStatus,
    act: null,
    actLabel: null,
    requestKind: agent.requestKind,
    tools: agent.toolCallCount,
    task: agent.task,
    delivery: null,
    order,
    kids: [],
    baseAng: phase,
    orbitF: 1,
    orbitIncX: 1,
    orbitIncY: 0,
    orbitDir: 1,
    orbitSpd: 1,
    orbitZ: 0,
    orbitScale: 1,
    wobbleAmp: 0,
    wobbleSpd: 0.5,
    wobblePh: phase,
    curAng: phase,
    x: 0,
    y: 0,
    r: radius,
    ux: 0,
    uy: 0,
    uz: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    z: 0,
    color,
    tw: 0,
    ph: phase,
  }
}

export function layoutOrbConstellation(
  agents: readonly OrbGraphAgent[],
  crossLinks: readonly OrbGraphCrossLink[] = [],
): OrbConstellationScene {
  const leads = agents.filter(agent => agent.role === 'lead')
  const byId = new Map<string, OrbPoint>()
  const teams = new Map<string, { lead: OrbGraphAgent; workers: OrbGraphAgent[]; color: string }>()

  for (const lead of leads) {
    if (!teams.has(lead.sessionId)) {
      teams.set(lead.sessionId, { lead, workers: [], color: TEAM_COLORS[teams.size % TEAM_COLORS.length] })
    }
  }

  const allWorkers: OrbGraphAgent[] = []
  for (const agent of agents) {
    if (agent.role === 'worker') {
      allWorkers.push(agent)
      teams.get(agent.sessionId)?.workers.push(agent)
    }
  }

  const coreCount = leads.length
  const coreRadius = coreCount <= 1 ? 0 : clamp(8 + Math.sqrt(coreCount) * 3.4, 11, 22)
  const leadScaleFactor = coreCount <= 1 ? 1 : clamp(0.88 / Math.pow(coreCount, 0.23), 0.42, 0.74)

  const core: OrbPoint[] = leads.map((lead, index) => {
    const isUrgent = lead.status === 'failed' || lead.status === 'waiting_approval' || lead.status === 'waiting_input'
    const working = isWorking(lead.status)
    const brand = resolveBrand(lead.runtime, lead.model)
    const nStatus = mapOrbStatus(lead.status, true)
    const teamColor = teams.get(lead.sessionId)?.color ?? TEAM_COLORS[index % TEAM_COLORS.length]
    const sColor = statusColor(nStatus)
    const bColor = BRAND_META[brand].primary
    const ph = index * GOLDEN_ANGLE + hash01(`${lead.id}cp`) * 0.4
    const ySphere = coreCount <= 1 ? 0 : (1 - (index / Math.max(1, coreCount - 1)) * 2) * 0.65
    const rSphere = coreCount <= 1 ? 0 : Math.sqrt(Math.max(0, 1 - ySphere * ySphere))
    const ux = rSphere * Math.cos(ph)
    const uy = coreCount <= 1 ? 0 : Math.sin(ph) * rSphere * 0.85
    const uz = ySphere
    const radius = (coreCount <= 1 ? 12 : clamp(18 / Math.sqrt(coreCount), 5.6, 9.2)) * (working || isUrgent ? 1.08 : 0.96)
    const node = makeNeuralAdapter(lead, brand, nStatus, radius, ph, bColor, index)
    const point: OrbPoint = {
      agent: lead,
      kind: 'core',
      order: index,
      brand,
      neuralStatus: nStatus,
      working,
      urgent: isUrgent,
      orbitLive: working,
      teamColor,
      statusColor: sColor,
      brandColor: bColor,
      radius,
      phase: ph,
      ux,
      uy,
      uz,
      driftSpd: 0.72 + (index % 5) * 0.14 + hash01(`${lead.id}ds`) * 0.25,
      driftAmp: coreCount <= 1 ? 2.2 : 2.6 + (index % 3) * 0.65,
      baseAng: ph,
      curAng: ph,
      orbitF: coreCount <= 1 ? 0 : coreRadius,
      orbitIncX: 0,
      orbitIncY: 0,
      orbitDir: index % 2 === 0 ? 1 : -1,
      orbitVel: 0,
      wobblePh: ph,
      homeX: 0,
      homeY: 0,
      homeZ: 0,
      homeScale: leadScaleFactor,
      x: 0,
      y: 0,
      z: 0,
      orbitScale: leadScaleFactor,
      tw: 0,
      neuralNode: node,
    }
    byId.set(lead.id, point)
    return point
  })

  // Partition sub-agents cleanly: only active, waiting, returning, cross-linked workers
  // (plus their active ancestor chain) fly 3D tilted orbits; failed/settled leaf workers fold onto the 3D Fibonacci Neural Shell
  const crossLinkedIds = new Set<string>()
  for (const cl of crossLinks) {
    crossLinkedIds.add(cl.fromId)
    crossLinkedIds.add(cl.toId)
  }

  const workerById = new Map(allWorkers.map(w => [w.id, w]))
  const isDirectActiveWorker = (w: OrbGraphAgent) =>
    isWorking(w.status)
    || w.status === 'waiting_approval'
    || w.status === 'waiting_input'
    || w.returning === true
    || crossLinkedIds.has(w.id)

  const orbitCandidateIds = new Set<string>()
  const markAncestors = (w: OrbGraphAgent) => {
    let cur: OrbGraphAgent | undefined = w
    while (cur && !orbitCandidateIds.has(cur.id)) {
      orbitCandidateIds.add(cur.id)
      cur = cur.parentId ? workerById.get(cur.parentId) : undefined
    }
  }
  for (const w of allWorkers) {
    if (isDirectActiveWorker(w)) markAncestors(w)
  }

  const workerRank = (w: OrbGraphAgent) => {
    if (w.status === 'waiting_approval' || w.status === 'waiting_input') return 6
    if (isWorking(w.status)) return 5
    if (w.returning === true) return 4
    if (crossLinkedIds.has(w.id)) return 2
    return 1
  }

  const rankedOrbitCandidates = allWorkers
    .filter(w => orbitCandidateIds.has(w.id))
    .sort((a, b) =>
      workerRank(b) - workerRank(a)
      || (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
      || a.id.localeCompare(b.id),
    )

  const orbitSet = new Set<string>(rankedOrbitCandidates.slice(0, 22).map(w => w.id))
  const standby = leads.length === 0 && allWorkers.length === 0

  const orbitWorkers: OrbPoint[] = []
  const shellWorkers: OrbPoint[] = []
  const orbitInput = allWorkers.filter(w => orbitSet.has(w.id))
  const shellInput = allWorkers.filter(w => !orbitSet.has(w.id))

  const wrapHalfPi = (a: number) => ((((a + Math.PI * 0.5) % Math.PI) + Math.PI) % Math.PI) - Math.PI * 0.5
  const orbYaw = hash01(`${core[0]?.agent.id ?? 'orb'}:orbYaw`) * Math.PI
  const nOrb = orbitInput.length
  const orbitScaleBoost = clamp(1.15 - orbitInput.length * 0.015, 0.72, 1.05)
  orbitInput.forEach((worker, idx) => {
    const isUrgent = worker.status === 'failed' || worker.status === 'waiting_approval' || worker.status === 'waiting_input'
    const working = isWorking(worker.status)
    const brand = resolveBrand(worker.runtime, worker.model)
    const nStatus = mapOrbStatus(worker.status, false)
    const teamColor = teams.get(worker.sessionId)?.color ?? TEAM_COLORS[idx % TEAM_COLORS.length]
    const sColor = statusColor(nStatus)
    const bColor = BRAND_META[brand].primary
    let orbitIncX: number
    let orbitIncY: number
    let orbitF: number
    let orbitDir: -1 | 1
    if (nOrb <= 1) {
      const sgn = hash01(`${worker.id}os`) >= 0.5 ? 1 : -1
      orbitIncX = sgn * (0.94 + hash01(`${worker.id}ox`) * 0.42)
      orbitIncY = wrapHalfPi(orbYaw + (hash01(`${worker.id}oy`) - 0.5) * Math.PI)
      orbitF = 0.9 + hash01(`${worker.id}of`) * 0.1
      orbitDir = (hash01(`${worker.id}od`) >= 0.5 ? 1 : -1) as -1 | 1
    } else if (nOrb === 2) {
      orbitIncX = idx === 0 ? 0.92 + hash01(`${worker.id}ox`) * 0.12 : -(1.22 + hash01(`${worker.id}ox`) * 0.14)
      orbitIncY = wrapHalfPi(orbYaw + idx * (Math.PI * 0.5) + (hash01(`${worker.id}oy`) - 0.5) * 0.24)
      orbitF = (idx === 0 ? 0.82 : 1.02) + (hash01(`${worker.id}of`) - 0.5) * 0.03
      orbitDir = (idx === 0 ? 1 : -1) as -1 | 1
    } else {
      const sgn = idx % 2 === 0 ? 1 : -1
      const jitterSpan = Math.min(0.22, (Math.PI / nOrb) * 0.35)
      const band = ((idx * 2) % nOrb) / Math.max(1, nOrb - 1)
      orbitIncX = sgn * (0.92 + (idx % 3) * 0.16 + hash01(`${worker.id}ox`) * 0.1)
      orbitIncY = wrapHalfPi(orbYaw + (idx / nOrb) * Math.PI + (hash01(`${worker.id}oy`) - 0.5) * jitterSpan)
      orbitF = 0.8 + band * 0.26 + (hash01(`${worker.id}of`) - 0.5) * 0.03
      orbitDir = sgn as -1 | 1
    }

    // Pick rest angle cleanly outside the center core aperture so sub-agents never obscure Leads at rest
    let baseAng = (idx * GOLDEN_ANGLE) % TAU
    let bestAng = baseAng
    let bestDist = -1
    for (let step = 0; step < 16; step++) {
      const candAng = baseAng + (step * TAU) / 16
      const [rx0, ry0] = orbitPoint3D(0, 0, ORBIT_RX, ORBIT_RY, false, orbitF, orbitIncX, orbitIncY, candAng)
      const radial = Math.hypot(rx0, ry0)
      if (radial > bestDist) {
        bestDist = radial
        bestAng = candAng
      }
      if (radial >= coreRadius + 32) {
        bestAng = candAng
        break
      }
    }
    baseAng = bestAng

    const radius = (isUrgent ? 6.4 : working ? 5.6 : 4.8) * orbitScaleBoost
    const node = makeNeuralAdapter(worker, brand, nStatus, radius, baseAng, sColor, idx)
    const point: OrbPoint = {
      agent: worker,
      kind: 'orbit',
      order: idx,
      brand,
      neuralStatus: nStatus,
      working,
      urgent: isUrgent,
      orbitLive: working,
      teamColor,
      statusColor: sColor,
      brandColor: bColor,
      radius,
      phase: baseAng,
      ux: 0,
      uy: 0,
      uz: 0,
      driftSpd: 0,
      driftAmp: 0,
      baseAng,
      curAng: baseAng,
      orbitF,
      orbitIncX,
      orbitIncY,
      orbitDir,
      orbitVel: working ? 0.52 + hash01(`${worker.id}ov`) * 0.34 : 0.24 + hash01(`${worker.id}ov`) * 0.14,
      wobblePh: hash01(`${worker.id}wp`) * TAU,
      homeX: 0,
      homeY: 0,
      homeZ: 0,
      homeScale: 1,
      x: 0,
      y: 0,
      z: 0,
      orbitScale: 1,
      tw: 0,
      neuralNode: node,
    }
    byId.set(worker.id, point)
    orbitWorkers.push(point)
  })

  // Sort shell workers by session & order so each team's shell nodes naturally weave into a unified multi-brand 3D web
  const shellTotal = shellInput.length
  const workerSizeScale = clamp(Math.sqrt(90 / Math.max(1, shellTotal)), 0.72, 1.05)
  shellInput.forEach((worker, idx) => {
    const isUrgent = worker.status === 'failed' || worker.status === 'waiting_approval' || worker.status === 'waiting_input'
    const working = isWorking(worker.status)
    const brand = resolveBrand(worker.runtime, worker.model)
    const nStatus = mapOrbStatus(worker.status, false)
    const teamColor = teams.get(worker.sessionId)?.color ?? TEAM_COLORS[idx % TEAM_COLORS.length]
    const sColor = statusColor(nStatus)
    const bColor = BRAND_META[brand].primary
    const ph = idx * GOLDEN_ANGLE
    // Full-volume 3D Fibonacci sphere (skipping only a narrow 20-deg polar keyhole so inner Leads remain clear & clickable)
    const rawZ = shellTotal <= 1 ? 0.34 : 1 - (idx / (shellTotal - 1)) * 2
    const zUnit = clamp(rawZ, -0.88, 0.88)
    const rRing = Math.sqrt(Math.max(0, 1 - zUnit * zUnit))
    const amp = 0.78 + hash01(`${worker.id}sa`) * 0.26
    const ux = Math.cos(ph) * rRing * amp
    const uy = Math.sin(ph) * rRing * amp
    const uz = zUnit * amp
    const radius = (isUrgent ? 3.8 : 2.8) * workerSizeScale
    const node = makeNeuralAdapter(worker, brand, nStatus, radius, ph, bColor, idx)
    const point: OrbPoint = {
      agent: worker,
      kind: 'shell',
      order: idx,
      brand,
      neuralStatus: nStatus,
      working,
      urgent: isUrgent,
      orbitLive: false,
      teamColor,
      statusColor: sColor,
      brandColor: bColor,
      radius,
      phase: ph,
      ux,
      uy,
      uz,
      driftSpd: 0,
      driftAmp: 0,
      baseAng: ph,
      curAng: ph,
      orbitF: 1,
      orbitIncX: 0,
      orbitIncY: 0,
      orbitDir: 1,
      orbitVel: 0,
      wobblePh: ph,
      homeX: 0,
      homeY: 0,
      homeZ: 0,
      homeScale: 1,
      x: 0,
      y: 0,
      z: 0,
      orbitScale: 1,
      tw: isUrgent ? 1.8 : hash01(`${worker.id}tw`) < 0.38 ? 1.1 + hash01(`${worker.id}tv`) * 1.3 : 0,
      neuralNode: node,
    }
    byId.set(worker.id, point)
    shellWorkers.push(point)
  })

  // Decorative geodesic shell: Standby Dormant Resonance Sphere or active solo Lead dome
  const decorVerts: OrbPoint[] = []
  if (standby || allWorkers.length === 0) {
    const primaryBrand = core[0]?.brand ?? 'generic'
    const decorCount = standby ? 24 : 22
    const standbyColors = [STANDBY_PRIMARY, STANDBY_SECONDARY, STANDBY_ACCENT] as const
    for (let i = 0; i < decorCount; i++) {
      const ph = i * GOLDEN_ANGLE
      const zUnit = standby
        ? clamp(1 - (i / (decorCount - 1)) * 2, -0.82, 0.82)
        : (1 - (i / (decorCount - 1)) * 2) * 0.60
      const rRing = Math.sqrt(Math.max(0, 1 - zUnit * zUnit))
      const fakeAgent: OrbGraphAgent = {
        id: standby ? `_orb_standby_${i}` : `_orb_decor_${i}`,
        parentId: null,
        role: 'worker',
        name: '',
        runtime: null,
        model: null,
        status: 'done',
        task: null,
        activities: [],
        requestKind: null,
        context: null,
        toolCallCount: 0,
        hasThread: false,
        startedAt: null,
        completedAt: null,
        updatedAt: null,
        sessionId: '',
        teamTitle: '',
      }
      const col = standby
        ? standbyColors[i % 3]
        : i % 3 === 0 ? BRAND_META[primaryBrand].primary : i % 3 === 1 ? BRAND_META[primaryBrand].secondary : NEURAL_PALETTE.run
      const node = makeNeuralAdapter(fakeAgent, standby ? 'generic' : primaryBrand, 'received', standby ? 2.1 : 2.4, ph, col, i)
      node.decorative = true
      const radFactor = standby ? 0.94 : 0.96
      decorVerts.push({
        agent: fakeAgent,
        kind: 'shell',
        decorative: true,
        order: i,
        brand: standby ? 'generic' : primaryBrand,
        neuralStatus: 'received',
        working: false,
        urgent: false,
        orbitLive: false,
        teamColor: col,
        statusColor: col,
        brandColor: col,
        radius: standby ? 2.1 : 2.4,
        phase: ph,
        ux: Math.cos(ph) * rRing * radFactor,
        uy: Math.sin(ph) * rRing * radFactor,
        uz: zUnit * radFactor,
        driftSpd: 0,
        driftAmp: 0,
        baseAng: ph,
        curAng: ph,
        orbitF: 1,
        orbitIncX: 0,
        orbitIncY: 0,
        orbitDir: 1,
        orbitVel: 0,
        wobblePh: ph,
        homeX: 0,
        homeY: 0,
        homeZ: 0,
        homeScale: 1,
        x: 0,
        y: 0,
        z: 0,
        orbitScale: 1,
        tw: standby ? 0.75 + (i % 4) * 0.25 : 1.0 + (i % 4) * 0.35,
        neuralNode: node,
      })
    }
  }

  const activeMeshVerts = shellWorkers.length ? shellWorkers : decorVerts
  const meshCap = Math.min(activeMeshVerts.length, 115)
  const meshSample: OrbPoint[] = []
  if (activeMeshVerts.length <= meshCap) {
    meshSample.push(...activeMeshVerts)
  } else {
    const stride = activeMeshVerts.length / meshCap
    for (let i = 0; i < meshCap; i++) meshSample.push(activeMeshVerts[Math.floor(i * stride)])
  }

  const kNeighbors = meshSample.length > 26 ? 3 : 2
  const maxDist2 = Math.pow(meshSample.length > 26 ? 0.95 : 1.25, 2)
  const edgeKeys = new Set<string>()
  const shellEdges: OrbShellEdge[] = []
  for (let i = 0; i < meshSample.length; i++) {
    const a = meshSample[i]
    const cand: { j: number; d2: number }[] = []
    for (let j = 0; j < meshSample.length; j++) {
      if (i === j) continue
      const b = meshSample[j]
      const dx = a.ux - b.ux, dy = a.uy - b.uy, dz = a.uz - b.uz
      const d2 = dx * dx + dy * dy + dz * dz
      if (d2 <= maxDist2) cand.push({ j, d2 })
    }
    cand.sort((u, v) => u.d2 - v.d2)
    for (let m = 0; m < Math.min(kNeighbors, cand.length); m++) {
      const j = cand[m].j
      const key = i < j ? `${i}-${j}` : `${j}-${i}`
      if (edgeKeys.has(key)) continue
      edgeKeys.add(key)
      shellEdges.push({ a: meshSample[i], b: meshSample[j] })
    }
  }

  const spokeStride = Math.max(1, Math.floor(meshSample.length / 26))
  const shellSpokes: OrbPoint[] = []
  if (!standby) {
    for (let i = 0; i < meshSample.length; i += spokeStride) shellSpokes.push(meshSample[i])
  }

  const shellChords: OrbShellChord[] = []
  if (!standby && meshSample.length >= 4) {
    const chordCount = Math.min(14, Math.max(6, Math.floor(meshSample.length * 0.45)))
    for (let k = 0; k < chordCount; k++) {
      const i = Math.floor((k * meshSample.length) / chordCount)
      const j = (i + Math.max(2, Math.floor(meshSample.length * 0.43))) % meshSample.length
      if (i === j) continue
      const a = meshSample[i], b = meshSample[j]
      const seed = `${a.agent.id}-${b.agent.id}`
      shellChords.push({
        a,
        b,
        spd: 2.0 + hash01(`${seed}cs`) * 2.8,
        ph: hash01(`${seed}cp`) * TAU,
        col: a.urgent || b.urgent ? NEURAL_PALETTE.fail : b.brandColor,
      })
    }
  }

  const moteRand = prng(Math.max(1, Math.floor(hash01(core[0]?.agent.id ?? (standby ? 'standby-orb' : 'orb')) * 999983)))
  const motes: OrbMote[] = standby
    ? Array.from({ length: 6 }, (_, idx) => ({
        tiltX: (moteRand() - 0.5) * 2.0,
        tiltY: (moteRand() - 0.5) * 2.0,
        tiltZ: (moteRand() - 0.5) * 2.0,
        spd: (idx % 2 === 0 ? 1 : -1) * (0.32 + moteRand() * 0.26),
        ph: moteRand() * TAU,
        rF: 0.90 + moteRand() * 0.18,
        col: idx % 2 === 0 ? STANDBY_PRIMARY : STANDBY_SECONDARY,
      }))
    : Array.from({ length: 14 }, (_, idx) => ({
        tiltX: (moteRand() - 0.5) * 2.4,
        tiltY: (moteRand() - 0.5) * 2.4,
        tiltZ: (moteRand() - 0.5) * 2.4,
        spd: (idx % 2 === 0 ? 1 : -1) * (1.35 + moteRand() * 1.6),
        ph: moteRand() * TAU,
        rF: 0.88 + moteRand() * 0.28,
        col: idx % 4 === 0 ? NEURAL_PALETTE.lead : idx % 3 === 0 ? NEURAL_PALETTE.think : NEURAL_PALETTE.run,
      }))

  const realWorkers = [...orbitWorkers, ...shellWorkers]
  const points = [...shellWorkers, ...orbitWorkers, ...core]
  const links: OrbLink[] = []
  for (const point of realWorkers) {
    const parent = point.agent.parentId ? byId.get(point.agent.parentId) : undefined
    if (parent) {
      links.push({
        point,
        parent,
        side: hash01(`${point.agent.id}ls`) < 0.5 ? -1 : 1,
        bend: 0.14 + hash01(`${point.agent.id}lb`) * 0.14,
        period: 1.9 + hash01(`${point.agent.id}lp`) * 0.9,
        seed: hash01(`${point.agent.id}lph`),
      })
    }
  }

  const resolvedCross: OrbCrossEdge[] = []
  for (const cl of crossLinks) {
    const from = byId.get(cl.fromId)
    const to = byId.get(cl.toId)
    if (from && to && from !== to) {
      resolvedCross.push({ from, to, kind: cl.kind })
    }
  }

  // Pin borrowed sub-agents pulled out toward the borrowing New Lead without moving or orbiting Leads.
  const leadBySession = new Map<string, OrbPoint>()
  for (const c of core) leadBySession.set(c.agent.sessionId, c)
  const pinnedWorkerIds = new Set<string>()
  for (const edge of resolvedCross) {
    const fromLead = leadBySession.get(edge.from.agent.sessionId)
    const toLead = leadBySession.get(edge.to.agent.sessionId)
    if (!fromLead || !toLead || fromLead.agent.sessionId === toLead.agent.sessionId) continue
    if (edge.to.kind !== 'core') {
      edge.to.pinnedBy = fromLead
      edge.to.pinnedOriginLead = toLead
      pinnedWorkerIds.add(edge.to.agent.id)
      fromLead.siphonRole = 'active-caller'
      if (!toLead.working && !toLead.urgent && !toLead.siphonRole) toLead.siphonRole = 'dormant-origin'
    } else if (edge.from.kind !== 'core') {
      edge.from.pinnedBy = toLead
      edge.from.pinnedOriginLead = fromLead
      pinnedWorkerIds.add(edge.from.agent.id)
      toLead.siphonRole = 'active-caller'
      if (!fromLead.working && !fromLead.urgent && !fromLead.siphonRole) fromLead.siphonRole = 'dormant-origin'
    } else if (edge.kind !== 'read') {
      fromLead.siphonRole = 'active-caller'
      if (!toLead.working && !toLead.urgent && !toLead.siphonRole) toLead.siphonRole = 'dormant-origin'
    }
  }
  const originWorkingUnpinned = new Set<string>()
  for (const w of [...orbitWorkers, ...shellWorkers]) {
    if (w.working && !pinnedWorkerIds.has(w.agent.id)) originWorkingUnpinned.add(w.agent.sessionId)
  }
  for (const c of core) {
    if (c.siphonRole === 'dormant-origin' && originWorkingUnpinned.has(c.agent.sessionId)) {
      c.siphonRole = null
    }
  }

  const movingWorkers = realWorkers.filter(point => point.working)
  const hasWorking = movingWorkers.length > 0 || core.some(point => point.working)

  const scene: OrbConstellationScene = {
    points,
    links,
    byId,
    core,
    movingWorkers,
    orbitWorkers,
    shellWorkers,
    decorVerts,
    shellEdges,
    shellSpokes,
    shellChords,
    motes,
    crossEdges: resolvedCross,
    hasWorking,
    standby,
  }

  // Capture deterministic 3D rest snapshot into (homeX, homeY, homeZ, homeScale)
  projectScene(scene, STILL_T, false, 0, 0)
  for (const pt of [...scene.points, ...scene.decorVerts]) {
    pt.homeX = pt.x
    pt.homeY = pt.y
    pt.homeZ = pt.z
    pt.homeScale = pt.orbitScale
  }

  return scene
}

function projectScene(
  scene: OrbConstellationScene,
  T: number,
  live: boolean,
  viewTiltX: number,
  viewTiltY: number,
  audioBands: readonly number[] | null = null,
): void {
  const coreCount = scene.core.length
  const coreR = coreCount <= 1 ? 0 : clamp(8 + Math.sqrt(coreCount) * 3.4, 11, 22)
  const cRy = (live ? T * 0.18 : 0.25) + viewTiltY
  const cRx = 0.22 + viewTiltX
  const cosCY = Math.cos(cRy), sinCY = Math.sin(cRy)
  const cosCX = Math.cos(cRx), sinCX = Math.sin(cRx)

  for (const p of scene.core) {
    const x1 = p.ux * coreR * cosCY + p.uz * coreR * sinCY
    const z1 = -p.ux * coreR * sinCY + p.uz * coreR * cosCY
    const y2 = p.uy * coreR * cosCX - z1 * sinCX
    const z2 = p.uy * coreR * sinCX + z1 * cosCX
    const driftX = live ? Math.sin(T * p.driftSpd + p.phase) * p.driftAmp : 0
    const driftY = live ? Math.cos(T * p.driftSpd * 0.83 + p.phase * 1.4) * p.driftAmp * 0.82 : 0
    const driftZ = live ? Math.sin(T * p.driftSpd * 0.71 + p.phase * 0.7) * 0.28 : 0
    const nz = clamp(z2 / Math.max(1, Math.max(coreR, 18)) + driftZ, -1, 1)
    const persp = 1 / (1 - nz * 0.18)
    p.x = x1 * persp + driftX
    p.y = y2 * persp + driftY
    p.z = nz
    p.orbitScale = (coreCount <= 1 ? 1 : clamp(0.88 / Math.pow(coreCount, 0.23), 0.42, 0.74)) * (0.86 + ((nz + 1) * 0.5) * 0.28)
  }

  const ry = -(live ? T * (scene.standby ? 0.10 : 0.30) : STILL_T * 0.08) + viewTiltY
  const rx = (scene.standby ? 0.24 : 0.28) + (live ? Math.sin(T * (scene.standby ? 0.16 : 0.40)) * (scene.standby ? 0.10 : 0.20) : 0) + viewTiltX
  const rz = (scene.standby ? -0.10 : -0.15) + (live ? Math.cos(T * (scene.standby ? 0.12 : 0.29)) * (scene.standby ? 0.06 : 0.12) : 0)
  const cyR = Math.cos(ry), syR = Math.sin(ry)
  const cxR = Math.cos(rx), sxR = Math.sin(rx)
  const czR = Math.cos(rz), szR = Math.sin(rz)

  const projectShellVert = (v: OrbPoint) => {
    const wave = !live
      ? 1
      : scene.standby
      ? 1 + Math.sin(T * 0.75) * 0.024 + Math.sin(T * 1.1 + v.phase) * 0.012
      : 1 + Math.sin(T * (1.7 + (v.order % 5) * 0.42) + v.phase * 2.0) * 0.055 + Math.cos(T * 2.9 + v.ux * 4.2 + v.uy * 3.1) * 0.028
    const swell = wave * (1 + orbResonance(v.uy, audioBands) * 0.16)
    const vx = v.ux * SHELL_R * swell
    const vy = v.uy * SHELL_R * swell
    const vz = v.uz * SHELL_R * swell
    const x1 = vx * cyR + vz * syR
    const z1 = -vx * syR + vz * cyR
    const y2 = vy * cxR - z1 * sxR
    const z2 = vy * sxR + z1 * cxR
    const x3 = x1 * czR - y2 * szR
    const y3 = x1 * szR + y2 * czR
    const normZ = z2 / SHELL_R
    const persp = 1 / (1 - clamp(normZ, -1.2, 1.2) * 0.22)
    v.x = x3 * persp
    v.y = y3 * persp
    v.z = clamp(normZ, -1, 1)
    v.orbitScale = 0.72 + ((v.z + 1) * 0.5) * 0.44
  }
  for (const v of scene.shellWorkers) projectShellVert(v)
  for (const v of scene.decorVerts) projectShellVert(v)

  for (const p of scene.orbitWorkers) {
    const wobble = live ? Math.sin(T * 0.9 + p.wobblePh) * 0.05 : 0
    p.curAng = p.baseAng + (live ? T * p.orbitVel * p.orbitDir + wobble : 0)
    const effIncY = p.orbitIncY + (live ? Math.sin(T * 0.24 + p.phase) * 0.14 : 0)
    ;[p.x, p.y, p.z, p.orbitScale] = orbitPoint3D(0, 0, ORBIT_RX, ORBIT_RY, false, p.orbitF, p.orbitIncX, effIncY, p.curAng, viewTiltX, viewTiltY)
    p.neuralNode.x = p.x
    p.neuralNode.y = p.y
    p.neuralNode.orbitZ = p.z
    p.neuralNode.orbitScale = p.orbitScale
    p.neuralNode.curAng = p.curAng
  }

  // Pull borrowed sub-agents calmly to an outward Lagrange station with a rim-anchored Origin Anchor Port
  for (const p of [...scene.orbitWorkers, ...scene.shellWorkers]) {
    const host = p.pinnedBy
    if (!host) continue
    const baseAngle = Math.hypot(host.x, host.y) > 1.5
      ? Math.atan2(host.y, host.x) + (hash01(`${p.agent.id}la`) - 0.5) * 0.45
      : p.baseAng
    const floatAng = baseAngle + (live ? Math.sin(T * 1.15 + p.phase) * 0.14 : 0)
    const floatR = Math.max(46, Math.hypot(host.x, host.y) + 28) + (live ? Math.cos(T * 1.45 + p.phase) * 2.4 : 0)
    const pinX = Math.cos(floatAng) * floatR
    const pinY = Math.sin(floatAng) * floatR

    const originLead = p.pinnedOriginLead
    if (originLead) {
      const odx = pinX - originLead.x
      const ody = pinY - originLead.y
      const oDist = Math.hypot(odx, ody) || 1
      const portOffset = originLead.radius * originLead.orbitScale + 4
      p.pinnedFromOriginX = originLead.x + (odx / oDist) * portOffset
      p.pinnedFromOriginY = originLead.y + (ody / oDist) * portOffset
    } else {
      p.pinnedFromOriginX = undefined
      p.pinnedFromOriginY = undefined
    }

    p.x = pinX
    p.y = pinY
    p.z = Math.max(0.75, p.z)
    p.orbitScale = Math.max(p.orbitScale, 1.12)
    p.neuralNode.x = p.x
    p.neuralNode.y = p.y
    p.neuralNode.orbitZ = p.z
    p.neuralNode.orbitScale = p.orbitScale
  }
}

export function stepOrbConstellation(
  scene: OrbConstellationScene,
  time: number | null,
  viewTiltX = 0,
  viewTiltY = 0,
  audioBands: readonly number[] | null = null,
): void {
  if (time === null) {
    for (const pt of [...scene.points, ...scene.decorVerts]) {
      pt.x = pt.homeX
      pt.y = pt.homeY
      pt.z = pt.homeZ
      pt.orbitScale = pt.homeScale
      pt.curAng = pt.baseAng
      pt.neuralNode.x = pt.homeX
      pt.neuralNode.y = pt.homeY
      pt.neuralNode.orbitZ = pt.homeZ
      pt.neuralNode.orbitScale = pt.homeScale
      pt.neuralNode.curAng = pt.baseAng
    }
    return
  }
  projectScene(scene, time, true, viewTiltX, viewTiltY, audioBands)
}

function projectMote(m: OrbMote, ang: number): [number, number, number] {
  const rad = SHELL_R * m.rF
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
  const normZ = z2 / SHELL_R
  const persp = 1 / (1 - clamp(normZ, -1.2, 1.2) * 0.22)
  return [x3 * persp, y3 * persp, clamp(normZ, -1, 1)]
}

function drawOrbOrbitalTracks(
  ctx: CanvasRenderingContext2D,
  scene: OrbConstellationScene,
  T: number,
  live: boolean,
  baseAlpha: number,
  hemisphere: 'back' | 'front',
  viewTiltX: number,
  viewTiltY: number,
): void {
  if (!scene.orbitWorkers.length) return
  const isBack = hemisphere === 'back'
  ctx.globalCompositeOperation = 'lighter'
  ctx.lineWidth = isBack ? 0.62 : 1.0
  ctx.setLineDash(isBack ? [2, 5] : [])
  const stride = scene.orbitWorkers.length > 14 ? 2 : 1
  for (let w = 0; w < scene.orbitWorkers.length; w += stride) {
    const p = scene.orbitWorkers[w]
    if (p.pinnedBy) continue
    const col = p.brand !== 'generic' ? p.brandColor : p.teamColor
    const effIncY = p.orbitIncY + (live ? Math.sin(T * 0.24 + p.phase) * 0.14 : 0)
    ctx.strokeStyle = col
    ctx.globalAlpha = baseAlpha * (isBack ? 0.08 : 0.24) * (p.orbitLive ? 1 : 0.65)
    ctx.beginPath()
    let open = false
    for (let i = 0; i <= 36; i++) {
      const a = (i / 36) * TAU
      const [ox, oy, oz] = orbitPoint3D(0, 0, ORBIT_RX, ORBIT_RY, false, p.orbitF, p.orbitIncX, effIncY, a, viewTiltX, viewTiltY)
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

function quadBezierPoint(
  x0: number,
  y0: number,
  mx: number,
  my: number,
  x1: number,
  y1: number,
  t: number,
): [number, number] {
  const u = 1 - t
  return [u * u * x0 + 2 * u * t * mx + t * t * x1, u * u * y0 + 2 * u * t * my + t * t * y1]
}

function drawOrbLinkStreak(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  mx: number,
  my: number,
  x1: number,
  y1: number,
  tEnd: number,
  dir: -1 | 1,
  color: string,
  span: number,
  widthScale: number,
  alpha: number,
  dpr: number,
): void {
  const segs = 6
  const pts: [number, number][] = []
  for (let i = 0; i <= segs; i++) {
    pts.push(quadBezierPoint(x0, y0, mx, my, x1, y1, clamp(tEnd - dir * span * (i / segs), 0, 1)))
  }
  ctx.lineCap = 'round'
  for (let i = 0; i < segs; i++) {
    const fade = 1 - i / segs
    ctx.strokeStyle = color
    ctx.globalAlpha = clamp(alpha * fade * fade * 0.78, 0, 1)
    ctx.lineWidth = (2.0 * fade + 0.45) * widthScale
    ctx.beginPath()
    ctx.moveTo(pts[i][0], pts[i][1])
    ctx.lineTo(pts[i + 1][0], pts[i + 1][1])
    ctx.stroke()
  }
  blit(ctx, pinS(color, dpr), pts[0][0], pts[0][1], 10.5 * widthScale, clamp(alpha, 0, 1))
}

function drawOrbOuterPass(
  ctx: CanvasRenderingContext2D,
  scene: OrbConstellationScene,
  T: number,
  live: boolean,
  focus: OrbPoint | undefined,
  baseAlpha: number,
  dpr: number,
  hemisphere: 'back' | 'front',
  viewTiltX: number,
  viewTiltY: number,
): void {
  const isBack = hemisphere === 'back'
  ctx.globalCompositeOperation = 'lighter'

  // Delegation links between parent (Lead or sub-lead) and outer orbiting workers
  for (const { point, parent, side, bend, period, seed } of scene.links) {
    if (point.kind !== 'orbit') continue
    if (isBack ? point.z >= 0 : point.z < 0) continue
    const sameTeam = !focus || focus.agent.sessionId === point.agent.sessionId
    const direct = focus === point || focus === parent
    const linkDim = direct ? 1.25 : sameTeam ? (focus ? 0.85 : point.orbitLive ? 0.62 : 0.30) : 0.14
    const depthFade = 0.36 + ((point.z + 1) * 0.5) * 0.64
    const dx = point.x - parent.x, dy = point.y - parent.y
    const len = Math.hypot(dx, dy) || 1
    const nx = (-dy / len) * side, ny = (dx / len) * side
    const sway = live ? Math.sin(T * 0.35 + seed * 8) * 0.036 : 0
    const effBend = bend + sway
    const mx = (parent.x + point.x) * 0.5 + nx * effBend * len
    const my = (parent.y + point.y) * 0.5 + ny * effBend * len
    const col = direct ? mixHex(point.statusColor, '#ffffff', 0.35) : point.urgent || point.orbitLive ? point.statusColor : point.teamColor

    ctx.strokeStyle = col
    ctx.lineWidth = direct ? 1.4 : isBack ? 0.75 : 1.05
    ctx.globalAlpha = baseAlpha * clamp((isBack ? 0.30 : 0.48) * linkDim * depthFade, 0, 1)
    if (point.neuralStatus === 'thinking' || isAskStatus(point.neuralStatus)) ctx.setLineDash([3, 3])
    else if (!point.orbitLive && !direct) ctx.setLineDash([2, 4])
    ctx.beginPath()
    ctx.moveTo(parent.x, parent.y)
    ctx.quadraticCurveTo(mx, my, point.x, point.y)
    ctx.stroke()
    ctx.setLineDash([])

    // Harmonic companion filament matching Graph's layered energy curve
    const harm = live && point.orbitLive ? Math.sin(T * 4.2 + seed * 12) * 3.6 : 0
    const m2x = (parent.x + point.x) * 0.5 + nx * (effBend * len * 0.55 + harm)
    const m2y = (parent.y + point.y) * 0.5 + ny * (effBend * len * 0.55 + harm)
    ctx.strokeStyle = point.brand !== 'generic' && point.orbitLive ? mixHex(col, point.brandColor, 0.45) : col
    ctx.globalAlpha = baseAlpha * clamp((harm ? 0.26 : 0.14) * linkDim * depthFade, 0, 1)
    ctx.lineWidth = harm ? 0.72 : 0.5
    ctx.beginPath()
    ctx.moveTo(parent.x, parent.y)
    ctx.quadraticCurveTo(m2x, m2y, point.x, point.y)
    ctx.stroke()

    if (live && (point.orbitLive || direct)) {
      const ph = ((T / period + seed) % 1 + 1) % 1
      const linkAmp = baseAlpha * clamp(linkDim * depthFade * 1.1, 0, 1)
      const streakScale = (direct ? 1.2 : 0.92) * point.orbitScale
      if (point.neuralStatus === 'sent') {
        for (let i = 0; i < 2; i++) {
          const tEnd = 1 - ((ph + i * 0.5) % 1)
          drawOrbLinkStreak(ctx, parent.x, parent.y, mx, my, point.x, point.y, tEnd, -1, col, 0.12, streakScale * 0.9, linkAmp, dpr)
        }
      } else if (point.neuralStatus === 'thinking') {
        if (ph < 0.48) {
          drawOrbLinkStreak(ctx, parent.x, parent.y, mx, my, point.x, point.y, easeIO(ph / 0.48), 1, NEURAL_PALETTE.call, 0.10, streakScale * 0.85, linkAmp * 0.65, dpr)
        }
        const back = (ph + 0.5) % 1
        drawOrbLinkStreak(ctx, parent.x, parent.y, mx, my, point.x, point.y, 1 - back, -1, NEURAL_PALETTE.think, 0.10, streakScale * 0.8, linkAmp * 0.65, dpr)
        if (ph >= 0.48 && ph < 0.68) {
          const q = (ph - 0.48) / 0.2
          ctx.globalAlpha = clamp(0.24 * Math.pow(1 - q, 1.6) * linkAmp, 0, 1)
          ctx.strokeStyle = NEURAL_PALETTE.think
          ctx.lineWidth = 0.85
          ctx.beginPath()
          ctx.arc(point.x, point.y, point.radius * point.orbitScale + 1.5 + q * 8, 0, TAU)
          ctx.stroke()
        }
      } else {
        if (ph < 0.46) {
          drawOrbLinkStreak(ctx, parent.x, parent.y, mx, my, point.x, point.y, easeIO(ph / 0.46), 1, NEURAL_PALETTE.call, 0.11, streakScale * 0.85, linkAmp * 0.72, dpr)
        }
        const s1 = (ph + 0.1) % 1
        drawOrbLinkStreak(ctx, parent.x, parent.y, mx, my, point.x, point.y, 1 - s1, -1, col, 0.15, streakScale, linkAmp, dpr)
        if (ph >= 0.44 && ph < 0.60) {
          const q = (ph - 0.44) / 0.16
          ctx.globalAlpha = clamp(0.26 * Math.pow(1 - q, 1.6) * linkAmp, 0, 1)
          ctx.strokeStyle = NEURAL_PALETTE.call
          ctx.lineWidth = 0.85
          ctx.beginPath()
          ctx.arc(point.x, point.y, point.radius * point.orbitScale + 1.5 + q * 8, 0, TAU)
          ctx.stroke()
        }
        if (s1 < 0.20) {
          const q = s1 / 0.20
          ctx.globalAlpha = clamp(0.28 * Math.pow(1 - q, 1.6) * linkAmp, 0, 1)
          ctx.strokeStyle = col
          ctx.lineWidth = 0.85
          ctx.beginPath()
          ctx.arc(parent.x, parent.y, parent.radius * parent.orbitScale + 1.5 + q * 8, 0, TAU)
          ctx.stroke()
        }
      }
    }
  }

  const ordered = scene.orbitWorkers
    .filter(p => (isBack ? p.z < 0 : p.z >= 0))
    .sort((a, b) => a.z - b.z)

  // Curved 3D orbital comet tails
  ctx.lineCap = 'round'
  for (const p of ordered) {
    const sameTeam = !focus || focus.agent.sessionId === p.agent.sessionId
    const depthFade = 0.36 + ((p.z + 1) * 0.5) * 0.64
    const dm = (p.urgent ? Math.max(0.55, sameTeam ? 1 : 0.25) : sameTeam ? 1 : 0.16) * depthFade * baseAlpha
    const effIncY = p.orbitIncY + (live ? Math.sin(T * 0.24 + p.phase) * 0.14 : 0)
    const arcLen = p.orbitLive ? 0.52 : 0.3
    for (let s = 0; s < 12; s++) {
      const a0 = p.curAng - arcLen * p.orbitDir * (1 - s / 12)
      const a1 = p.curAng - arcLen * p.orbitDir * (1 - (s + 1) / 12)
      const [wx0, wy0] = orbitPoint3D(0, 0, ORBIT_RX, ORBIT_RY, false, p.orbitF, p.orbitIncX, effIncY, a0, viewTiltX, viewTiltY)
      const [wx1, wy1] = orbitPoint3D(0, 0, ORBIT_RX, ORBIT_RY, false, p.orbitF, p.orbitIncX, effIncY, a1, viewTiltX, viewTiltY)
      const q = (s + 1) / 12
      ctx.strokeStyle = p.orbitLive || p.urgent ? p.statusColor : p.brandColor
      ctx.globalAlpha = 0.42 * q * q * dm
      ctx.lineWidth = (0.45 + 0.85 * q) * p.orbitScale
      ctx.beginPath()
      ctx.moveTo(wx0, wy0)
      ctx.lineTo(wx1, wy1)
      ctx.stroke()
    }
  }

  // Outer 3D node glows, brand glyphs, and spinning active auras
  for (const p of ordered) {
    const sameTeam = !focus || focus.agent.sessionId === p.agent.sessionId
    const isSel = focus === p
    const depthFade = 0.36 + ((p.z + 1) * 0.5) * 0.64
    const dm = (isSel ? 1 : sameTeam ? 1 : 0.18) * depthFade * baseAlpha
    const col = p.urgent || p.working ? p.statusColor : p.brandColor
    const glowScale = p.orbitScale * (isSel ? 1.25 : 1)
    const ph = p.phase

    ctx.globalCompositeOperation = 'lighter'
    if (isAskStatus(p.neuralStatus)) {
      blit(ctx, glowS(NEURAL_PALETTE.ask, dpr), p.x, p.y, 44 * glowScale, 0.45 * dm)
      ctx.strokeStyle = NEURAL_PALETTE.ask
      ctx.lineWidth = 0.9
      for (let i = 0; i < 2; i++) {
        const q = live ? ((T / 2.6 + i * 0.5) % 1) : 0.35 + i * 0.35
        ctx.globalAlpha = 0.55 * (1 - q) * dm
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.radius * p.orbitScale + q * 12, 0, TAU)
        ctx.stroke()
      }
    } else {
      blit(ctx, glowS(col, dpr), p.x, p.y, (p.orbitLive ? 30 : 20) * glowScale, (p.orbitLive ? 0.34 : 0.22) * dm)
    }

    blit(ctx, pinS(col, dpr), p.x, p.y, 14 * glowScale, 0.95 * dm)
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = dm
    ctx.fillStyle = p.urgent ? p.statusColor : mixHex(col, '#ffffff', 0.65)
    ctx.beginPath()
    ctx.arc(p.x, p.y, 2.0 * p.orbitScale, 0, TAU)
    ctx.fill()

    drawBrandNodeGlyph(ctx, p.neuralNode, p.statusColor, isSel, T, live, 0.5, dm, 0.68)

    if (p.working && live) {
      ctx.globalCompositeOperation = 'lighter'
      const spin = T * (p.neuralStatus === 'thinking' ? 1.1 : 2.1) + ph
      ctx.strokeStyle = p.statusColor
      ctx.lineWidth = 0.95 * p.orbitScale
      ctx.globalAlpha = 0.72 * dm
      const ar = p.radius * p.orbitScale + 2.5
      for (let i = 0; i < 2; i++) {
        const a0 = spin + i * Math.PI
        ctx.beginPath()
        ctx.arc(p.x, p.y, ar, a0, a0 + 1.05)
        ctx.stroke()
      }
      const spin2 = -T * 1.45 - ph * 0.5
      ctx.strokeStyle = p.brandColor
      ctx.lineWidth = 0.75 * p.orbitScale
      ctx.globalAlpha = 0.5 * dm
      for (let i = 0; i < 2; i++) {
        const a0 = spin2 + i * Math.PI
        ctx.beginPath()
        ctx.arc(p.x, p.y, ar + 2.2, a0, a0 + 0.9)
        ctx.stroke()
      }
      const spAng = T * 2.2 + ph
      const spR = ar + 2.6
      blit(ctx, pinS(p.statusColor, dpr), p.x + Math.cos(spAng) * spR, p.y + Math.sin(spAng) * spR, 7.5 * p.orbitScale, 0.9 * dm)
    }
  }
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

function drawOrbGyroRings(
  ctx: CanvasRenderingContext2D,
  scene: OrbConstellationScene,
  T: number,
  live: boolean,
  hasFocus: boolean,
  baseAlpha: number,
  hoverGlow: number,
): void {
  if (scene.standby) {
    const gyros = [
      [-0.30, 0.36, 0.11 + 0.06 * hoverGlow, 0.08, 0.98, false, STANDBY_PRIMARY] as const,
      [0.56, 0.40, 0.08 + 0.05 * hoverGlow, -0.11, 1.05, true, STANDBY_SECONDARY] as const,
    ]
    for (const [tilt, sq, alpha, spin, radF, dashed, col] of gyros) {
      ctx.save()
      ctx.rotate(tilt + (live ? T * spin : 0))
      ctx.scale(1, sq)
      ctx.strokeStyle = col
      ctx.lineWidth = 0.62
      if (dashed) ctx.setLineDash([3, 5])
      ctx.globalAlpha = baseAlpha * (hasFocus ? alpha * 0.45 : alpha)
      ctx.beginPath()
      ctx.arc(0, 0, SHELL_R * radF, 0, TAU)
      ctx.stroke()
      if (dashed) ctx.setLineDash([])
      ctx.restore()
    }
    return
  }

  const brand: NeuralBrand = scene.core[0]?.brand ?? 'generic'
  const meta = BRAND_META[brand]
  const ringDim = baseAlpha * (hasFocus ? 0.45 : 1)

  if (brand === 'codex') {
    const rings = [
      [0.98, 0.14, 0.15, meta.primary, false],
      [1.05, -0.19, 0.12, meta.secondary, true],
      [1.11, 0.25, 0.09, NEURAL_PALETTE.run, false],
    ] as const
    for (const [radF, spin, alpha, col, dashed] of rings) {
      const breath = live ? 1 + 0.03 * Math.sin(T * 1.5 + radF * 6) : 1
      ctx.save()
      ctx.rotate(live ? T * spin : 0.25 * radF)
      ctx.scale(1, 0.54)
      ctx.strokeStyle = col
      ctx.lineWidth = 0.72
      if (dashed) ctx.setLineDash([4, 5])
      ctx.globalAlpha = alpha * ringDim
      traceRegularPolygon(ctx, 0, 0, SHELL_R * radF * breath, 6, 0)
      ctx.stroke()
      if (dashed) ctx.setLineDash([])
      ctx.restore()
    }
    return
  }

  if (brand === 'gemini') {
    const rings = [
      [1.02, 0.2, 0.15, meta.primary, 0.58],
      [1.08, -0.26, 0.12, meta.secondary, 0.62],
    ] as const
    for (const [radF, spin, alpha, col, cusp] of rings) {
      const breath = live ? 1 + 0.035 * Math.sin(T * 1.6 + radF * 5) : 1
      ctx.save()
      ctx.rotate(live ? T * spin : 0.35)
      ctx.strokeStyle = col
      ctx.lineWidth = 0.72
      ctx.globalAlpha = alpha * ringDim
      traceAstroid(ctx, 0, 0, SHELL_R * radF * breath, cusp, 0)
      ctx.stroke()
      ctx.restore()
    }
    return
  }

  if (brand === 'grok') {
    const saturn = [
      [-0.74, 0.27, 1.07, 0.19, 0.18, meta.primary, false],
      [-0.78, 0.35, 1.15, 0.12, -0.14, meta.secondary, true],
      [0.42, 0.34, 0.96, 0.09, 0.26, meta.primary, false],
    ] as const
    for (const [tilt, sq, radF, alpha, spin, col, dashed] of saturn) {
      ctx.save()
      ctx.rotate(tilt + (live ? T * spin * 0.25 : 0))
      ctx.scale(1, sq)
      ctx.strokeStyle = col
      ctx.lineWidth = dashed ? 0.8 : 1.05
      if (dashed) ctx.setLineDash([5, 5])
      ctx.globalAlpha = alpha * ringDim
      ctx.beginPath()
      ctx.arc(0, 0, SHELL_R * radF, 0, TAU)
      ctx.stroke()
      if (dashed) ctx.setLineDash([])
      ctx.restore()
    }
    return
  }

  if (brand === 'copilot') {
    const visors = [
      [0.08, 0.25, 1.04, 0.15, 0.16, meta.primary],
      [-0.08, 0.34, 1.1, 0.11, -0.18, meta.secondary],
    ] as const
    for (const [tilt, sq, radF, alpha, spin, col] of visors) {
      ctx.save()
      ctx.rotate(tilt + (live ? Math.sin(T * spin) * 0.08 : 0))
      ctx.scale(1, sq)
      ctx.strokeStyle = col
      ctx.lineWidth = 0.85
      ctx.globalAlpha = alpha * ringDim
      ctx.beginPath()
      ctx.arc(0, 0, SHELL_R * radF, 0, TAU)
      ctx.stroke()
      ctx.restore()
    }
    return
  }

  if (brand === 'cursor') {
    for (const [radF, spin, col, alpha] of [
      [1.0, 0.18, meta.primary, 0.15],
      [1.08, -0.22, meta.secondary, 0.11],
    ] as const) {
      ctx.save()
      ctx.rotate(live ? T * spin : 0.3)
      ctx.strokeStyle = col
      ctx.lineWidth = 0.72
      ctx.globalAlpha = alpha * ringDim
      traceRegularPolygon(ctx, 0, 0, SHELL_R * radF, 6, Math.PI / 6)
      ctx.stroke()
      for (let i = 0; i < 3; i++) {
        const a = Math.PI / 6 + (i * TAU) / 3
        ctx.beginPath()
        ctx.moveTo(0, 0)
        ctx.lineTo(Math.cos(a) * SHELL_R * radF, Math.sin(a) * SHELL_R * radF)
        ctx.stroke()
      }
      ctx.restore()
    }
    return
  }

  const gyros = [
    [-0.25, 0.36, 0.14, 0.22, 0.98, false],
    [0.52, 0.42, 0.10, -0.31, 1.04, true],
    [1.28, 0.32, 0.095, 0.41, 0.94, false],
    [-0.95, 0.39, 0.085, -0.19, 1.07, true],
  ] as const
  for (const [tilt, sq, alpha, spin, radF, dashed] of gyros) {
    const breath = live ? 1 + 0.04 * Math.sin(T * 1.4 + tilt * 3) : 1
    ctx.save()
    ctx.rotate(tilt + (live ? T * spin : 0))
    ctx.scale(1, sq)
    ctx.strokeStyle = dashed ? mixHex(meta.secondary, NEURAL_PALETTE.run, 0.35) : meta.secondary
    ctx.lineWidth = 0.65
    if (dashed) ctx.setLineDash([4, 6])
    ctx.globalAlpha = alpha * ringDim
    ctx.beginPath()
    ctx.arc(0, 0, SHELL_R * radF * breath, 0, TAU)
    ctx.stroke()
    if (dashed) ctx.setLineDash([])
    ctx.restore()
  }
}

function drawOrbShellHalf(
  ctx: CanvasRenderingContext2D,
  scene: OrbConstellationScene,
  T: number,
  live: boolean,
  focus: OrbPoint | undefined,
  baseAlpha: number,
  dpr: number,
  hemisphere: 'back' | 'front',
  hoverGlow = 0,
): void {
  const isBack = hemisphere === 'back'
  const verts = scene.shellWorkers.length ? scene.shellWorkers : scene.decorVerts
  const hasFocus = Boolean(focus && !focus.decorative)
  ctx.globalCompositeOperation = 'lighter'

  // Brand-specific 3D geodesic gyroscopic rings behind the sphere
  if (isBack) {
    drawOrbGyroRings(ctx, scene, T, live, hasFocus, baseAlpha, hoverGlow)
  }

  // Geodesic mesh edges split cleanly by back vs front Z
  ctx.lineCap = 'round'
  for (const e of scene.shellEdges) {
    const az = (e.a.z + e.b.z) * 0.5
    if (isBack ? az >= 0 : az < 0) continue
    const depth = clamp((az + 1) * 0.5, 0, 1)
    if (scene.standby) {
      ctx.strokeStyle = e.a.brandColor
      ctx.lineWidth = isBack ? 0.5 : 0.75
      ctx.globalAlpha = baseAlpha * (isBack ? 0.07 + depth * 0.1 : 0.18 + depth * 0.22 + hoverGlow * 0.1)
    } else {
      const sameFocus = focus && (e.a.agent.sessionId === focus.agent.sessionId || e.b.agent.sessionId === focus.agent.sessionId)
      const hitFocus = focus && (e.a === focus || e.b === focus)
      const edgeDim = hitFocus ? 1.4 : !hasFocus ? 1 : sameFocus ? 0.9 : 0.2
      ctx.strokeStyle = hitFocus ? NEURAL_PALETTE.lead : isBack ? e.a.brandColor : mixHex(e.a.brandColor, e.b.brandColor, 0.5)
      ctx.lineWidth = hitFocus ? 1.15 : isBack ? 0.58 : 0.9
      ctx.globalAlpha = baseAlpha * edgeDim * (isBack ? 0.06 + depth * 0.11 : 0.22 + depth * 0.38)
    }
    ctx.beginPath()
    ctx.moveTo(e.a.x, e.a.y)
    ctx.lineTo(e.b.x, e.b.y)
    ctx.stroke()
  }

  // Inner parent-Lead spokes anchored directly to each shell node's own session Lead (or center if decorative)
  for (const v of scene.shellSpokes) {
    if (isBack ? v.z >= 0 : v.z < 0) continue
    const parent = v.agent.parentId ? scene.byId.get(v.agent.parentId) : undefined
    const px = parent?.x ?? 0
    const py = parent?.y ?? 0
    const sameFocus = focus && v.agent.sessionId === focus.agent.sessionId
    ctx.strokeStyle = mixHex(parent?.brandColor ?? NEURAL_PALETTE.lead, v.brandColor, 0.45)
    ctx.lineWidth = 0.6
    ctx.globalAlpha = baseAlpha * (!hasFocus ? 1 : sameFocus ? 1 : 0.18) * (isBack ? 0.1 : 0.18)
    ctx.beginPath()
    ctx.moveTo(px, py)
    ctx.lineTo(v.x, v.y)
    ctx.stroke()
  }

  if (isBack && live) {
    for (const ch of scene.shellChords) {
      const burst = Math.pow(Math.max(0, Math.sin(T * ch.spd + ch.ph)), 5)
      if (burst <= 0.12) continue
      ctx.strokeStyle = ch.col
      ctx.lineWidth = 0.65
      ctx.globalAlpha = baseAlpha * burst * 0.34
      ctx.beginPath()
      ctx.moveTo(ch.a.x, ch.a.y)
      ctx.lineTo(ch.b.x, ch.b.y)
      ctx.stroke()
      if (burst > 0.35) {
        const spT = ((T * ch.spd * 0.45 + ch.ph) % 1 + 1) % 1
        const sx = ch.a.x + (ch.b.x - ch.a.x) * spT
        const sy = ch.a.y + (ch.b.y - ch.a.y) * spT
        blit(ctx, pinS(ch.col, dpr), sx, sy, 7.5, baseAlpha * burst * 0.85)
      }
    }
  }

  if (!isBack && live) {
    if (scene.shellEdges.length) {
      const maxEdgeSparks = scene.standby ? 5 : 14
      const stride = Math.max(1, Math.floor(scene.shellEdges.length / maxEdgeSparks))
      for (let i = 0; i < scene.shellEdges.length; i += stride) {
        const e = scene.shellEdges[i]
        const speed = 0.95 + (i % 5) * 0.25
        const ph = ((T * speed + i * 0.37) % 1 + 1) % 1
        const tPos = i % 2 === 0 ? ph : 1 - ph
        const tTail = i % 2 === 0 ? Math.max(0, tPos - 0.32) : Math.min(1, tPos + 0.32)
        const hx = e.a.x + (e.b.x - e.a.x) * tPos
        const hy = e.a.y + (e.b.y - e.a.y) * tPos
        const tx = e.a.x + (e.b.x - e.a.x) * tTail
        const ty = e.a.y + (e.b.y - e.a.y) * tTail
        const depthAlpha = 0.3 + clamp(((e.a.z + e.b.z) * 0.5 + 1) * 0.5, 0, 1) * 0.65
        ctx.strokeStyle = e.a.brandColor
        ctx.lineWidth = scene.standby ? 0.85 : 1.15
        ctx.globalAlpha = baseAlpha * depthAlpha * (scene.standby ? 0.42 : 0.72)
        ctx.beginPath()
        ctx.moveTo(tx, ty)
        ctx.lineTo(hx, hy)
        ctx.stroke()
        blit(ctx, pinS(e.a.brandColor, dpr), hx, hy, scene.standby ? 6 : 8, baseAlpha * depthAlpha * (scene.standby ? 0.65 : 0.95))
      }
    }

    if (!scene.standby && scene.shellSpokes.length) {
      const spokeStride = Math.max(1, Math.floor(scene.shellSpokes.length / 6))
      for (let i = 0; i < scene.shellSpokes.length; i += spokeStride) {
        const v = scene.shellSpokes[i]
        const parent = v.agent.parentId ? scene.byId.get(v.agent.parentId) : undefined
        const px = parent?.x ?? 0
        const py = parent?.y ?? 0
        const ph = ((T * (1.1 + (i % 3) * 0.3) + v.phase) % 1 + 1) % 1
        const tPos = i % 2 === 0 ? ph : 1 - ph
        const sx = px + (v.x - px) * tPos
        const sy = py + (v.y - py) * tPos
        const sCol = i % 2 === 0 ? NEURAL_PALETTE.lead : v.brandColor
        blit(ctx, pinS(sCol, dpr), sx, sy, 8, 0.78 * baseAlpha)
      }
    }

    for (const m of scene.motes) {
      const ang = T * m.spd + m.ph
      const [mx, my, mz] = projectMote(m, ang)
      const [px, py] = projectMote(m, ang - (m.spd > 0 ? 0.15 : -0.15))
      const depthAlpha = 0.26 + clamp((mz + 1) * 0.5, 0, 1) * 0.65
      const moteAlpha = scene.standby ? 0.28 + depthAlpha * 0.34 : depthAlpha * 0.88
      ctx.strokeStyle = m.col
      ctx.lineWidth = scene.standby ? 0.65 : 0.75
      ctx.globalAlpha = baseAlpha * (scene.standby ? moteAlpha * 0.5 : depthAlpha * 0.5)
      ctx.beginPath()
      ctx.moveTo(px, py)
      ctx.lineTo(mx, my)
      ctx.stroke()
      blit(ctx, pinS(m.col, dpr), mx, my, scene.standby ? 4.8 + depthAlpha * 1.6 : 5.5 + depthAlpha * 2, baseAlpha * moteAlpha)
    }
  }

  const sortedVerts = verts
    .filter(v => (isBack ? v.z < 0 : v.z >= 0))
    .sort((a, b) => a.z - b.z)

  const denseVertScale = clamp(Math.sqrt(120 / Math.max(40, verts.length)), 0.56, 1)
  for (const v of sortedVerts) {
    const depth = clamp((v.z + 1) * 0.5, 0, 1)
    const isSel = focus === v
    const sameFocus = focus && v.agent.sessionId === focus.agent.sessionId
    const dim = isSel ? 1 : !hasFocus ? 1 : sameFocus ? 0.95 : 0.2
    const isFail = !v.decorative && v.neuralStatus === 'failed'
    const col = isFail ? NEURAL_PALETTE.fail : v.brandColor
    let alpha = (isBack ? 0.18 + depth * 0.26 : 0.38 + depth * 0.44) * dim * baseAlpha
    if (scene.standby) {
      alpha *= 0.62 * (1 + 0.22 * hoverGlow)
      if (v.tw && live) alpha *= 0.78 + 0.22 * Math.sin(T * v.tw * 1.1 + v.phase)
    } else if (v.tw && live) {
      alpha *= 0.74 + 0.26 * Math.sin(T * v.tw * 1.4 + v.phase)
    }
    const ps = scene.standby
      ? (isBack ? 4.2 + depth * 2.6 : 5.6 + depth * 3.6) * denseVertScale * 0.82
      : (isBack ? 4.8 + depth * 3.2 : 6.6 + depth * 4.8) * denseVertScale * (v.decorative ? 0.82 : 1) * (isSel ? 1.5 : 1)
    blit(ctx, pinS(col, dpr), v.x, v.y, ps, clamp(alpha, 0, 1))
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = clamp(alpha * (scene.standby ? 0.82 : 0.95), 0, 1)
    ctx.fillStyle = isSel ? '#ffffff' : isFail ? NEURAL_PALETTE.fail : mixHex(col, '#ffffff', scene.standby ? 0.42 : 0.55)
    ctx.beginPath()
    ctx.arc(v.x, v.y, (scene.standby ? 0.78 + depth * 0.62 : 0.85 + depth * 0.78) * denseVertScale * (isSel ? 1.45 : 1), 0, TAU)
    ctx.fill()
    ctx.globalCompositeOperation = 'lighter'

    if (isFail) {
      const arm = 2.4
      ctx.strokeStyle = NEURAL_PALETTE.fail
      ctx.lineWidth = 0.85
      ctx.globalAlpha = (0.55 + depth * 0.35) * dim * baseAlpha
      ctx.beginPath()
      ctx.moveTo(v.x - arm, v.y - arm)
      ctx.lineTo(v.x + arm, v.y + arm)
      ctx.moveTo(v.x + arm, v.y - arm)
      ctx.lineTo(v.x - arm, v.y + arm)
      ctx.stroke()
    }
  }
}

function drawOrbCoreLeads(
  ctx: CanvasRenderingContext2D,
  scene: OrbConstellationScene,
  T: number,
  live: boolean,
  focus: OrbPoint | undefined,
  baseAlpha: number,
  dpr: number,
): void {
  const orderedCore = [...scene.core].sort((a, b) => a.z - b.z)

  // Subtle neural bridges inside the multi-Lead cluster
  if (orderedCore.length > 1) {
    ctx.globalCompositeOperation = 'lighter'
    ctx.lineCap = 'round'
    for (let i = 0; i < orderedCore.length; i++) {
      const a = orderedCore[i]
      const b = orderedCore[(i + 1) % orderedCore.length]
      const sameFocus = !focus || focus.agent.sessionId === a.agent.sessionId || focus.agent.sessionId === b.agent.sessionId
      ctx.strokeStyle = mixHex(a.brandColor, b.brandColor, 0.5)
      ctx.lineWidth = 0.7
      ctx.globalAlpha = baseAlpha * (sameFocus ? 0.22 : 0.06)
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.stroke()
    }
  }

  for (const p of orderedCore) {
    const sameTeam = !focus || focus.agent.sessionId === p.agent.sessionId
    const isSel = focus === p
    const dormantOrigin = p.siphonRole === 'dormant-origin' && !isSel
    const activeCaller = p.siphonRole === 'active-caller'
    const dm = (isSel ? 1.15 : dormantOrigin ? 0.54 : sameTeam ? 1 : 0.26) * baseAlpha
    const sk = p.orbitScale * (isSel ? 1.25 : 1)
    const br = live ? Math.sin(T * 1.4 + p.phase) : 0.35
    const bCol = p.brandColor
    const sCol = activeCaller ? NEURAL_PALETTE.call : p.working || p.urgent ? p.statusColor : bCol

    ctx.globalCompositeOperation = 'lighter'
    blit(ctx, glowS(activeCaller ? NEURAL_PALETTE.call : p.urgent ? p.statusColor : bCol, dpr), p.x, p.y, 72 * sk * (1 + 0.05 * br), Math.min(1, 0.44 * dm))

    ctx.save()
    ctx.translate(p.x, p.y)
    ctx.rotate(live ? T * 0.16 + p.phase : p.phase)
    const raySz = 56 * sk * (1 + 0.04 * br)
    ctx.globalAlpha = Math.min(1, 0.62 * dm)
    ctx.drawImage(rayS(bCol, dpr).c, -raySz / 2, -raySz / 2, raySz, raySz)
    ctx.restore()

    blit(ctx, pinS(bCol, dpr), p.x, p.y, 13 * sk, Math.min(1, 0.94 * dm))
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = Math.min(1, dm)
    ctx.fillStyle = '#fff9eb'
    ctx.beginPath()
    ctx.arc(p.x, p.y, 2.5 * sk, 0, TAU)
    ctx.fill()

    drawBrandLeadMark(ctx, p.x, p.y, sk * 0.72, p.brand, sCol, T, live, Math.min(1, dm), orderedCore.length <= 2 || isSel)

    if (activeCaller) {
      ctx.globalCompositeOperation = 'lighter'
      ctx.save()
      ctx.translate(p.x, p.y)
      ctx.rotate(0.42 + (live ? T * 0.85 : 0.3))
      ctx.scale(1, 0.48)
      ctx.strokeStyle = NEURAL_PALETTE.call
      ctx.lineWidth = 0.95
      ctx.globalAlpha = Math.min(1, 0.56 * dm)
      ctx.beginPath()
      ctx.arc(0, 0, (p.radius + 5.5) * sk, 0, TAU)
      ctx.stroke()
      ctx.restore()
      for (let m = 0; m < 4; m++) {
        const mSp = live ? ((T * (0.55 + m * 0.12) + m * 0.25) % 1 + 1) % 1 : 0.25 + m * 0.18
        const mR = (p.radius + 11 * (1 - mSp) + 3) * sk
        const mA = m * 1.57 + (live ? T * 1.9 : 0.5) + mSp * 2.1
        const mx = p.x + Math.cos(mA) * mR
        const my = p.y + Math.sin(mA) * mR * 0.62
        blit(ctx, pinS(m % 2 === 0 ? NEURAL_PALETTE.call : NEURAL_PALETTE.run, dpr), mx, my, 7.5 * sk, Math.min(1, Math.sin(mSp * Math.PI) * 0.88 * dm))
      }
    }

    if (p.urgent || isSel) {
      ctx.globalCompositeOperation = 'lighter'
      ctx.strokeStyle = isSel ? NEURAL_PALETTE.ivory : p.statusColor
      ctx.lineWidth = isSel ? 1.3 : 1.05
      ctx.globalAlpha = Math.min(1, 0.85 * dm)
      ctx.beginPath()
      ctx.arc(p.x, p.y, p.radius + 2.5, 0, TAU)
      ctx.stroke()
    }
  }
}

function drawOrbCrossEdges(
  ctx: CanvasRenderingContext2D,
  scene: OrbConstellationScene,
  T: number,
  live: boolean,
  focus: OrbPoint | undefined,
  baseAlpha: number,
  dpr: number,
): void {
  if (!scene.crossEdges.length) return
  for (let i = 0; i < scene.crossEdges.length; i++) {
    const edge = scene.crossEdges[i]
    const col = edge.kind === 'send' ? NEURAL_PALETTE.call : edge.kind === 'wait' ? NEURAL_PALETTE.ask : NEURAL_PALETTE.sent
    const secondary = edge.kind === 'read' ? NEURAL_PALETTE.run : NEURAL_PALETTE.think
    const shared = edge.to.pinnedBy ? edge.to : edge.from.pinnedBy ? edge.from : null
    const caller = shared === edge.to ? edge.from : shared === edge.from ? edge.to : edge.from
    const target = shared ?? edge.to
    const originCol = shared?.pinnedOriginLead?.brandColor ?? (target.kind === 'core' ? target.brandColor : secondary)
    const sameFocus = !focus || focus === edge.from || focus === edge.to
      || focus.agent.sessionId === edge.from.agent.sessionId || focus.agent.sessionId === edge.to.agent.sessionId
    const dm = baseAlpha * (sameFocus ? 1 : 0.22)

    if (shared?.pinnedBy && shared.pinnedFromOriginX !== undefined && shared.pinnedFromOriginY !== undefined) {
      const ox = shared.pinnedFromOriginX, oy = shared.pinnedFromOriginY
      const px = shared.x, py = shared.y
      const odx = px - ox, ody = py - oy, oDist = Math.hypot(odx, ody) || 1
      const onx = -ody / oDist, ony = odx / oDist
      const bow = clamp(oDist * 0.15, 5, 14)
      const omx1 = (ox + px) * 0.5 + onx * bow
      const omy1 = (oy + py) * 0.5 + ony * bow
      const omx2 = (ox + px) * 0.5 - onx * bow * 0.8
      const omy2 = (oy + py) * 0.5 - ony * bow * 0.8
      const strandCol = mixHex(originCol, col, 0.35)

      ctx.globalCompositeOperation = 'lighter'
      ctx.strokeStyle = originCol
      ctx.lineWidth = 0.9
      ctx.globalAlpha = 0.44 * dm
      ctx.beginPath()
      ctx.moveTo(ox, oy)
      ctx.quadraticCurveTo(omx1, omy1, px, py)
      ctx.stroke()

      ctx.strokeStyle = strandCol
      ctx.lineWidth = 0.65
      ctx.globalAlpha = 0.3 * dm
      ctx.beginPath()
      ctx.moveTo(ox, oy)
      ctx.quadraticCurveTo(omx2, omy2, px, py)
      ctx.stroke()

      if (live) {
        const oph = ((T * 0.38 + i * 0.27) % 1 + 1) % 1
        const ow = 1 - oph
        const obx = ow * ow * ox + 2 * ow * oph * omx1 + oph * oph * px
        const oby = ow * ow * oy + 2 * ow * oph * omy1 + oph * oph * py
        blit(ctx, pinS(originCol, dpr), obx, oby, 8, 0.85 * dm)
      }

      blit(ctx, pinS(originCol, dpr), ox, oy, 8.5, 0.92 * dm)
      ctx.strokeStyle = originCol
      ctx.lineWidth = 0.9
      ctx.globalAlpha = 0.7 * dm
      ctx.beginPath()
      ctx.arc(ox, oy, 3.2, 0, TAU)
      ctx.stroke()
      ctx.globalCompositeOperation = 'source-over'
      ctx.globalAlpha = 0.92 * dm
      ctx.fillStyle = mixHex(originCol, '#ffffff', 0.72)
      ctx.beginPath()
      ctx.arc(ox, oy, 1.3, 0, TAU)
      ctx.fill()

      const cdx = caller.x - ox, cdy = caller.y - oy, cDist = Math.hypot(cdx, cdy) || 1
      const cnx = -cdy / cDist, cny = cdx / cDist
      const shardMidCol = mixHex(originCol, col, 0.48)
      for (let s = 0; s < 2; s++) {
        const ph = live ? ((T * 0.3 + s * 0.5 + i * 0.23) % 1 + 1) % 1 : 0.24 + s * 0.45
        const w = 1 - ph
        const side = s === 0 ? 1 : -1
        const bow = clamp(cDist * 0.2, 8, 16) * side
        const smx = (ox + caller.x) * 0.5 + cnx * bow
        const smy = (oy + caller.y) * 0.5 + cny * bow
        const sx = w * w * ox + 2 * w * ph * smx + ph * ph * caller.x
        const sy = w * w * oy + 2 * w * ph * smy + ph * ph * caller.y
        const a = Math.sin(ph * Math.PI) * 0.72 * dm
        if (a <= 0.02) continue
        drawLatticeShard(ctx, sx, sy, 2.6, s * 2.1 + (live ? T * side : 0.4), ph < 0.5 ? originCol : shardMidCol, a, dpr, s === 0)
      }
    }

    const dx = target.x - caller.x, dy = target.y - caller.y
    const dist = Math.hypot(dx, dy) || 1
    const nx = -dy / dist, ny = dx / dist
    const mx = (caller.x + target.x) * 0.5 - dy * 0.24
    const my = (caller.y + target.y) * 0.5 + dx * 0.24
    ctx.globalCompositeOperation = 'lighter'
    ctx.strokeStyle = col
    ctx.lineWidth = shared?.pinnedBy ? 1.4 : 1.15
    ctx.globalAlpha = 0.82 * dm
    ctx.beginPath()
    ctx.moveTo(caller.x, caller.y)
    ctx.quadraticCurveTo(mx, my, target.x, target.y)
    ctx.stroke()

    if (shared?.pinnedBy) {
      ctx.strokeStyle = secondary
      ctx.lineWidth = 0.85
      ctx.globalAlpha = 0.46 * dm
      ctx.beginPath()
      ctx.moveTo(caller.x, caller.y)
      ctx.quadraticCurveTo(mx + nx * 4, my + ny * 4, target.x, target.y)
      ctx.stroke()
    }

    if (live) {
      const ph = ((T * 0.65 + i * 0.31) % 1 + 1) % 1
      const w = 1 - ph
      const bx = w * w * caller.x + 2 * w * ph * mx + ph * ph * target.x
      const by = w * w * caller.y + 2 * w * ph * my + ph * ph * target.y
      blit(ctx, pinS(col, dpr), bx, by, 10, 0.92 * dm)
      if (shared?.pinnedBy || edge.kind !== 'read') {
        const rph = 1 - (((T * 0.52 + i * 0.43) % 1 + 1) % 1)
        const rw = 1 - rph
        const rbx = rw * rw * caller.x + 2 * rw * rph * mx + rph * rph * target.x
        const rby = rw * rw * caller.y + 2 * rw * rph * my + rph * rph * target.y
        blit(ctx, pinS(shared?.pinnedBy ? NEURAL_PALETTE.run : originCol, dpr), rbx, rby, 8.5, 0.82 * dm)
      }
    }

    if (shared?.pinnedBy) {
      blit(ctx, glowS(shared.brandColor, dpr), shared.x, shared.y, 26, 0.36 * dm)
      blit(ctx, pinS(col, dpr), shared.x, shared.y, 15, 0.96 * dm)
      ctx.globalCompositeOperation = 'source-over'
      ctx.globalAlpha = dm
      ctx.fillStyle = mixHex(shared.brandColor, '#ffffff', 0.7)
      ctx.beginPath()
      ctx.arc(shared.x, shared.y, 2.3, 0, TAU)
      ctx.fill()
      drawBrandNodeGlyph(ctx, shared.neuralNode, col, true, T, live, 0.55, dm, 0.72)
      drawPinLockReticle(
        ctx,
        shared.x,
        shared.y,
        Math.max(5.5, shared.radius * shared.orbitScale + 1.2),
        col,
        secondary,
        T,
        live,
        0.94 * dm,
        originCol,
      )
    }
  }
}

function drawHoverFocusCallout(
  ctx: CanvasRenderingContext2D,
  scene: OrbConstellationScene,
  focus: OrbPoint,
  baseAlpha: number,
  dpr: number,
): void {
  if (focus.decorative) return
  const parent = focus.agent.parentId ? scene.byId.get(focus.agent.parentId) : undefined

  // Spotlight bright parent/child delegation curves on hover so "who assigned whom" is unmistakable
  ctx.globalCompositeOperation = 'lighter'
  if (parent) {
    const dx = focus.x - parent.x, dy = focus.y - parent.y
    const mx = (parent.x + focus.x) * 0.5 - dy * 0.18
    const my = (parent.y + focus.y) * 0.5 + dx * 0.18
    ctx.strokeStyle = NEURAL_PALETTE.call
    ctx.lineWidth = 1.65
    ctx.globalAlpha = 0.95 * baseAlpha
    ctx.beginPath()
    ctx.moveTo(parent.x, parent.y)
    ctx.quadraticCurveTo(mx, my, focus.x, focus.y)
    ctx.stroke()
    blit(ctx, pinS(parent.brandColor, dpr), parent.x, parent.y, 18, 0.95 * baseAlpha)
  }

  // Sleek dark-glass Neural Pill kept cleanly inside the floating Orb canvas bounds (x in [-124,124], y in [-164,106])
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = baseAlpha
  const fTitle = `600 10.5px ${SANS}`
  const fSub = `600 8px ${MONO}`
  const titleText = fitText(`${focus.agent.name} · ${focus.agent.role === 'lead' ? 'LEAD' : 'SUB'}`, fTitle, 194)
  const subRaw = [
    focus.agent.teamTitle,
    parent ? `← ${parent.agent.name}` : null,
    neuralStatusText(focus.neuralNode),
  ].filter(Boolean).join(' · ')
  const subText = fitText(subRaw, fSub, 198)
  const w = Math.ceil(Math.max(measure(titleText, fTitle), measure(subText, fSub))) + 18
  const h = 32
  const px = clamp(focus.x - w / 2, -124, 124 - w)
  const py = focus.y > -20
    ? clamp(focus.y - focus.radius * focus.orbitScale - h - 10, -164, 106 - h)
    : clamp(focus.y + focus.radius * focus.orbitScale + 10, -164, 106 - h)

  const accent = focus.agent.role === 'lead' ? focus.brandColor : focus.statusColor
  ctx.fillStyle = 'rgba(12, 14, 13, 0.94)'
  roundRectPath(ctx, px, py, w, h, 5)
  ctx.fill()
  ctx.strokeStyle = rgba(accent, 0.72)
  ctx.lineWidth = 1
  ctx.stroke()

  ctx.fillStyle = rgba(accent, 0.92)
  roundRectPath(ctx, px + 2, py + 4, 2.5, h - 8, 1.2)
  ctx.fill()

  ctx.font = fTitle
  ctx.fillStyle = NEURAL_PALETTE.ivory
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillText(titleText, px + 8, py + 13)

  ctx.font = fSub
  ctx.fillStyle = mixHex(accent, '#ffffff', 0.22)
  ctx.fillText(subText, px + 8, py + 25)
}

function drawOrbStandbyCore(
  ctx: CanvasRenderingContext2D,
  T: number,
  live: boolean,
  baseAlpha: number,
  dpr: number,
  hoverGlow: number,
  audioBass = 0,
): void {
  const breath = live ? Math.sin(T * 0.9) : 0.25
  const bass = clamp(audioBass, 0, 1)

  ctx.globalCompositeOperation = 'lighter'
  blit(
    ctx,
    glowS(STANDBY_PRIMARY, dpr),
    0,
    0,
    52 * (1 + 0.05 * breath + bass * 0.12),
    Math.min(1, (0.20 + 0.16 * hoverGlow + bass * 0.14) * baseAlpha),
  )

  // Outer thin aperture ring with 4 cardinal ticks
  ctx.save()
  ctx.rotate(live ? T * 0.07 : 0.2)
  ctx.strokeStyle = STANDBY_SECONDARY
  ctx.lineWidth = 0.85
  ctx.globalAlpha = (0.28 + 0.26 * hoverGlow) * baseAlpha
  ctx.beginPath()
  ctx.arc(0, 0, 15, 0, TAU)
  ctx.stroke()
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2
    ctx.beginPath()
    ctx.moveTo(Math.cos(a) * 13.4, Math.sin(a) * 13.4)
    ctx.lineTo(Math.cos(a) * 17.2, Math.sin(a) * 17.2)
    ctx.stroke()
  }
  ctx.restore()

  // Inner harmonic dashed ring
  ctx.save()
  ctx.rotate(live ? -T * 0.12 : -0.3)
  ctx.strokeStyle = STANDBY_PRIMARY
  ctx.lineWidth = 0.7
  ctx.setLineDash([4, 4])
  ctx.globalAlpha = (0.34 + 0.26 * hoverGlow) * baseAlpha
  ctx.beginPath()
  ctx.arc(0, 0, 9.5, 0, TAU)
  ctx.stroke()
  ctx.setLineDash([])
  ctx.restore()

  // Center resonance seed
  blit(
    ctx,
    pinS(STANDBY_SECONDARY, dpr),
    0,
    0,
    10.5 * (1 + 0.08 * breath + bass * 0.18),
    Math.min(1, (0.64 + 0.26 * hoverGlow + bass * 0.16) * baseAlpha),
  )
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = Math.min(1, (0.78 + 0.2 * hoverGlow) * baseAlpha)
  ctx.fillStyle = '#efe6d2'
  ctx.beginPath()
  ctx.arc(0, 0, 1.8, 0, TAU)
  ctx.fill()
}

function drawOrbWorkerBurst(
  ctx: CanvasRenderingContext2D,
  burst: OrbWorkerBurst,
  scene: OrbConstellationScene,
  T: number,
  dpr: number,
  baseAlpha: number,
): void {
  const p = clamp(burst.p, 0, 1)
  if (p <= 0 || p >= 1) return
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'

  if (burst.kind === 'fail') {
    const sx = scene.byId.get(burst.workerId)?.x ?? burst.fromX
    const sy = scene.byId.get(burst.workerId)?.y ?? burst.fromY
    const easeF = 1 - Math.pow(1 - p, 2.2)
    const fade = Math.pow(1 - p, 1.65) * baseAlpha
    ctx.strokeStyle = NEURAL_PALETTE.fail
    ctx.lineWidth = 1.2
    ctx.globalAlpha = fade * 0.85
    for (let i = 0; i < 3; i++) {
      const a0 = T * 1.1 + (i * TAU) / 3
      ctx.beginPath()
      ctx.arc(sx, sy, 5 + easeF * 20, a0, a0 + 1.05)
      ctx.stroke()
    }
    for (let i = 0; i < 4; i++) {
      const ang = (i * TAU) / 4 + hash01(`${burst.workerId}:f`) * TAU
      const rTick = 4 + easeF * 18
      blit(ctx, pinS(NEURAL_PALETTE.fail, dpr), sx + Math.cos(ang) * rTick, sy + Math.sin(ang) * rTick, 7.5, fade * 0.9)
    }
    ctx.restore()
    return
  }

  const liveParent = burst.parentId ? scene.byId.get(burst.parentId) : undefined
  const liveWorker = scene.byId.get(burst.workerId)
  const sx = burst.kind === 'spawn' ? (liveParent?.x ?? burst.fromX) : burst.fromX
  const sy = burst.kind === 'spawn' ? (liveParent?.y ?? burst.fromY) : burst.fromY
  const ex = burst.kind === 'spawn' ? (liveWorker?.x ?? burst.toX) : (liveWorker?.x ?? liveParent?.x ?? burst.toX)
  const ey = burst.kind === 'spawn' ? (liveWorker?.y ?? burst.toY) : (liveWorker?.y ?? liveParent?.y ?? burst.toY)
  const dx = ex - sx
  const dy = ey - sy
  const dist = Math.hypot(dx, dy) || 1
  const nx = -dy / dist
  const ny = dx / dist
  const side = hash01(`${burst.workerId}wb`) >= 0.5 ? 1 : -1
  const bow = Math.min(20, dist * 0.24) * side
  const mx = (sx + ex) * 0.5 + nx * bow
  const my = (sy + ey) * 0.5 + ny * bow
  const qxy = (t: number): [number, number] => {
    const w = 1 - t
    return [w * w * sx + 2 * w * t * mx + t * t * ex, w * w * sy + 2 * w * t * my + t * t * ey]
  }

  if (burst.kind === 'spawn') {
    if (p < 0.45) {
      const rq = p / 0.45
      ctx.strokeStyle = burst.accent
      ctx.lineWidth = 1.05
      ctx.globalAlpha = 0.78 * (1 - rq) * baseAlpha
      ctx.beginPath()
      ctx.arc(sx, sy, 3.5 + rq * 16, 0, TAU)
      ctx.stroke()
    }
    const e = 1 - Math.pow(1 - p, 3)
    const [hx, hy] = qxy(e)
    const [tx, ty] = qxy(clamp(e - 0.24, 0, 1))
    ctx.lineCap = 'round'
    ctx.strokeStyle = mixHex(burst.accent, '#ffffff', 0.3)
    ctx.lineWidth = 1.35
    ctx.globalAlpha = (1 - p * 0.65) * 0.8 * baseAlpha
    ctx.beginPath()
    ctx.moveTo(tx, ty)
    ctx.lineTo(hx, hy)
    ctx.stroke()
    blit(ctx, glowS(burst.accent, dpr), hx, hy, 26, (1 - p * 0.45) * 0.52 * baseAlpha)
    blit(ctx, pinS(burst.accent, dpr), hx, hy, 11 - p * 3, (1 - p * 0.35) * 0.94 * baseAlpha)
    if (p >= 0.55) {
      const aq = clamp((p - 0.55) / 0.45, 0, 1)
      ctx.strokeStyle = burst.accent
      ctx.lineWidth = 1.0
      ctx.globalAlpha = 0.72 * (1 - aq) * baseAlpha
      ctx.beginPath()
      ctx.arc(ex, ey, 4.5 + aq * 13, 0, TAU)
      ctx.stroke()
    }
    ctx.restore()
    return
  }

  // Settle comet zooming from outer orbit back into the inner shell / Lead
  if (p < 0.28) {
    const rq = p / 0.28
    ctx.strokeStyle = burst.accent
    ctx.lineWidth = 1.0
    ctx.globalAlpha = 0.72 * (1 - rq) * baseAlpha
    ctx.beginPath()
    ctx.arc(sx, sy, 4 + rq * 16, 0, TAU)
    ctx.stroke()
  }
  if (p >= 0.08 && p <= 0.82) {
    const u = clamp((p - 0.08) / 0.74, 0, 1)
    const e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2
    const spriteCol = e < 0.5 ? burst.accent : burst.color
    const curCol = mixHex(burst.accent, burst.color, e)
    ctx.strokeStyle = curCol
    ctx.lineWidth = 0.65
    ctx.globalAlpha = 0.2 * (1 - Math.abs(u * 2 - 1) * 0.5) * baseAlpha
    ctx.beginPath()
    ctx.moveTo(sx, sy)
    ctx.quadraticCurveTo(mx, my, ex, ey)
    ctx.stroke()

    const segs = 10
    const span = 0.26
    const pts: [number, number][] = []
    for (let i = 0; i <= segs; i++) pts.push(qxy(clamp(e - span * (i / segs), 0, 1)))
    ctx.lineCap = 'round'
    for (let i = 0; i < segs; i++) {
      const f = 1 - i / segs
      ctx.strokeStyle = mixHex(curCol, '#ffffff', f * 0.45)
      ctx.globalAlpha = 0.8 * f * f * baseAlpha
      ctx.lineWidth = 1.35 * f + 0.4
      ctx.beginPath()
      ctx.moveTo(pts[i][0], pts[i][1])
      ctx.lineTo(pts[i + 1][0], pts[i + 1][1])
      ctx.stroke()
    }
    const [hx0, hy0] = pts[0]
    blit(ctx, glowS(spriteCol, dpr), hx0, hy0, 26, 0.52 * baseAlpha)
    blit(ctx, pinS(spriteCol, dpr), hx0, hy0, 13, 0.95 * baseAlpha)
    for (let s = 1; s <= 3; s++) {
      const [px, py] = qxy(clamp(e - 0.045 * s, 0, 1))
      const jit = (hash01(`${burst.workerId}${s}${Math.floor(T * 10)}`) - 0.5) * 4
      blit(ctx, pinS(spriteCol, dpr), px + nx * jit, py + ny * jit, 7 - s, 0.55 * (1 - s / 4) * baseAlpha)
    }
  }
  if (p >= 0.72) {
    const q = clamp((p - 0.72) / 0.28, 0, 1)
    blit(ctx, glowS(burst.color, dpr), ex, ey, 22 + q * 18, Math.sin(q * Math.PI) * 0.68 * baseAlpha)
    ctx.strokeStyle = mixHex(burst.color, '#ffffff', 0.35)
    ctx.lineWidth = 1.05
    ctx.globalAlpha = 0.82 * (1 - q) * baseAlpha
    ctx.beginPath()
    ctx.arc(ex, ey, 3 + q * 15, 0, TAU)
    ctx.stroke()
    const px = liveParent?.x ?? 0
    const py = liveParent?.y ?? 0
    const ix = ex + (px - ex) * q
    const iy = ey + (py - ey) * q
    blit(ctx, pinS(NEURAL_PALETTE.lead, dpr), ix, iy, 11, 0.9 * Math.sin(q * Math.PI) * baseAlpha)
  }
  ctx.restore()
}

function drawOrbLifecycleBursts(
  ctx: CanvasRenderingContext2D,
  scene: OrbConstellationScene,
  leadBursts: readonly OrbLeadBurst[],
  workerBursts: readonly OrbWorkerBurst[],
  T: number,
  dpr: number,
  baseAlpha: number,
): void {
  if (workerBursts.length) {
    for (const wb of workerBursts) drawOrbWorkerBurst(ctx, wb, scene, T, dpr, baseAlpha)
  }
  if (leadBursts.length) {
    for (const burst of leadBursts) {
      const target = scene.byId.get(burst.leadId)
      const bx = target ? target.x : burst.x
      const by = target ? target.y : burst.y
      if (bx === undefined || by === undefined) continue
      const effScale = target ? Math.max(0.55, target.orbitScale) : 0.78
      const burstR = target ? 44 * Math.max(0.65, target.orbitScale) : 42
      drawLeadBurst(ctx, bx, by, burstR, effScale, burst.effect, T, dpr, baseAlpha)
    }
  }
}

function crystalGlassOrbSprite(
  key: string,
  dpr: number,
  opts: {
    interiorStops: ReadonlyArray<readonly [number, string]>
    rimStops: ReadonlyArray<readonly [number, string]>
    withSheen: boolean
  },
) {
  return offscreenSprite(key, 228, 228, dpr, (g, s) => {
    const r = s / 2
    const glassR = r * 0.88

    // Tight ambient drop-shadow lifting the sphere off bright wallpapers without grey feathering
    const shadow = g.createRadialGradient(r, r, glassR - 1, r, r, glassR + 6.5)
    shadow.addColorStop(0, 'rgba(6, 10, 18, 0.22)')
    shadow.addColorStop(0.45, 'rgba(6, 10, 18, 0.08)')
    shadow.addColorStop(1, 'rgba(6, 10, 18, 0)')
    g.fillStyle = shadow
    g.fillRect(0, 0, s, s)

    // Clipped smoked crystal interior matching the Dock translucent glass surface
    g.save()
    g.beginPath()
    g.arc(r, r, glassR, 0, TAU)
    g.clip()
    const gr = g.createRadialGradient(r - glassR * 0.16, r - glassR * 0.2, glassR * 0.05, r, r, glassR)
    for (const [offset, color] of opts.interiorStops) gr.addColorStop(offset, color)
    g.fillStyle = gr
    g.fillRect(0, 0, s, s)
    if (opts.withSheen) {
      const sheen = g.createLinearGradient(r, r - glassR, r, r - glassR * 0.25)
      sheen.addColorStop(0, 'rgba(215, 236, 255, 0.09)')
      sheen.addColorStop(0.55, 'rgba(200, 225, 255, 0.025)')
      sheen.addColorStop(1, 'rgba(200, 225, 255, 0)')
      g.fillStyle = sheen
      g.fillRect(0, 0, s, s)
    }
    g.restore()

    // Precision outer micro-bevel and inner frosted hairline rim matching the Dock edge
    g.strokeStyle = 'rgba(6, 10, 16, 0.28)'
    g.lineWidth = 1
    g.beginPath()
    g.arc(r, r, glassR + 0.5, 0, TAU)
    g.stroke()

    const rim = g.createLinearGradient(r, r - glassR, r, r + glassR)
    for (const [offset, color] of opts.rimStops) rim.addColorStop(offset, color)
    g.strokeStyle = rim
    g.lineWidth = 1
    g.beginPath()
    g.arc(r, r, glassR - 0.5, 0, TAU)
    g.stroke()
  })
}

/**
 * Smoked Crystal Glass Sphere (default): crisp glass edge enclosing the shell and sonar rings,
 * keeping translucent depth on wallpapers and zero grey soot smudge on bright windows.
 */
function orbLensS(dpr: number) {
  return crystalGlassOrbSprite('orbOpticalLens', dpr, {
    interiorStops: [
      [0, 'rgba(15, 21, 32, 0.82)'],
      [0.58, 'rgba(10, 14, 22, 0.84)'],
      [0.88, 'rgba(9, 13, 21, 0.88)'],
      [1, 'rgba(16, 23, 36, 0.92)'],
    ],
    rimStops: [
      [0, 'rgba(225, 240, 255, 0.26)'],
      [0.45, 'rgba(190, 220, 255, 0.10)'],
      [0.85, 'rgba(175, 210, 248, 0.09)'],
      [1, 'rgba(205, 232, 255, 0.16)'],
    ],
    withSheen: true,
  })
}

/**
 * Orb-only dark glass disc: deep obsidian crystal fill with a precision frosted hairline rim,
 * maximizing additive filament contrast on bright wallpapers with zero grey feathering.
 */
function orbSmokeS(dpr: number) {
  return crystalGlassOrbSprite('orbGlassDisc', dpr, {
    interiorStops: [
      [0, 'rgba(9, 13, 22, 0.96)'],
      [0.72, 'rgba(7, 11, 19, 0.97)'],
      [1, 'rgba(11, 16, 26, 0.98)'],
    ],
    rimStops: [
      [0, 'rgba(205, 232, 255, 0.22)'],
      [0.5, 'rgba(180, 215, 250, 0.09)'],
      [1, 'rgba(190, 225, 255, 0.14)'],
    ],
    withSheen: false,
  })
}
/** Smoked crystal glass or opaque dark glass sphere behind the Orb so additive colored filaments glow vividly on any wallpaper. */
export function drawOrbBackdrop(ctx: CanvasRenderingContext2D, standby: boolean, dpr: number, density = 1, solid = true): void {
  const alpha = ctx.globalAlpha
  ctx.globalCompositeOperation = 'source-over'
  if (solid) {
    blit(ctx, orbSmokeS(dpr), 0, 0, standby ? 198 : 212, density * (standby ? 0.92 : 1))
  } else {
    blit(ctx, orbLensS(dpr), 0, 0, standby ? 198 : 212, density * (standby ? 0.90 : 1))
  }
  ctx.globalAlpha = alpha
}

/** Two sonar rings leave the shell rim while the bass is strong; nothing is drawn in silence. */
export function orbSonarRings(T: number, bass: number): Array<{ r: number; alpha: number }> {
  const b = clamp(bass, 0, 1)
  if (b < 0.06) return []
  const rings: Array<{ r: number; alpha: number }> = []
  for (let i = 0; i < 2; i++) {
    const p = (T * 0.85 + i * 0.5) % 1
    rings.push({ r: SHELL_R * (1.04 + p * 0.3), alpha: (1 - p) * Math.min(0.75, 0.18 + b * 0.75) })
  }
  return rings
}

/** Sonar rings carry the spectrum: nine coloured arcs (same palette as the ridge sparks), each lit by its band, slowly turning. */
function drawOrbSonar(ctx: CanvasRenderingContext2D, T: number, bass: number, bands: readonly number[] | null, baseAlpha: number): void {
  const rings = orbSonarRings(T, bass)
  if (!rings.length) return
  const n = ORB_SPARK_COLORS.length
  const step = TAU / n
  const turn = T * 0.25
  ctx.globalCompositeOperation = 'lighter'
  ctx.lineWidth = 1.6
  ctx.lineCap = 'round'
  ctx.setLineDash([])
  for (const ring of rings) {
    for (let i = 0; i < n; i++) {
      const level = clamp(bands?.[i] ?? bass, 0, 1)
      ctx.strokeStyle = ORB_SPARK_COLORS[i]
      ctx.globalAlpha = baseAlpha * ring.alpha * (0.35 + 0.65 * level)
      ctx.beginPath()
      ctx.arc(0, 0, ring.r, turn + i * step, turn + (i + 1) * step + 0.02)
      ctx.stroke()
    }
  }
}
export function drawOrbConstellation(
  ctx: CanvasRenderingContext2D,
  scene: OrbConstellationScene,
  time: number | null,
  hovered: string | null,
  dpr = 1,
  viewTiltX = 0,
  viewTiltY = 0,
  leadBursts: readonly OrbLeadBurst[] = [],
  hoverGlow = 0,
  workerBursts: readonly OrbWorkerBurst[] = [],
  audioBass = 0,
  audioBands: readonly number[] | null = null,
  withBackdrop: boolean | 'dark' | 'lens' | 'none' = true,
): void {
  const focus = hovered ? scene.byId.get(hovered) : undefined
  const live = time !== null
  const T = live ? time : STILL_T
  stepOrbConstellation(scene, time, viewTiltX, viewTiltY, live ? audioBands : null)

  ctx.save()
  const baseAlpha = ctx.globalAlpha

  // 0. Solid dark glass disc or soft smoked optical lens for vibrant additive filaments on any wallpaper
  ctx.globalCompositeOperation = 'source-over'
  if (withBackdrop !== false && withBackdrop !== 'none') {
    drawOrbBackdrop(ctx, scene.standby, dpr, baseAlpha, withBackdrop !== 'lens')
  }

  if (scene.standby) {
    drawOrbShellHalf(ctx, scene, T, live, undefined, baseAlpha, dpr, 'back', hoverGlow)
    drawOrbStandbyCore(ctx, T, live, baseAlpha, dpr, hoverGlow, audioBass)
    drawOrbShellHalf(ctx, scene, T, live, undefined, baseAlpha, dpr, 'front', hoverGlow)
    drawOrbLifecycleBursts(ctx, scene, leadBursts, workerBursts, T, dpr, baseAlpha)
    if (live) drawOrbSonar(ctx, T, audioBass, audioBands, baseAlpha)
    ctx.restore()
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = baseAlpha
    return
  }

  // 1-3. Back orbital tracks -> back outer swarm -> back geodesic shell
  drawOrbOrbitalTracks(ctx, scene, T, live, baseAlpha, 'back', viewTiltX, viewTiltY)
  drawOrbOuterPass(ctx, scene, T, live, focus, baseAlpha, dpr, 'back', viewTiltX, viewTiltY)
  drawOrbShellHalf(ctx, scene, T, live, focus, baseAlpha, dpr, 'back', hoverGlow)

  // 4. Unified Multi-Lead 3D Core + cross-session tethers
  drawOrbCoreLeads(ctx, scene, T, live, focus, baseAlpha, dpr)

  // 5-7. Front geodesic shell -> front orbital tracks -> front outer swarm -> pinned cross-session tethers
  drawOrbShellHalf(ctx, scene, T, live, focus, baseAlpha, dpr, 'front', hoverGlow)
  drawOrbOrbitalTracks(ctx, scene, T, live, baseAlpha, 'front', viewTiltX, viewTiltY)
  drawOrbOuterPass(ctx, scene, T, live, focus, baseAlpha, dpr, 'front', viewTiltX, viewTiltY)
  drawOrbCrossEdges(ctx, scene, T, live, focus, baseAlpha, dpr)

  // 8. Lead & Sub-agent start / finish / failure lifecycle bursts
  drawOrbLifecycleBursts(ctx, scene, leadBursts, workerBursts, T, dpr, baseAlpha)
  if (live) drawOrbSonar(ctx, T, audioBass, audioBands, baseAlpha)

  // 9. Hover delegation beam + glass pill callout
  if (focus) drawHoverFocusCallout(ctx, scene, focus, baseAlpha, dpr)

  ctx.restore()
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = baseAlpha
}

function nearestHit(candidates: OrbPoint[], x: number, y: number, pad: number): OrbPoint | undefined {
  let best: OrbPoint | undefined
  let bestDist = Infinity
  for (const p of candidates) {
    if (p.decorative) continue
    const d = Math.hypot(p.x - x, p.y - y)
    const hitR = p.radius * Math.max(0.85, p.orbitScale) + pad
    if (d <= hitR && d < bestDist) {
      bestDist = d
      best = p
    }
  }
  return best
}

export function hitOrbConstellation(scene: OrbConstellationScene, x: number, y: number): OrbGraphAgent | null {
  const frontPinned = [...scene.orbitWorkers, ...scene.shellWorkers]
    .filter(p => Boolean(p.pinnedBy) && p.z >= 0)
    .sort((a, b) => b.z - a.z)
  const hitFrontPinned = nearestHit(frontPinned, x, y, 7)
  if (hitFrontPinned) return hitFrontPinned.agent

  const frontOrbit = scene.orbitWorkers.filter(p => p.z >= 0).sort((a, b) => b.z - a.z)
  const hitFrontOrbit = nearestHit(frontOrbit, x, y, 6)
  if (hitFrontOrbit) return hitFrontOrbit.agent

  const frontShell = scene.shellWorkers.filter(p => p.z >= 0).sort((a, b) => b.z - a.z)
  const hitFrontShell = nearestHit(frontShell, x, y, 6)
  if (hitFrontShell) return hitFrontShell.agent

  const hitCore = nearestHit([...scene.core].sort((a, b) => b.z - a.z), x, y, 5)
  if (hitCore) return hitCore.agent

  const backOrbit = scene.orbitWorkers.filter(p => p.z < 0).sort((a, b) => b.z - a.z)
  const hitBackOrbit = nearestHit(backOrbit, x, y, 5)
  if (hitBackOrbit) return hitBackOrbit.agent

  const backShell = scene.shellWorkers.filter(p => p.z < 0).sort((a, b) => b.z - a.z)
  const hitBackShell = nearestHit(backShell, x, y, 4.5)
  return hitBackShell?.agent ?? null
}

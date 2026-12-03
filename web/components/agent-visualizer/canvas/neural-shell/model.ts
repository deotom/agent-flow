import { plainToolLabel, teamTitle } from '@/lib/team-model'
import type { TeamActivity, TeamAgentRow, TeamAgentStatus, TeamSnapshot, TeamTaskRow } from '@/lib/team-types'
import type { AnimationMode } from '@/lib/viewer-preferences'
import {
  BRAND_META,
  EMERGE_DURATION_SEC,
  LEAD_COMPLETE_DURATION_SEC,
  LEAD_FAIL_DURATION_SEC,
  LEAD_IGNITE_DURATION_SEC,
  MERGE_DURATION_SEC,
  NEURAL_PALETTE,
  RUNTIME_ORDER,
  STILL_T,
  TAU,
  clamp,
  hash01,
  isAskStatus,
  isMovingStatus,
  orbitPoint3D,
  prng,
  resolveBrand,
  statusColor,
  type LeadTransition,
  type MergeTransition,
  type NeuralActivity,
  type NeuralBrand,
  type NeuralCounts,
  type NeuralLink,
  type NeuralModel,
  type NeuralMotion,
  type NeuralNode,
  type NeuralRenderState,
  type NeuralShellChord,
  type NeuralShellEdge,
  type NeuralShellGeometry,
  type NeuralShellMote,
  type NeuralStatus,
  type NeuralViewport,
} from './types'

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
        orbitIncX: 0.72,
        orbitIncY: 0,
        orbitDir: 1,
        orbitSpd: 1,
        orbitZ: 0,
        orbitScale: 1,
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
      orbitIncX: 0.72,
      orbitIncY: 0,
      orbitDir: 1,
      orbitSpd: 1,
      orbitZ: 0,
      orbitScale: 1,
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
      orbitIncX: 0.72,
      orbitIncY: 0,
      orbitDir: 1,
      orbitSpd: 1,
      orbitZ: 0,
      orbitScale: 1,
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
    crossLinks: snapshot.crossLinks ?? [],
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

  const wrapHalfPi = (a: number) => ((((a + Math.PI * 0.5) % Math.PI) + Math.PI) % Math.PI) - Math.PI * 0.5
  const sessionYaw = hash01(`${model.sessionId}:orbYaw`) * Math.PI
  const nTop = top.length

  let ang = -Math.PI * 0.56
  top.forEach((c, ti) => {
    const span = TAU * subtreeWeight(c) / totalWeight
    const mid = ang + span / 2
    const kids = c.kids.filter(w => staysLive.has(w.id))
    c.baseAng = mid + (hash01(`${c.id}a`) - 0.5) * 0.12

    if (nTop <= 1) {
      const sgn = hash01(`${c.id}is`) >= 0.5 ? 1 : -1
      c.orbitIncX = sgn * (0.94 + hash01(`${c.id}ix`) * 0.42)
      c.orbitIncY = wrapHalfPi(sessionYaw + (hash01(`${c.id}iy`) - 0.5) * Math.PI)
      c.orbitDir = (hash01(`${c.id}od`) >= 0.5 ? 1 : -1) as -1 | 1
    } else if (nTop === 2) {
      c.orbitIncX = ti === 0 ? 0.92 + hash01(`${c.id}ix`) * 0.12 : -(1.22 + hash01(`${c.id}ix`) * 0.14)
      c.orbitIncY = wrapHalfPi(sessionYaw + ti * (Math.PI * 0.5) + (hash01(`${c.id}iy`) - 0.5) * 0.24)
      c.orbitDir = (ti === 0 ? 1 : -1) as -1 | 1
    } else {
      const sgn = ti % 2 === 0 ? 1 : -1
      const jitterSpan = Math.min(0.22, (Math.PI / nTop) * 0.35)
      c.orbitIncX = sgn * (0.92 + (ti % 3) * 0.16 + hash01(`${c.id}ix`) * 0.1)
      c.orbitIncY = wrapHalfPi(sessionYaw + (ti / nTop) * Math.PI + (hash01(`${c.id}iy`) - 0.5) * jitterSpan)
      c.orbitDir = sgn as -1 | 1
    }
    c.orbitSpd = 0.85 + hash01(`${c.id}sp`) * 0.65

    if (kids.length) {
      c.kind = 'sub'
      c.r = 9.5 * k
      c.orbitF = (narrow ? 0.58 : 0.52) * (1 + (hash01(`${c.id}f`) - 0.5) * 0.08)
      c.wobbleAmp = 0
      kids.forEach((w, i) => {
        w.kind = 'worker'
        w.r = (isAskStatus(w.status) ? 9.5 : 8) * k
        w.baseAng = mid + (kids.length === 1 ? 0 : (i / (kids.length - 1) - 0.5) * span * 0.72) + (hash01(`${w.id}a`) - 0.5) * 0.08
        if (kids.length === 1) {
          w.orbitF = 0.98 + (hash01(`${w.id}f`) - 0.5) * 0.06
          w.orbitIncX = clamp(Math.abs(c.orbitIncX) + 0.12, 0.92, 1.36) * Math.sign(c.orbitIncX || 1)
          w.orbitIncY = wrapHalfPi(c.orbitIncY + 0.22)
        } else if (kids.length === 2) {
          w.orbitF = (i === 0 ? 0.86 : 1.04) + (hash01(`${w.id}f`) - 0.5) * 0.03
          w.orbitIncX = (i === 0 ? 1 : -1) * (i === 0 ? 0.92 + hash01(`${w.id}ix`) * 0.1 : 1.2 + hash01(`${w.id}ix`) * 0.14)
          w.orbitIncY = wrapHalfPi(c.orbitIncY + (i === 0 ? -0.52 : 0.52))
        } else {
          w.orbitF = 0.84 + (i / (kids.length - 1)) * 0.22 + (hash01(`${w.id}f`) - 0.5) * 0.03
          w.orbitIncX = (i % 2 === 0 ? 1 : -1) * (i % 2 === 0 ? 0.92 + hash01(`${w.id}ix`) * 0.1 : 1.2 + hash01(`${w.id}ix`) * 0.14)
          w.orbitIncY = wrapHalfPi(c.orbitIncY + (i / kids.length) * Math.PI - Math.PI * 0.5)
        }
        w.orbitDir = kids.length === 1 ? c.orbitDir : ((i % 2 === 0 ? 1 : -1) as -1 | 1)
        w.orbitSpd = c.orbitSpd
        w.wobbleAmp = 0.045
        w.wobbleSpd = 0.45 + hash01(`${w.id}wb`) * 0.25
        w.wobblePh = hash01(`${w.id}wp`) * TAU
      })
    } else {
      c.kind = 'worker'
      c.r = (isAskStatus(c.status) ? 9.5 : 8) * k
      if (nTop <= 1) {
        c.orbitF = 0.94 + hash01(`${c.id}f`) * 0.1
      } else if (nTop === 2) {
        c.orbitF = (ti === 0 ? 0.85 : 1.04) + (hash01(`${c.id}f`) - 0.5) * 0.03
      } else {
        const band = ((ti * 2) % nTop) / Math.max(1, nTop - 1)
        c.orbitF = 0.82 + band * 0.24 + (hash01(`${c.id}f`) - 0.5) * 0.03
      }
      c.wobbleAmp = 0
    }
    ang += span
  })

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
    viewTiltX: sameSession ? prev!.viewTiltX : 0,
    viewTiltY: sameSession ? prev!.viewTiltY : 0,
    orbitPhase: sameSession ? prev!.orbitPhase : 0,
    orbitVel: sameSession ? prev!.orbitVel : 0,
    corePulse: sameSession ? prev!.corePulse : 0,
    merges: sameSession ? prev!.merges : [],
    emerges: sameSession ? prev!.emerges : [],
    leadEffects: sameSession ? [...prev!.leadEffects] : [],
    tidalPull: null,
    siphonIn: null,
  }

  updateNeuralOrbits(state, STILL_T, false)
  return state
}

export function updateNeuralOrbits(state: NeuralRenderState, T: number, live: boolean): void {
  const { model, cx, cy, rx, ry, narrow, k, orbitPhase, viewTiltX, viewTiltY } = state
  for (const n of model.live) {
    if (n.kind === 'lead') {
      n.x = cx
      n.y = cy
      n.orbitZ = 0
      n.orbitScale = 1
      continue
    }
    const wobble = live && n.wobbleAmp ? Math.sin(T * n.wobbleSpd + n.wobblePh) * n.wobbleAmp : 0
    n.curAng = n.baseAng + orbitPhase * n.orbitDir * n.orbitSpd + wobble
    const effIncY = n.orbitIncY + (live ? Math.sin(T * 0.24 + n.ph) * 0.14 : 0)
    ;[n.x, n.y, n.orbitZ, n.orbitScale] = orbitPoint3D(cx, cy, rx, ry, narrow, n.orbitF, n.orbitIncX, effIncY, n.curAng, viewTiltX, viewTiltY)
  }

  for (const l of model.links) {
    const p = l.p, n = l.n
    const dx = n.x - p.x, dy = n.y - p.y, len = Math.hypot(dx, dy) || 1
    const ux = dx / len, uy = dy / len
    const pad0 = p.kind === 'lead' ? 13 * k : p.r * p.orbitScale + 3
    const pad1 = n.r * n.orbitScale + 4
    l.x0 = p.x + ux * pad0
    l.y0 = p.y + uy * pad0
    l.x1 = n.x - ux * pad1
    l.y1 = n.y - uy * pad1
    l.len = Math.hypot(l.x1 - l.x0, l.y1 - l.y0)
    l.nx = -uy * l.side
    l.ny = ux * l.side
  }
}

function makeLeadTransition(kind: LeadTransition['kind'], lead: NeuralNode, T: number): LeadTransition {
  const brandCol = BRAND_META[lead.brand].primary
  if (kind === 'ignite') {
    return {
      kind,
      p: 0,
      color: brandCol,
      accent: statusColor(lead.status),
      seed: hash01(`${lead.id}:ig:${Math.floor(T * 10)}`),
    }
  }
  if (kind === 'complete') {
    return {
      kind,
      p: 0,
      color: NEURAL_PALETTE.call,
      accent: brandCol,
      seed: hash01(`${lead.id}:cp:${Math.floor(T * 10)}`),
    }
  }
  return {
    kind: 'fail',
    p: 0,
    color: NEURAL_PALETTE.fail,
    accent: NEURAL_PALETTE.ask,
    seed: hash01(`${lead.id}:fl:${Math.floor(T * 10)}`),
  }
}

export function detectSettledTransitions(
  prevState: NeuralRenderState | null,
  nextState: NeuralRenderState,
  T: number,
  live: boolean,
  animated: boolean,
  opts?: { spawnAsNew?: boolean },
): void {
  if (!animated) {
    nextState.merges = []
    nextState.emerges = []
    nextState.leadEffects = []
    return
  }

  if (!prevState || prevState.model.sessionId !== nextState.model.sessionId) {
    nextState.merges = []
    nextState.emerges = []
    nextState.leadEffects = []
    if (opts?.spawnAsNew && nextState.model.hasMotion) {
      nextState.leadEffects.push(makeLeadTransition('ignite', nextState.model.lead, T))
      nextState.corePulse = Math.max(nextState.corePulse, 0.98)
      for (const n of nextState.model.live) {
        if (n.kind === 'lead' || !isMovingStatus(n.status)) continue
        nextState.emerges.push({
          id: n.id,
          node: n,
          startX: nextState.cx,
          startY: nextState.cy,
          color: statusColor(n.status),
          p: 0,
        })
      }
    }
    return
  }

  const prevLead = prevState.model.lead
  const nextLead = nextState.model.lead
  const prevActive = prevState.model.leadActive
  const nextActive = nextState.model.leadActive
  const pushLeadEffect = (effect: LeadTransition) => {
    if (nextState.leadEffects.length >= 3) nextState.leadEffects.shift()
    nextState.leadEffects.push(effect)
  }
  if (!prevActive && nextActive) {
    pushLeadEffect(makeLeadTransition('ignite', nextLead, T))
    nextState.corePulse = Math.max(nextState.corePulse, 0.95)
  } else if (prevActive && !nextActive && nextLead.status !== 'failed') {
    pushLeadEffect(makeLeadTransition('complete', nextLead, T))
  } else if (prevLead.status !== 'failed' && nextLead.status === 'failed') {
    pushLeadEffect(makeLeadTransition('fail', nextLead, T))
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

  for (let i = nextState.merges.length - 1; i >= 0; i--) {
    const m = nextState.merges[i]
    const nextNode = nextState.model.byId.get(m.id)
    if (!nextNode || nextNode.kind !== 'dust') {
      nextState.merges.splice(i, 1)
      continue
    }
    attachToShell(m, nextNode, m.vert.vx, m.vert.vy, m.vert.vz)
  }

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

  for (const prevNode of prevState.model.live) {
    if (prevNode.kind === 'lead') continue
    if (!isMovingStatus(prevNode.status) && prevNode.status !== 'sent') continue
    const nextNode = nextState.model.byId.get(prevNode.id)
    if (!nextNode || nextNode.kind !== 'dust' || nextNode.merging) continue
    if (nextState.merges.some(m => m.id === prevNode.id)) continue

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

  // Brand-new sub-agents entering directly into outer orbit launch smoothly from their Lead/Parent
  for (const nextNode of nextState.model.live) {
    if (nextNode.kind === 'lead') continue
    if (prevState.model.byId.has(nextNode.id)) continue
    if (nextState.emerges.some(em => em.id === nextNode.id)) continue
    const parent =
      (nextNode.parentId ? prevState.model.byId.get(nextNode.parentId) ?? nextState.model.byId.get(nextNode.parentId) : undefined)
      ?? nextState.model.lead
    nextState.emerges.push({
      id: nextNode.id,
      node: nextNode,
      startX: parent?.x || nextState.cx,
      startY: parent?.y || nextState.cy,
      color: statusColor(nextNode.status),
      p: 0,
    })
    nextState.corePulse = Math.max(nextState.corePulse, 0.72)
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
  const targetVel = braked ? 0 : motion === 'low' ? 0.22 : 0.46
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

  for (let i = state.leadEffects.length - 1; i >= 0; i--) {
    const ef = state.leadEffects[i]
    const dur =
      ef.kind === 'complete'
        ? LEAD_COMPLETE_DURATION_SEC
        : ef.kind === 'fail'
        ? LEAD_FAIL_DURATION_SEC
        : LEAD_IGNITE_DURATION_SEC
    const prevP = ef.p
    ef.p += dtSec / dur
    if (ef.kind === 'complete' && prevP < 0.48 && ef.p >= 0.48) {
      state.corePulse = Math.max(state.corePulse, 0.92)
    }
    if (ef.p >= 1) state.leadEffects.splice(i, 1)
  }
}

export function lineage(model: NeuralModel, focusId: string | null): Set<string> | null {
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

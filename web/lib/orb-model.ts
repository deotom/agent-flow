/**
 * Orb mode: the whole workspace at a glance in a small floating constellation orb.
 * Pure selection, cross-session graph, and summary logic; drawing lives in components/orb.
 */
import { resolveBrand, type NeuralBrand } from '../components/agent-visualizer/canvas/neural-shell/types'
import { buildTeamView, compareTeamTaskRecency, isWorking, statusText } from './team-model'
import type { AgentRuntime, TeamAgentRow, TeamAgentStatus, TeamCrossLink, TeamSnapshot, TeamTaskRow } from './team-types'

export const ORB_MAX_DOTS = 8

export interface OrbDot { id: string; status: TeamAgentStatus; working: boolean; name: string; runtime: AgentRuntime | null }
export interface OrbSummary {
  snapshot: TeamSnapshot
  /** Workers in the open team, working ones first, at most ORB_MAX_DOTS. */
  dots: OrbDot[]
  /** Open workers beyond the dots. */
  overflow: number
  /** Something needs the user (waiting) or went wrong (failed). Waiting outranks failed. */
  alert: 'waiting' | 'failed' | null
  /** One line: lead status and how many workers are working. */
  line: string
  /** Whether anything is moving, so an idle orb can redraw slowly. */
  busy: boolean
}

export interface OrbTeamNode {
  sessionId: string
  title: string
  project: string | null
  brand: NeuralBrand
  leadStatus: TeamAgentStatus
  alert: 'waiting' | 'failed' | null
  working: number
  needsYou: number
  failed: number
  settled: number
  totalWorkers: number
  busy: boolean
  activeWorkers: Array<{ id: string; name: string; status: TeamAgentStatus; brand: NeuralBrand }>
}

export interface OrbCrossEdge {
  fromSessionId: string
  toSessionId: string
  kind: TeamCrossLink['kind']
}

export interface OrbOverview {
  primary: TeamSnapshot | null
  teams: OrbTeamNode[]
  totalTeams: number
  workingTeams: number
  totalWorkingWorkers: number
  totalNeedsYou: number
  totalFailed: number
  alert: 'waiting' | 'failed' | null
  dots: OrbDot[]
  overflow: number
  crossEdges: OrbCrossEdge[]
  busy: boolean
  line: string
}

/** The locked team when the user locked one, otherwise the active team that changed last. */
export function pickOrbTeam(snapshots: Record<string, TeamSnapshot>, preferred: string | null): TeamSnapshot | null {
  if (preferred && snapshots[preferred]) return snapshots[preferred]
  const teams = Object.values(snapshots)
  teams.sort((a, b) => Number(b.active) - Number(a.active) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  return teams[0] ?? null
}

export function orbSummary(snapshot: TeamSnapshot): OrbSummary {
  const view = buildTeamView(snapshot, 'active')
  const workers = view.rows.filter(row => row.agent.role !== 'lead').map(row => row.agent)
  workers.sort((a, b) => Number(isWorking(b.status)) - Number(isWorking(a.status)))
  const dots = workers.slice(0, ORB_MAX_DOTS).map(agent => ({ id: agent.id, status: agent.status, working: isWorking(agent.status), name: agent.name, runtime: agent.runtime }))
  const kinds = new Set(view.attention.map(item => item.kind))
  const alert = kinds.has('waiting') ? 'waiting' : kinds.has('failed') ? 'failed' : null
  const working = workers.filter(agent => isWorking(agent.status)).length
  const lead = view.lead
  const leadText = lead ? statusText(lead).toLowerCase() : 'no lead'
  const line = working > 0 ? `› ${leadText} · ${working} working` : `› ${leadText}`
  const busy = alert === 'waiting' || working > 0 || (lead ? isWorking(lead.status) : false)
  return { snapshot, dots, overflow: Math.max(0, workers.length - dots.length), alert, line, busy }
}

const isWaitingStatus = (st: TeamAgentStatus) => st === 'waiting_approval' || st === 'waiting_input'
const CROSS_RANK: Record<TeamCrossLink['kind'], number> = { send: 3, wait: 2, read: 1 }

export function orbOverview(snapshots: Record<string, TeamSnapshot>, preferred: string | null): OrbOverview {
  const primary = pickOrbTeam(snapshots, preferred)
  const list = Object.values(snapshots)
  if (!primary || !list.length) {
    return {
      primary: null,
      teams: [],
      totalTeams: 0,
      workingTeams: 0,
      totalWorkingWorkers: 0,
      totalNeedsYou: 0,
      totalFailed: 0,
      alert: null,
      dots: [],
      overflow: 0,
      crossEdges: [],
      busy: false,
      line: '› no team',
    }
  }

  const metaBySession = new Map<string, { node: OrbTeamNode; summary: OrbSummary; updatedAt: number; returningCount: number }>()
  for (const snap of list) {
    const summary = orbSummary(snap)
    const view = buildTeamView(snap, 'active')
    const lead = view.lead ?? snap.agents.find(a => a.role === 'lead' || !a.parentId) ?? snap.agents[0]
    const latestTasks = new Map<string, TeamTaskRow>()
    for (const t of snap.tasks) {
      const prev = latestTasks.get(t.childId)
      if (!prev || compareTeamTaskRecency(t, prev) <= 0) latestTasks.set(t.childId, t)
    }
    let returningCount = 0
    for (const agent of snap.agents) {
      if (lead && agent.id === lead.id) continue
      if (agent.status === 'done' && latestTasks.get(agent.id)?.delivery === 'delivered') returningCount++
    }
    const openWorkers = view.rows.filter(r => !lead || r.agent.id !== lead.id).map(r => r.agent)
    const sortedActive = [...openWorkers].sort((a, b) =>
      Number(isWaitingStatus(b.status)) - Number(isWaitingStatus(a.status))
      || Number(isWorking(b.status)) - Number(isWorking(a.status))
      || Number(b.status === 'failed') - Number(a.status === 'failed'),
    )
    const totalWorkers = Math.max(0, snap.agents.length - (lead ? 1 : 0))
    const working = openWorkers.filter(a => isWorking(a.status)).length
    const needsYou = snap.agents.filter(a => isWaitingStatus(a.status)).length
    const failed = summary.alert === 'failed' ? openWorkers.filter(a => a.status === 'failed').length || 1 : 0
    const settled = Math.max(0, totalWorkers - openWorkers.length)
    const busy = summary.busy || returningCount > 0
    const leadStatus: TeamAgentStatus = lead?.status ?? 'idle'
    const brand: NeuralBrand = lead ? resolveBrand(lead.runtime, lead.model) : 'generic'
    const node: OrbTeamNode = {
      sessionId: snap.sessionId,
      title: snap.title || 'Untitled team',
      project: snap.project?.trim() || null,
      brand,
      leadStatus,
      alert: needsYou > 0 ? 'waiting' : summary.alert,
      working,
      needsYou,
      failed,
      settled,
      totalWorkers,
      busy,
      activeWorkers: sortedActive.slice(0, 6).map(a => ({
        id: a.id,
        name: a.name,
        status: a.status,
        brand: resolveBrand(a.runtime, a.model),
      })),
    }
    metaBySession.set(snap.sessionId, { node, summary, updatedAt: snap.updatedAt ?? 0, returningCount })
  }

  const allMeta = [...metaBySession.values()]
  const busyMeta = allMeta.filter(m => m.node.busy)
  const linkedPartnerIds = new Set<string>()
  for (const m of busyMeta) {
    for (const link of snapshots[m.node.sessionId]?.crossLinks ?? []) {
      if (link.fromSessionId === m.node.sessionId && metaBySession.has(link.toSessionId)) linkedPartnerIds.add(link.toSessionId)
      if (link.toSessionId === m.node.sessionId && link.kind !== 'read' && metaBySession.has(link.fromSessionId)) linkedPartnerIds.add(link.fromSessionId)
    }
  }

  let selectedMeta = allMeta.filter(m => m.node.busy || linkedPartnerIds.has(m.node.sessionId))
  const workingTeams = busyMeta.length
  const sortMeta = (a: (typeof allMeta)[number], b: (typeof allMeta)[number]) =>
    Number(b.node.needsYou > 0) - Number(a.node.needsYou > 0)
    || Number(b.node.busy) - Number(a.node.busy)
    || b.updatedAt - a.updatedAt
    || a.node.sessionId.localeCompare(b.node.sessionId)

  if (selectedMeta.length > 0) {
    selectedMeta.sort(sortMeta)
    selectedMeta = selectedMeta.slice(0, 6)
  } else {
    selectedMeta = [...allMeta].sort(sortMeta).slice(0, 4)
  }

  const teams = selectedMeta.map(m => m.node)
  const shownIds = new Set(teams.map(t => t.sessionId))

  const crossMap = new Map<string, OrbCrossEdge>()
  for (const t of teams) {
    for (const link of snapshots[t.sessionId]?.crossLinks ?? []) {
      if (!shownIds.has(link.fromSessionId) || !shownIds.has(link.toSessionId) || link.fromSessionId === link.toSessionId) continue
      const key = `${link.fromSessionId}|${link.toSessionId}`
      const prev = crossMap.get(key)
      if (!prev || CROSS_RANK[link.kind] > CROSS_RANK[prev.kind]) {
        crossMap.set(key, {
          fromSessionId: link.fromSessionId,
          toSessionId: link.toSessionId,
          kind: link.kind,
        })
      }
    }
  }
  const crossEdges = [...crossMap.values()]

  const totalWorkingWorkers = allMeta.reduce((sum, m) => sum + m.node.working, 0)
  const totalNeedsYou = allMeta.reduce((sum, m) => sum + m.node.needsYou, 0)
  const totalFailed = allMeta.reduce((sum, m) => sum + (m.node.alert === 'failed' ? 1 : 0), 0)
  const alert: OrbOverview['alert'] = totalNeedsYou > 0 ? 'waiting' : totalFailed > 0 ? 'failed' : null
  const busy = teams.some(t => t.busy)

  let dots: OrbDot[] = []
  let overflow = 0
  if (teams.length === 1) {
    const singleSummary = metaBySession.get(teams[0].sessionId)?.summary
    dots = singleSummary?.dots ?? []
    overflow = singleSummary?.overflow ?? 0
  } else {
    const candidates: Array<{ dot: OrbDot; rank: number }> = []
    for (const t of teams) {
      const snap = snapshots[t.sessionId]
      const view = buildTeamView(snap, 'active')
      const lead = view.lead
      const workers = view.rows.filter(r => !lead || r.agent.id !== lead.id).map(r => r.agent)
      if (workers.length > 0) {
        for (const w of workers) {
          const rank = isWaitingStatus(w.status) ? 4 : isWorking(w.status) ? 3 : w.status === 'failed' ? 2 : 1
          candidates.push({
            rank,
            dot: {
              id: `${t.sessionId}:${w.id}`,
              status: w.status,
              working: isWorking(w.status),
              name: `${t.title} · ${w.name}`,
              runtime: w.runtime,
            },
          })
        }
      } else if (lead) {
        const rank = isWaitingStatus(lead.status) ? 4 : isWorking(lead.status) ? 3 : lead.status === 'failed' ? 2 : 1
        candidates.push({
          rank,
          dot: {
            id: `${t.sessionId}:${lead.id}`,
            status: lead.status,
            working: isWorking(lead.status),
            name: t.title,
            runtime: lead.runtime,
          },
        })
      }
    }
    candidates.sort((a, b) => b.rank - a.rank)
    dots = candidates.slice(0, ORB_MAX_DOTS).map(c => c.dot)
    overflow = Math.max(0, candidates.length - dots.length)
  }

  let line: string
  if (teams.length === 1) {
    line = metaBySession.get(teams[0].sessionId)!.summary.line
  } else if (workingTeams > 0) {
    line = totalWorkingWorkers > 0
      ? `› ${workingTeams} teams working · ${totalWorkingWorkers} active`
      : `› ${workingTeams} teams live`
  } else {
    line = `› ${allMeta.length} teams idle`
  }

  return {
    primary,
    teams,
    totalTeams: allMeta.length,
    workingTeams,
    totalWorkingWorkers,
    totalNeedsYou,
    totalFailed,
    alert,
    dots,
    overflow,
    crossEdges,
    busy,
    line,
  }
}

export interface OrbGraphAgent extends TeamAgentRow {
  sessionId: string
  teamTitle: string
}

export interface OrbGraphCrossLink {
  fromId: string
  toId: string
  kind: TeamCrossLink['kind']
}

/** Keep every agent in the feed and scope parent IDs to their own session. */
export function buildOrbGraph(
  snapshots: Record<string, TeamSnapshot>,
): { agents: OrbGraphAgent[]; crossLinks: OrbGraphCrossLink[] } | null {
  const agents: OrbGraphAgent[] = []
  const leadIdBySession = new Map<string, string>()
  const agentIds = new Set<string>()
  const ordered = Object.values(snapshots).sort((a, b) => a.sessionId.localeCompare(b.sessionId))
  for (const snapshot of ordered) {
    const lead = snapshot.agents.find(agent => agent.role === 'lead')
      ?? snapshot.agents.find(agent => !agent.parentId)
      ?? snapshot.agents[0]
    if (!lead) continue

    const ids = new Set(snapshot.agents.map(agent => agent.id))
    const scopedId = (id: string) => `${snapshot.sessionId}\0${id}`
    leadIdBySession.set(snapshot.sessionId, scopedId(lead.id))
    for (const agent of snapshot.agents) {
      const isLead = agent === lead || agent.role === 'lead'
      const parent = agent.parentId && agent.parentId !== agent.id && ids.has(agent.parentId)
        ? agent.parentId
        : lead.id
      const id = scopedId(agent.id)
      agentIds.add(id)
      agents.push({
        ...agent,
        id,
        parentId: isLead ? null : scopedId(parent),
        role: isLead ? 'lead' : 'worker',
        sessionId: snapshot.sessionId,
        teamTitle: snapshot.title,
      })
    }
  }
  if (!agents.length) return null

  const dedupCross = new Map<string, OrbGraphCrossLink>()
  for (const snapshot of ordered) {
    for (const link of snapshot.crossLinks ?? []) {
      if (link.fromSessionId === link.toSessionId) continue
      const fromLead = leadIdBySession.get(link.fromSessionId)
      const toLead = leadIdBySession.get(link.toSessionId)
      if (!fromLead || !toLead) continue
      const fromCandidate = `${link.fromSessionId}\0${link.fromAgentId}`
      const toCandidate = `${link.toSessionId}\0${link.toAgentId}`
      const fromId = agentIds.has(fromCandidate) ? fromCandidate : fromLead
      const toId = agentIds.has(toCandidate) ? toCandidate : toLead
      const key = `${fromId}|${toId}`
      const prev = dedupCross.get(key)
      if (!prev || CROSS_RANK[link.kind] > CROSS_RANK[prev.kind]) {
        dedupCross.set(key, { fromId, toId, kind: link.kind })
      }
    }
  }

  return { agents, crossLinks: [...dedupCross.values()] }
}

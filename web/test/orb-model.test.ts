import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { ORB_MAX_DOTS, buildOrbGraph, orbOverview, orbSummary, pickOrbTeam } from '../lib/orb-model'
import { drawOrbBackdrop, drawOrbConstellation, hitOrbConstellation, layoutOrbConstellation, stepOrbConstellation, type OrbLeadBurst, type OrbWorkerBurst } from '../components/orb/orb-constellation'
import { clearNeuralSpriteCaches, deferSoftBlits, type DeferredBlit } from '../components/agent-visualizer/canvas/neural-shell/sprites'
import { teamSnapshotsIn } from '../hooks/use-team-feed'
import type { TeamActivity, TeamAgentRow, TeamSnapshot, TeamTaskRow } from '../lib/team-types'

const agent = (id: string, fields: Partial<TeamAgentRow> = {}): TeamAgentRow => ({
  id, parentId: 'lead', role: 'worker', name: id, runtime: 'codex', model: 'gpt-test', status: 'running', task: null, activities: [],
  requestKind: null, context: null, toolCallCount: 0, hasThread: true, startedAt: 1, updatedAt: 1, completedAt: null, ...fields,
})
const lead = (fields: Partial<TeamAgentRow> = {}) => agent('lead', { parentId: null, role: 'lead', status: 'thinking', ...fields })
const task = (childId: string, fields: Partial<TeamTaskRow> = {}): TeamTaskRow => ({
  id: `t-${childId}`, childId, parentId: 'lead', name: childId, model: null, task: null, result: null, status: 'done', delivery: 'none',
  startedAt: 1, completedAt: 2, updatedAt: 2, ...fields,
})
const team = (agents: TeamAgentRow[] = [], tasks: TeamTaskRow[] = [], fields: Partial<TeamSnapshot> = {}): TeamSnapshot => ({
  sessionId: 't3:x', title: 'x', active: true, updatedAt: 1, agents, tasks, ...fields,
})
const background = (id: string): TeamActivity => ({ id, type: 'background_command', toolName: null, title: null, startedAt: null })

describe('pickOrbTeam chooses the team the orb shows', () => {
  const snapshots = (entries: TeamSnapshot[]) => Object.fromEntries(entries.map(item => [item.sessionId, item]))

  it('returns the preferred team when it exists', () => {
    const a = team([lead()], [], { sessionId: 't3:a', active: false, updatedAt: 1 })
    const b = team([lead()], [], { sessionId: 't3:b', active: true, updatedAt: 9 })
    assert.equal(pickOrbTeam(snapshots([a, b]), 't3:a'), a)
  })

  it('falls back to an active team over an inactive newer one', () => {
    const old = team([lead()], [], { sessionId: 't3:old', active: true, updatedAt: 5 })
    const finished = team([lead()], [], { sessionId: 't3:finished', active: false, updatedAt: 99 })
    assert.equal(pickOrbTeam(snapshots([finished, old]), null), old)
  })

  it('picks the newest updatedAt among active teams', () => {
    const older = team([lead()], [], { sessionId: 't3:older', active: true, updatedAt: 3 })
    const newer = team([lead()], [], { sessionId: 't3:newer', active: true, updatedAt: 7 })
    const finished = team([lead()], [], { sessionId: 't3:finished', active: false, updatedAt: 100 })
    assert.equal(pickOrbTeam(snapshots([older, finished, newer]), null), newer)
  })

  it('returns null when there are no teams', () => {
    assert.equal(pickOrbTeam({}, null), null)
    assert.equal(pickOrbTeam({}, 't3:missing'), null)
  })

  it('ignores a preferred id that is missing and falls back to the best team', () => {
    const only = team([lead()], [], { sessionId: 't3:only', active: true, updatedAt: 2 })
    assert.equal(pickOrbTeam(snapshots([only]), 't3:missing'), only)
  })
})

describe('orbSummary dots and overflow', () => {
  it('shows at most ORB_MAX_DOTS running workers and counts the rest as overflow', () => {
    const runners = Array.from({ length: 10 }, (_, index) => agent(`run${index}`, { startedAt: index + 2 }))
    const summary = orbSummary(team([lead({ status: 'thinking' }), ...runners]))
    assert.equal(summary.dots.length, ORB_MAX_DOTS)
    assert.equal(summary.overflow, 2)
    assert.ok(summary.dots.every(dot => dot.working))
    assert.ok(summary.dots.every(dot => dot.id !== 'lead'), 'The lead never gets a dot')
  })

  it('lists working workers first and never the lead', () => {
    const finished = agent('finished', { status: 'done', startedAt: 1 })
    const runners = Array.from({ length: 10 }, (_, index) => agent(`run${index}`, { startedAt: index + 2 }))
    const summary = orbSummary(team([lead(), finished, ...runners]))
    assert.equal(summary.dots.length, ORB_MAX_DOTS)
    assert.ok(summary.dots.every(dot => dot.working), 'The done worker is pushed out by working ones')
    assert.equal(summary.overflow, 3, '11 open workers minus 8 dots')
    assert.ok(summary.dots.every(dot => dot.id !== 'lead' && dot.id !== 'finished'))
  })

  it('shows every open worker without overflow when there are few', () => {
    const summary = orbSummary(team([lead(), agent('a'), agent('b', { status: 'done' })]))
    assert.deepEqual(summary.dots.map(dot => [dot.id, dot.working]), [['a', true], ['b', false]])
    assert.equal(summary.overflow, 0)
  })
})

describe('orbSummary alert', () => {
  it('is waiting when a worker waits for approval', () => {
    assert.equal(orbSummary(team([lead(), agent('w', { status: 'waiting_approval' })])).alert, 'waiting')
  })

  it('is failed when a worker failed and nothing waits', () => {
    assert.equal(orbSummary(team([lead(), agent('w', { status: 'failed' })])).alert, 'failed')
  })

  it('lets waiting outrank failed', () => {
    const summary = orbSummary(team([lead(), agent('f', { status: 'failed' }), agent('w', { status: 'waiting_input' })]))
    assert.equal(summary.alert, 'waiting')
  })

  it('is null when only running workers exist', () => {
    assert.equal(orbSummary(team([lead(), agent('w')])).alert, null)
  })

  it('is null for a failed worker whose failure already reached the lead', () => {
    const summary = orbSummary(team([lead(), agent('f', { status: 'failed' })], [task('f', { status: 'failed', delivery: 'delivered' })]))
    assert.equal(summary.alert, null)
  })
})

describe('orbSummary line', () => {
  it('reads "› idle" for an idle lead with no working workers', () => {
    assert.equal(orbSummary(team([lead({ status: 'idle' })])).line, '› idle')
  })

  it('adds the working count for an idle lead with two running workers', () => {
    const line = orbSummary(team([lead({ status: 'idle' }), agent('a'), agent('b')])).line
    assert.ok(line.startsWith('› idle'), line)
    assert.ok(line.endsWith('· 2 working'), line)
    assert.equal(line, '› idle · 2 working')
  })

  it('names the background commands a lead is waiting on', () => {
    const summary = orbSummary(team([lead({ status: 'background', activities: [background('b1'), background('b2')] })]))
    assert.ok(summary.line.includes('waiting on 2 background commands'), summary.line)
  })
})

describe('orbSummary busy', () => {
  it('is false for an idle lead whose finished workers were all received', () => {
    const summary = orbSummary(team(
      [lead({ status: 'idle' }), agent('a', { status: 'done' }), agent('b', { status: 'done' })],
      [task('a', { delivery: 'received' }), task('b', { delivery: 'received' })],
    ))
    assert.equal(summary.busy, false)
    assert.equal(summary.dots.length, 0, 'Received workers drop out of the active view')
    assert.equal(summary.overflow, 0)
    assert.equal(summary.line, '› idle')
  })

  it('is true when any worker is running', () => {
    assert.equal(orbSummary(team([lead({ status: 'idle' }), agent('w')])).busy, true)
  })

  it('is true while a worker waits for the user', () => {
    assert.equal(orbSummary(team([lead({ status: 'idle' }), agent('w', { status: 'waiting_approval' })])).busy, true)
  })
})

describe('teamSnapshotsIn extracts T3 team snapshots from relay messages', () => {
  const teamSnapshot = (sessionId: string) => ({ sessionId, title: 'x', active: true, updatedAt: 1, agents: [], tasks: [] })
  const sessionEvent = (sessionId: string, payload: Record<string, unknown> = {}) => ({
    type: 'session_snapshot', sessionId, payload: { source: 't3', team: teamSnapshot(sessionId), ...payload },
  })

  it('extracts the team from a single agent-event', () => {
    const message = { type: 'agent-event', event: sessionEvent('t3:x') }
    assert.deepEqual(teamSnapshotsIn(message), [teamSnapshot('t3:x')])
  })

  it('extracts every team from an agent-event-batch and skips other events in it', () => {
    const message = {
      type: 'agent-event-batch',
      events: [sessionEvent('t3:a'), { type: 'agent_status', sessionId: 't3:b', payload: { source: 't3' } }, sessionEvent('t3:b')],
    }
    assert.deepEqual(teamSnapshotsIn(message).map(item => item.sessionId), ['t3:a', 't3:b'])
  })

  it('ignores snapshots from a non-t3 source', () => {
    assert.deepEqual(teamSnapshotsIn({ type: 'agent-event', event: sessionEvent('t3:x', { source: 'claude' }) }), [])
    assert.deepEqual(teamSnapshotsIn({ type: 'agent-event', event: sessionEvent('t3:x', { source: undefined }) }), [])
  })

  it('ignores a team whose sessionId differs from the event sessionId', () => {
    const message = { type: 'agent-event', event: { type: 'session_snapshot', sessionId: 't3:x', payload: { source: 't3', team: teamSnapshot('t3:other') } } }
    assert.deepEqual(teamSnapshotsIn(message), [])
  })

  it('ignores other message types and other event types', () => {
    assert.deepEqual(teamSnapshotsIn({ type: 'session-ended', sessionId: 't3:x' }), [])
    assert.deepEqual(teamSnapshotsIn({ type: 'agent-event', event: { type: 'agent_status', sessionId: 't3:x', payload: { source: 't3', team: teamSnapshot('t3:x') } } }), [])
    assert.deepEqual(teamSnapshotsIn({ type: 'something-else', event: sessionEvent('t3:x') }), [])
  })

  it('returns nothing for null and malformed input', () => {
    const malformed: unknown[] = [
      null, undefined, 'agent-event', 42, [], {}, { type: 5 },
      { type: 'agent-event' },
      { type: 'agent-event', event: null },
      { type: 'agent-event-batch', events: 'not-an-array' },
      { type: 'agent-event-batch' },
      { type: 'agent-event', event: { type: 'session_snapshot', sessionId: 't3:x', payload: { source: 't3', team: null } } },
      { type: 'agent-event', event: { type: 'session_snapshot', sessionId: 't3:x', payload: { source: 't3', team: { sessionId: 't3:x' } } } },
      { type: 'agent-event', event: { type: 'session_snapshot', sessionId: 't3:x', payload: { source: 't3', team: { sessionId: 't3:x', agents: 'nope' } } } },
    ]
    for (const message of malformed) assert.deepEqual(teamSnapshotsIn(message), [], JSON.stringify(message))
  })
})

describe('orbOverview multi-team constellation', () => {
  it('pulls cross-linked partners alongside busy teams, deduplicates crossEdges, and caps top dots at ORB_MAX_DOTS', () => {
    const busyWorkers = Array.from({ length: 10 }, (_, i) => agent(`w${i}`, { startedAt: i + 2 }))
    const cross = [
      { fromSessionId: 't3:b', fromAgentId: 'lead', toSessionId: 't3:a', toAgentId: 'a-worker', kind: 'read' as const, updatedAt: 5 },
      { fromSessionId: 't3:b', fromAgentId: 'lead', toSessionId: 't3:a', toAgentId: 'a-worker', kind: 'send' as const, updatedAt: 10 },
    ]
    const teamIdlePartner = team(
      [lead({ status: 'idle' }), agent('a-worker', { status: 'done' })],
      [task('a-worker', { delivery: 'received' })],
      { sessionId: 't3:a', title: 'Owner Lead', active: false, updatedAt: 50, crossLinks: cross },
    )
    const teamActive = team(
      [lead({ status: 'thinking' }), ...busyWorkers],
      [],
      { sessionId: 't3:b', title: 'New Handoff', active: true, updatedAt: 100, crossLinks: cross },
    )
    const teamFailedWait = team(
      [lead({ status: 'running' }), agent('f', { status: 'failed' }), agent('ask', { status: 'waiting_approval' })],
      [],
      { sessionId: 't3:c', title: 'Ask Team', active: true, updatedAt: 80 },
    )
    const overview = orbOverview(
      { 't3:a': teamIdlePartner, 't3:b': teamActive, 't3:c': teamFailedWait },
      null,
    )
    assert.equal(overview.teams.length, 3)
    assert.equal(overview.workingTeams, 2)
    assert.equal(overview.totalWorkingWorkers, 10)
    assert.equal(overview.alert, 'waiting')
    assert.equal(overview.dots.length, ORB_MAX_DOTS)
    assert.ok(overview.overflow > 0)
    assert.deepEqual(overview.crossEdges, [{ fromSessionId: 't3:b', toSessionId: 't3:a', kind: 'send' }])
    assert.equal(overview.busy, true)
  })

  it('enters standby without showing old idle teams when every session is idle', () => {
    const idleA = team([lead({ status: 'idle' })], [], { sessionId: 't3:a', title: 'Idle A', active: false, updatedAt: 10 })
    const idleB = team([lead({ status: 'idle' })], [], { sessionId: 't3:b', title: 'Idle B', active: false, updatedAt: 20 })
    const overview = orbOverview({ 't3:a': idleA, 't3:b': idleB }, null)
    assert.equal(overview.standby, true)
    assert.equal(overview.teams.length, 0)
    assert.equal(overview.busy, false)
    assert.equal(overview.workingTeams, 0)
    assert.equal(overview.totalTeams, 2)
  })

  it('matches Graph Live and Board Live filtering: excludes idle failed teams and stale crossLinks while keeping waiting or returning workers', () => {
    const idleOld = team([lead({ status: 'idle' })], [], { sessionId: 't3:idle', title: 'Old Idle', active: false, updatedAt: 5 })
    const failTeam = team(
      [lead({ status: 'idle' }), agent('w-fail', { status: 'failed' })],
      [task('w-fail', { status: 'failed', delivery: 'none' })],
      { sessionId: 't3:fail', title: 'Failed Team', active: false, updatedAt: 10 },
    )
    const staleLinked = team(
      [lead({ status: 'idle' }), agent('w-done', { status: 'done' })],
      [task('w-done', { delivery: 'received' })],
      {
        sessionId: 't3:stale',
        title: 'Stale Link',
        active: false,
        updatedAt: 11,
        crossLinks: [{ fromSessionId: 't3:wait', fromAgentId: 'lead', toSessionId: 't3:stale', toAgentId: 'w-done', kind: 'send', updatedAt: 11 }],
      },
    )
    const waitTeam = team(
      [lead({ status: 'idle' }), agent('w-wait', { status: 'waiting_approval' })],
      [],
      { sessionId: 't3:wait', title: 'Wait Team', active: false, updatedAt: 12 },
    )
    const returningTeam = team(
      [lead({ status: 'idle' }), agent('w-ret', { status: 'done' })],
      [task('w-ret', { status: 'done', delivery: 'delivered' })],
      { sessionId: 't3:ret', title: 'Returning Team', active: false, updatedAt: 14 },
    )
    const allSnaps = {
      't3:idle': idleOld,
      't3:fail': failTeam,
      't3:stale': staleLinked,
      't3:wait': waitTeam,
      't3:ret': returningTeam,
    }
    const over = orbOverview(allSnaps, null)
    assert.equal(over.standby, false)
    assert.deepEqual(over.teams.map(t => t.sessionId), ['t3:wait', 't3:ret'])
    const graph = buildOrbGraph(allSnaps)!
    assert.equal(graph.standby, false)
    assert.deepEqual(
      graph.agents.filter(a => a.role === 'lead').map(a => a.sessionId),
      ['t3:ret', 't3:wait'],
    )

    const standbyOver = orbOverview({ 't3:idle': idleOld, 't3:fail': failTeam }, null)
    assert.equal(standbyOver.standby, true)
    assert.equal(standbyOver.teams.length, 0)
    const standbyGraph = buildOrbGraph({ 't3:idle': idleOld, 't3:fail': failTeam })!
    assert.equal(standbyGraph.standby, true)
    assert.deepEqual(standbyGraph.agents, [])
  })

  it('mirrors single-team orbSummary when one team is present', () => {
    const solo = team([lead({ status: 'thinking' }), agent('w1')], [], { sessionId: 't3:solo', title: 'Solo' })
    const sum = orbSummary(solo)
    const over = orbOverview({ 't3:solo': solo }, 't3:solo')
    assert.equal(over.teams.length, 1)
    assert.equal(over.line, sum.line)
    assert.equal(over.busy, sum.busy)
    assert.deepEqual(over.dots, sum.dots)
  })
})

describe('the unified Orb graph', () => {
  it('keeps every session lead, worker, and scoped crossLinks; builds 3D shell + orbits with zero live gradients', () => {
    assert.equal(buildOrbGraph({}), null)

    const settledMany = Array.from({ length: 45 }, (_, i) => agent(`s${i}`, { status: 'done', runtime: i % 2 === 0 ? 'claude' : 'codex' }))
    const settledTasks = settledMany.map(a => task(a.id, { delivery: 'received' }))
    const cross = [
      { fromSessionId: 't3:b', fromAgentId: 'lead', toSessionId: 't3:a', toAgentId: 'a-run', kind: 'read' as const, updatedAt: 5 },
      { fromSessionId: 't3:b', fromAgentId: 'lead', toSessionId: 't3:a', toAgentId: 'a-run', kind: 'send' as const, updatedAt: 12 },
    ]
    const teamA = team(
      [lead({ status: 'idle' }), agent('a-run', { status: 'running' }), agent('a-fail', { status: 'failed' }), ...settledMany],
      [task('a-run', { status: 'working', delivery: 'none' }), task('a-fail', { status: 'failed', delivery: 'none' }), ...settledTasks],
      { sessionId: 't3:a', title: 'Team A', active: true, updatedAt: 20, crossLinks: cross },
    )
    const otherTeam = team(
      [lead({ status: 'idle', runtime: 'gemini' }), agent('a-run', { status: 'idle' }),
        agent('nested', { parentId: 'a-run', status: 'idle' }), agent('orphan', { parentId: 'missing', status: 'done' })],
      [],
      { sessionId: 't3:b', title: 'Team B', active: false, updatedAt: 30, crossLinks: cross },
    )
    const graph = buildOrbGraph({ 't3:a': teamA, 't3:b': otherTeam })!
    assert.deepEqual(graph.agents.filter(a => a.role === 'lead').map(a => a.id), ['t3:a\0lead', 't3:b\0lead'])
    assert.deepEqual(graph.crossLinks, [{ fromId: 't3:b\0lead', toId: 't3:a\0a-run', kind: 'send' }])

    const workers = graph.agents.filter(a => a.role === 'worker')
    assert.equal(workers.length, 50)
    assert.equal(workers.find(a => a.id === 't3:a\0a-run')?.parentId, 't3:a\0lead')
    assert.equal(workers.find(a => a.id === 't3:b\0a-run')?.parentId, 't3:b\0lead')
    assert.equal(workers.find(a => a.id === 't3:b\0nested')?.parentId, 't3:b\0a-run')
    assert.equal(workers.find(a => a.id === 't3:b\0orphan')?.parentId, 't3:b\0lead')

    const scene = layoutOrbConstellation(graph.agents, graph.crossLinks)
    assert.equal(scene.links.length, 50)
    assert.equal(scene.crossEdges.length, 1)
    assert.ok(scene.shellWorkers.some(v => v.z < -0.15) && scene.shellWorkers.some(v => v.z > 0.15), '3D shell must span back and front Z hemispheres')

    const leadPoint = scene.byId.get('t3:b\0lead')!
    const workerPoint = scene.byId.get('t3:b\0nested')!
    const runnerPoint = scene.byId.get('t3:a\0a-run')!
    const leadA = scene.byId.get('t3:a\0lead')!
    assert.equal(runnerPoint.pinnedBy, leadPoint, 'borrowed worker must be pinned toward borrowing Lead')
    assert.equal(runnerPoint.pinnedOriginLead, leadA, 'borrowed worker must anchor lineage port to Origin Lead')
    assert.equal(leadPoint.siphonRole, 'active-caller', 'borrowing Lead must be flagged active-caller')
    assert.equal(leadA.siphonRole, 'dormant-origin', 'idle Origin lending its only working child must be flagged dormant-origin')

    const twoOrbGraph = buildOrbGraph({
      't3:two': team(
        [lead(), agent('w0', { status: 'running' }), agent('w1', { status: 'thinking' })],
        [task('w0', { status: 'working', delivery: 'none' }), task('w1', { status: 'working', delivery: 'none' })],
        { sessionId: 't3:two', title: 'Two Orb', active: true, updatedAt: 40 },
      ),
    })!
    const twoOrbScene = layoutOrbConstellation(twoOrbGraph.agents, twoOrbGraph.crossLinks)
    assert.equal(twoOrbScene.orbitWorkers.length, 2)
    const [o0, o1] = twoOrbScene.orbitWorkers
    assert.ok(Math.abs(o0.orbitF - o1.orbitF) >= 0.14, '2 active Orb sub-agents must occupy distinct orbital radii')
    const orbDiffY = Math.abs(o0.orbitIncY - o1.orbitIncY)
    assert.ok(Math.min(orbDiffY, Math.PI - orbDiffY) >= 0.8, '2 active Orb sub-agents must separate orbital roll angles')
    assert.equal(workerPoint.kind, 'shell')
    assert.equal(scene.byId.get('t3:a\0a-fail')?.kind, 'shell', 'failed leaf workers must fold onto the 3D shell like Graph Live')
    assert.ok(Math.hypot(workerPoint.ux, workerPoint.uy, workerPoint.uz) > 0.7)
    assert.ok(scene.orbitWorkers.every(w => Math.hypot(leadPoint.x, leadPoint.y) < Math.hypot(w.x, w.y)))
    assert.ok(Math.hypot(leadPoint.x, leadPoint.y) < Math.hypot(runnerPoint.x, runnerPoint.y))
    assert.equal(hitOrbConstellation(scene, leadPoint.x, leadPoint.y)?.id, 't3:b\0lead')
    const workerHit = hitOrbConstellation(scene, workerPoint.x, workerPoint.y)
    assert.ok(workerHit, 'back-hemisphere shell coordinate must resolve to a foreground or self node')
    assert.ok(scene.byId.get(workerHit.id)!.z >= workerPoint.z, 'front-first 3D hit must prefer foreground nodes')
    const frontShell = scene.shellWorkers.find(
      v => v.z >= 0.2 &&
        v.pinnedBy == null &&
        Math.hypot(runnerPoint.x - v.x, runnerPoint.y - v.y) > 14 &&
        !scene.orbitWorkers.some(o => Math.hypot(o.x - v.x, o.y - v.y) < 14) &&
        !scene.shellWorkers.some(s => s !== v && s.z > v.z && Math.hypot(s.x - v.x, s.y - v.y) < 14),
    )
    assert.ok(frontShell, 'expected an unoccluded front-hemisphere shell worker')
    assert.equal(hitOrbConstellation(scene, frontShell.x, frontShell.y)?.id, frontShell.agent.id)
    assert.equal(hitOrbConstellation(scene, runnerPoint.x, runnerPoint.y)?.id, 't3:a\0a-run')

    const idleLeads = [leadA, leadPoint]
    stepOrbConstellation(scene, 1)
    const offsets = idleLeads.map(({ x, y, homeX, homeY }) => [x - homeX, y - homeY])
    assert.ok(offsets.every(([x, y]) => Math.hypot(x, y) > 0))
    assert.notDeepEqual(offsets[0], offsets[1])
    assert.ok(Math.hypot(runnerPoint.x - runnerPoint.homeX, runnerPoint.y - runnerPoint.homeY) > 0.5)
    stepOrbConstellation(scene, null)
    assert.ok(idleLeads.every(l => l.x === l.homeX && l.y === l.homeY))
    assert.equal(workerPoint.x, workerPoint.homeX)
    assert.equal(runnerPoint.x, runnerPoint.homeX)

    // Front-first 3D hit priority when two orbit workers overlap in 2D
    const backOrb = twoOrbScene.orbitWorkers[0]
    const frontOrb = twoOrbScene.orbitWorkers[1]
    backOrb.x = 40; backOrb.y = -40; backOrb.z = -0.8; backOrb.orbitScale = 0.72
    frontOrb.x = 41; frontOrb.y = -40; frontOrb.z = 0.85; frontOrb.orbitScale = 1.18
    assert.equal(hitOrbConstellation(twoOrbScene, 40.5, -40)?.id, frontOrb.agent.id)

    // Draw constellation on mock canvas and enforce 0 live gradients and 0 shadowBlur
    let liveGradients = 0
    let maxShadowBlur = 0
    const mockCtx = () => {
      const target: Record<string, unknown> = {
        fillStyle: '#000',
        strokeStyle: '#000',
        globalAlpha: 1,
        lineWidth: 1,
        lineCap: 'butt',
        font: '11px sans-serif',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        globalCompositeOperation: 'source-over',
        measureText: (txt: string) => ({ width: txt.length * 6 }),
        createLinearGradient: () => { liveGradients++; return { addColorStop() {} } },
        createRadialGradient: () => { liveGradients++; return { addColorStop() {} } },
      }
      let blur = 0
      Object.defineProperty(target, 'shadowBlur', {
        get: () => blur,
        set: (v: number) => { blur = v; if (v > maxShadowBlur) maxShadowBlur = v },
      })
      return new Proxy(target, {
        get(o, p) { return p in o ? o[p as string] : () => {} },
        set(o, p, v) { o[p as string] = v; return true },
      }) as unknown as CanvasRenderingContext2D
    }

    const prevDoc = (globalThis as { document?: unknown }).document
    clearNeuralSpriteCaches()
    ;(globalThis as { document?: unknown }).document = {
      createElement: () => ({ width: 0, height: 0, getContext: () => mockCtx() }),
    }
    try {
      const ctx = mockCtx()
      const bursts = [
        { leadId: 't3:a\0lead', effect: { kind: 'ignite' as const, p: 0.25, color: '#f0b356', accent: '#4de0d2', seed: 0.2 } },
        { leadId: 't3:b\0lead', effect: { kind: 'complete' as const, p: 0.62, color: '#f7dca0', accent: '#4de0d2', seed: 0.5 } },
        { leadId: 't3:b\0lead', effect: { kind: 'fail' as const, p: 0.35, color: '#f06f77', accent: '#ffb338', seed: 0.7 } },
      ]
      // Reset counters so only live drawOrbConstellation calls (outside initial sprite caches) are counted for gradients
      const spriteFirst = mockCtx()
      drawOrbConstellation(spriteFirst, scene, 1.5, 't3:a\0a-run', 2, 0.1, -0.1, bursts)
      liveGradients = 0
      maxShadowBlur = 0
      drawOrbConstellation(ctx, scene, 2.5, 't3:a\0a-run', 2, 0.1, -0.1, bursts)
      assert.equal(liveGradients, 0, 'drawOrbConstellation must not allocate per-frame gradients once sprites are cached')
      assert.equal(maxShadowBlur, 0, 'drawOrbConstellation must never set shadowBlur')

      // Bidirectional reversed Orb cross-link (borrowed sub-agent sends back to borrowing New Lead)
      const revCross = [{ fromSessionId: 't3:a', fromAgentId: 'a-run', toSessionId: 't3:b', toAgentId: 'lead', kind: 'send' as const, updatedAt: 20 }]
      const revGraph = buildOrbGraph({
        't3:a': { ...teamA, crossLinks: revCross },
        't3:b': { ...otherTeam, crossLinks: revCross },
      })!
      const revScene = layoutOrbConstellation(revGraph.agents, revGraph.crossLinks)
      const revRunner = revScene.byId.get('t3:a\0a-run')!
      const revLeadA = revScene.byId.get('t3:a\0lead')!
      const revLeadB = revScene.byId.get('t3:b\0lead')!
      assert.equal(revRunner.pinnedBy, revLeadB, 'reversed Orb crossLink must pin shared worker to borrowing New Lead')
      assert.equal(revRunner.pinnedOriginLead, revLeadA, 'reversed Orb crossLink must anchor Origin Port to Origin Lead')
      assert.equal(revLeadB.siphonRole, 'active-caller')
      assert.equal(revLeadA.siphonRole, 'dormant-origin')
      liveGradients = 0
      maxShadowBlur = 0
      drawOrbConstellation(ctx, revScene, 2.0, 't3:a\0a-run', 2, 0.1, -0.1, bursts)
      assert.equal(liveGradients, 0)
      assert.equal(maxShadowBlur, 0)
    } finally {
      clearNeuralSpriteCaches()
      if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document
      else (globalThis as { document?: unknown }).document = prevDoc
    }
  })

  it('excludes unrelated idle teams, avoids padding done scouts into outer orbit, and renders Dormant Resonance Sphere in standby', () => {
    const idleSnapshots: Record<string, TeamSnapshot> = {}
    for (let i = 0; i < 8; i++) {
      idleSnapshots[`t3:idle-${i}`] = team(
        [lead({ status: 'idle' }), agent('done-w', { status: 'done' })],
        [task('done-w', { delivery: 'received' })],
        { sessionId: `t3:idle-${i}`, title: `Idle ${i}`, active: false, updatedAt: i + 1 },
      )
    }

    const doneFive = Array.from({ length: 5 }, (_, i) => agent(`done-${i}`, { status: 'done' }))
    const doneFiveTasks = doneFive.map(a => task(a.id, { delivery: 'received' }))
    const cross = [{ fromSessionId: 't3:active', fromAgentId: 'lead', toSessionId: 't3:partner', toAgentId: 'partner-w', kind: 'send' as const, updatedAt: 99 }]
    const activeTeam = team(
      [lead({ status: 'thinking' }), agent('work-w', { status: 'running' }), ...doneFive],
      [task('work-w', { status: 'working', delivery: 'none' }), ...doneFiveTasks],
      { sessionId: 't3:active', title: 'Active Lead', active: true, updatedAt: 100, crossLinks: cross },
    )
    const partnerTeam = team(
      [lead({ status: 'idle' }), agent('partner-w', { status: 'done' })],
      [task('partner-w', { delivery: 'received' })],
      { sessionId: 't3:partner', title: 'Partner Origin', active: false, updatedAt: 90, crossLinks: cross },
    )

    const graph = buildOrbGraph({ ...idleSnapshots, 't3:active': activeTeam, 't3:partner': partnerTeam })!
    assert.equal(graph.standby, false)
    const scene = layoutOrbConstellation(graph.agents, graph.crossLinks)
    assert.equal(scene.standby, false)
    assert.equal(scene.core.length, 2, 'only active Lead and cross-linked partner Lead enter Orb core (never all 10)')
    assert.equal(scene.orbitWorkers.length, 2, 'only active/cross-linked workers enter outer orbit without padding done scouts to 10')
    assert.deepEqual(
      scene.orbitWorkers.map(w => w.agent.id).sort(),
      ['t3:active\0work-w', 't3:partner\0partner-w'],
    )
    assert.equal(scene.shellWorkers.length, 5, 'only active team settled workers form the inner 3D shell')

    const standbyGraph = buildOrbGraph(idleSnapshots)!
    assert.equal(standbyGraph.standby, true)
    assert.deepEqual(standbyGraph.agents, [])
    assert.deepEqual(standbyGraph.crossLinks, [])

    const standbyScene = layoutOrbConstellation(standbyGraph.agents, standbyGraph.crossLinks)
    assert.equal(standbyScene.standby, true)
    assert.equal(standbyScene.core.length, 0)
    assert.equal(standbyScene.orbitWorkers.length, 0)
    assert.equal(standbyScene.decorVerts.length, 24)
    assert.equal(hitOrbConstellation(standbyScene, 0, 0), null)

    stepOrbConstellation(standbyScene, 1.5)
    assert.ok(standbyScene.decorVerts.some(v => Math.hypot(v.x - v.homeX, v.y - v.homeY) > 0.1))

    let liveGradients = 0
    let maxShadowBlur = 0
    const mockCtx = () => {
      const target: Record<string, unknown> = {
        fillStyle: '#000',
        strokeStyle: '#000',
        globalAlpha: 1,
        lineWidth: 1,
        lineCap: 'butt',
        font: '11px sans-serif',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        globalCompositeOperation: 'source-over',
        measureText: (txt: string) => ({ width: txt.length * 6 }),
        createLinearGradient: () => { liveGradients++; return { addColorStop() {} } },
        createRadialGradient: () => { liveGradients++; return { addColorStop() {} } },
      }
      let blur = 0
      Object.defineProperty(target, 'shadowBlur', {
        get: () => blur,
        set: (v: number) => { blur = v; if (v > maxShadowBlur) maxShadowBlur = v },
      })
      return new Proxy(target, {
        get(o, p) { return p in o ? o[p as string] : () => {} },
        set(o, p, v) { o[p as string] = v; return true },
      }) as unknown as CanvasRenderingContext2D
    }

    const prevDoc = (globalThis as { document?: unknown }).document
    clearNeuralSpriteCaches()
    ;(globalThis as { document?: unknown }).document = {
      createElement: () => ({ width: 0, height: 0, getContext: () => mockCtx() }),
    }
    try {
      const workerBursts: OrbWorkerBurst[] = [
        { workerId: 't3:active\0work-w', parentId: 't3:active\0lead', kind: 'spawn', p: 0.4, color: '#f0b356', accent: '#4de0d2', fromX: 0, fromY: 0, toX: 60, toY: 20 },
        { workerId: 't3:active\0done-w', parentId: 't3:active\0lead', kind: 'settle', p: 0.55, color: '#4de0d2', accent: '#62e8bc', fromX: 70, fromY: -20, toX: 30, toY: 10 },
        { workerId: 't3:active\0fail-w', parentId: 't3:active\0lead', kind: 'fail', p: 0.35, color: '#f06f77', accent: '#ffb338', fromX: -50, fromY: 30, toX: 0, toY: 0 },
      ]
      const departedLeadBursts: OrbLeadBurst[] = [
        { leadId: 't3:departed\0lead', effect: { kind: 'complete', p: 0.55, color: '#f7dca0', accent: '#4de0d2', seed: 0.4 }, x: 14, y: -8 },
      ]
      const audioBands = [0.9, 0.7, 0.5, 0.4, 0.3, 0.2, 0.1, 0.05, 0]
      const warmCtx = mockCtx()
      drawOrbConstellation(warmCtx, scene, 1.0, null, 2, 0.1, -0.1, departedLeadBursts, 0.4, workerBursts, 0.8, audioBands, 'dark')
      drawOrbConstellation(warmCtx, standbyScene, 1.0, null, 2, 0.1, -0.1, departedLeadBursts, 0.2, workerBursts, 0.8, audioBands, 'dark')
      drawOrbConstellation(warmCtx, scene, 1.0, null, 2, 0.1, -0.1, departedLeadBursts, 0.4, workerBursts, 0.8, audioBands, 'lens')
      drawOrbConstellation(warmCtx, standbyScene, 1.0, null, 2, 0.1, -0.1, departedLeadBursts, 0.2, workerBursts, 0.8, audioBands, 'lens')
      liveGradients = 0
      maxShadowBlur = 0
      const ctx = mockCtx()
      ctx.globalAlpha = 0.55
      drawOrbConstellation(ctx, scene, 1.5, null, 2, 0.1, -0.1, departedLeadBursts, 0.5, workerBursts, 0.8, audioBands, 'dark')
      assert.equal(ctx.globalAlpha, 0.55, 'drawOrbConstellation must preserve caller globalAlpha on active scene')
      drawOrbConstellation(ctx, standbyScene, 2.0, null, 2, 0.1, -0.1, departedLeadBursts, 0.8, workerBursts, 0.8, audioBands, 'dark')
      assert.equal(ctx.globalAlpha, 0.55, 'drawOrbConstellation must preserve caller globalAlpha on standby scene')
      drawOrbConstellation(ctx, scene, 1.5, null, 2, 0.1, -0.1, departedLeadBursts, 0.5, workerBursts, 0.8, audioBands, 'lens')
      drawOrbConstellation(ctx, standbyScene, 2.0, null, 2, 0.1, -0.1, departedLeadBursts, 0.8, workerBursts, 0.8, audioBands, 'lens')
      assert.equal(liveGradients, 0, 'Active + Standby Orb with Lead and sub-agent bursts must allocate 0 live gradients once sprites are cached')
      assert.equal(maxShadowBlur, 0, 'Active + Standby Orb with Lead and sub-agent bursts must never set shadowBlur')

      // Default (Dark backdrop off): no disc at all, and soft glows wait until after the keyline.
      const painted: unknown[] = []
      const recorder = mockCtx()
      ;(recorder as unknown as { drawImage: (img: unknown) => void }).drawImage = (img: unknown) => { painted.push(img) }
      drawOrbBackdrop(recorder, false, 2, 1, true)
      drawOrbBackdrop(recorder, false, 2, 1, false)
      const discs = new Set(painted)
      painted.length = 0
      const glows: DeferredBlit[] = []
      deferSoftBlits(glows)
      try {
        drawOrbConstellation(recorder, scene, 1.5, null, 2, 0.1, -0.1, departedLeadBursts, 0.5, workerBursts, 0.8, audioBands, 'none')
        drawOrbConstellation(recorder, standbyScene, 2.0, null, 2, 0.1, -0.1, departedLeadBursts, 0.8, workerBursts, 0.8, audioBands, 'none')
      } finally {
        deferSoftBlits(null)
      }
      assert.ok(painted.length > 0, 'the constellation still paints its lines and nodes')
      assert.ok(!painted.some(img => discs.has(img)), 'no dark or smoked disc is painted unless Dark backdrop is on')
      assert.ok(glows.length > 0, 'soft glows are deferred out of the keyline layer')
      const glowImages = new Set(glows.map(g => g.s.c))
      assert.ok(!painted.some(img => glowImages.has(img as HTMLCanvasElement)), 'deferred glows are not painted into the keyline layer')
    } finally {
      clearNeuralSpriteCaches()
      if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document
      else (globalThis as { document?: unknown }).document = prevDoc
    }
  })
})

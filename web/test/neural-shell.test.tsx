import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import type { SessionInfo } from '../lib/bridge-types'
import type { AgentRuntime, TeamAgentRow, TeamSnapshot, TeamTaskRow } from '../lib/team-types'
import {
  BRAND_META,
  NEURAL_PALETTE,
  buildLiveCosmos,
  buildNeuralModel,
  buildOverviewCards,
  clearNeuralSpriteCaches,
  computeVisibleLabels,
  detectSettledTransitions,
  hitLiveCosmos,
  hitNeuralNode,
  hitOverviewSession,
  layoutNeuralScene,
  liveCosmosBridges,
  liveCosmosCrossTethers,
  neuralMotionInterval,
  paintLiveCosmosBackdrop,
  paintNeuralBackdrop,
  renderLiveCosmosFrame,
  renderLiveStandbyFrame,
  renderNeuralFrame,
  renderOverviewFrame,
  resolveBrand,
  sameRealProject,
  stepLiveCosmos,
  stepNeuralSimulation,
  updateNeuralOrbits,
  type NeuralBrand,
  type NeuralRenderState,
} from '../components/agent-visualizer/canvas/neural-shell-engine'

const require = createRequire(import.meta.url)
// Styles belong to browser rendering; stub .css for SSR component tests cleanly.
const previousCss = require.extensions['.css']
require.extensions['.css'] = () => {}
const { NeuralShellGraph } = require('../components/agent-visualizer/canvas/neural-shell-graph') as typeof import('../components/agent-visualizer/canvas/neural-shell-graph')
if (previousCss) require.extensions['.css'] = previousCss
else delete require.extensions['.css']

const RUNTIMES: AgentRuntime[] = ['claude', 'codex', 'cursor', 'gemini', 'copilot']

const makeAgent = (id: string, fields: Partial<TeamAgentRow> = {}): TeamAgentRow => ({
  id,
  parentId: 'lead',
  role: 'worker',
  name: id,
  runtime: 'codex',
  model: 'gpt-test',
  status: 'running',
  task: `Task for ${id}`,
  activities: [],
  requestKind: null,
  context: null,
  toolCallCount: 2,
  hasThread: true,
  startedAt: 1,
  updatedAt: 10,
  completedAt: null,
  ...fields,
})

const makeLead = (fields: Partial<TeamAgentRow> = {}): TeamAgentRow =>
  makeAgent('lead', { parentId: null, role: 'lead', name: 'Coordinator', runtime: 'claude', status: 'running', ...fields })

const makeTask = (childId: string, fields: Partial<TeamTaskRow> = {}): TeamTaskRow => ({
  id: `t-${childId}`,
  childId,
  parentId: 'lead',
  name: childId,
  model: null,
  task: null,
  result: null,
  status: 'done',
  delivery: 'received',
  startedAt: 1,
  completedAt: 2,
  updatedAt: 2,
  ...fields,
})

const makeTeam = (agents: TeamAgentRow[], tasks: TeamTaskRow[] = [], sessionId = 't3:test-team', title = 'Test Team'): TeamSnapshot => ({
  sessionId,
  title,
  project: 'AgentFlow',
  active: true,
  updatedAt: 100,
  agents,
  tasks,
})

interface CanvasRecorder {
  gradients: number
  maxShadowBlur: number
  texts: string[]
  draws: number
}

function createMockCanvasContext(rec: CanvasRecorder): CanvasRenderingContext2D {
  const target: Record<string, unknown> = {
    fillStyle: '#000',
    strokeStyle: '#000',
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: 'transparent',
    globalCompositeOperation: 'source-over',
    measureText: (text: string) => ({ width: text.length * 6.5 }),
    createLinearGradient: () => {
      rec.gradients++
      return { addColorStop() {} }
    },
    createRadialGradient: () => {
      rec.gradients++
      return { addColorStop() {} }
    },
    fillText: (text: string) => {
      rec.texts.push(String(text))
    },
    drawImage: () => {
      rec.draws++
    },
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  }
  let currentShadowBlur = 0
  Object.defineProperty(target, 'shadowBlur', {
    get: () => currentShadowBlur,
    set: (v: number) => {
      currentShadowBlur = v
      if (v > rec.maxShadowBlur) rec.maxShadowBlur = v
    },
    enumerable: true,
  })
  return new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return obj[prop as string]
      return () => {}
    },
    set(obj, prop, value) {
      obj[prop as string] = value
      return true
    },
  }) as unknown as CanvasRenderingContext2D
}

function withMockDocument<T>(fn: (offscreens: CanvasRecorder[]) => T): T {
  const offscreens: CanvasRecorder[] = []
  const prevDoc = (globalThis as { document?: unknown }).document
  clearNeuralSpriteCaches()
  ;(globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => {
      assert.equal(tag, 'canvas')
      const rec: CanvasRecorder = { gradients: 0, maxShadowBlur: 0, texts: [], draws: 0 }
      offscreens.push(rec)
      const ctx = createMockCanvasContext(rec)
      return {
        width: 0,
        height: 0,
        getContext: () => ctx,
      }
    },
  }
  try {
    return fn(offscreens)
  } finally {
    clearNeuralSpriteCaches()
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document
    else (globalThis as { document?: unknown }).document = prevDoc
  }
}

describe('neural-shell-engine', () => {
  it('maps a 50-agent team onto a 3D geodesic shell and outer live orbits', () => {
    const settledAgents = Array.from({ length: 45 }, (_, i) =>
      makeAgent(`s-${i}`, {
        runtime: RUNTIMES[i % RUNTIMES.length],
        status: 'done',
        completedAt: 100 + i,
      }),
    )
    const settledTasks = settledAgents.map((a, i) =>
      makeTask(a.id, { delivery: i % 2 === 0 ? 'received' : 'none' }),
    )
    const liveAgents = [
      makeAgent('w-run', { status: 'running', runtime: 'claude' }),
      makeAgent('w-think', { status: 'thinking', runtime: 'codex' }),
      makeAgent('w-wait', { status: 'waiting_approval', requestKind: 'command_approval', runtime: 'gemini' }),
      makeAgent('w-fail', { status: 'failed', runtime: 'copilot' }),
      makeAgent('w-sent', { status: 'done', runtime: 'cursor' }),
    ]
    const liveTasks = [
      makeTask('w-run', { status: 'working', delivery: 'none' }),
      makeTask('w-think', { status: 'working', delivery: 'none' }),
      makeTask('w-wait', { status: 'working', delivery: 'none' }),
      makeTask('w-fail', { status: 'failed', delivery: 'none' }),
      makeTask('w-sent', { status: 'done', delivery: 'delivered' }),
    ]

    const model = buildNeuralModel(makeTeam([makeLead(), ...settledAgents, ...liveAgents], [...settledTasks, ...liveTasks]))
    assert.equal(model.counts.total, 50)
    assert.equal(model.counts.settled, 45)
    assert.equal(model.counts.returning, 1)
    assert.equal(model.counts.needsYou, 1)
    assert.equal(model.counts.working, 2)
    assert.equal(model.counts.failed, 1)
    assert.equal(model.hasMotion, true)
    assert.equal(model.solo, false)
    assert.equal(model.shell.verts.length, 46)
    assert.ok(model.shell.edges.length >= 46)
    assert.equal(model.byId.get('w-fail')?.kind, 'dust')
    assert.equal(model.byId.get('w-fail')?.color, NEURAL_PALETTE.fail)
    assert.equal(model.byId.get('w-sent')?.status, 'sent')
    assert.equal(model.byId.get('w-wait')?.kind, 'worker')
  })

  it('keeps multi-level sub-leads in outer orbit while active descendants run, and handles solo/empty snapshots', () => {
    const nested = makeTeam(
      [
        makeLead(),
        makeAgent('sub', { status: 'done' }),
        makeAgent('leaf', { parentId: 'sub', status: 'running' }),
      ],
      [makeTask('sub', { delivery: 'received' }), makeTask('leaf', { status: 'working', delivery: 'none', parentId: 'sub' })],
    )
    const nestedModel = buildNeuralModel(nested)
    assert.equal(nestedModel.hasSubLeads, true)
    assert.equal(nestedModel.byId.get('sub')?.kind, 'sub')
    assert.equal(nestedModel.byId.get('leaf')?.kind, 'worker')

    const soloModel = buildNeuralModel(makeTeam([makeLead({ name: 'ตัวนำไทย', status: 'idle' })], []))
    assert.equal(soloModel.solo, true)
    assert.equal(soloModel.shell.verts.length, 22)
    assert.ok(soloModel.shell.verts.every(v => v.decorative === true))
    assert.equal(soloModel.hasMotion, false)

    const emptyModel = buildNeuralModel(makeTeam([], [], 't3:empty', 'Empty Thread'))
    assert.equal(emptyModel.solo, true)
    assert.equal(emptyModel.shell.verts.length, 22)
    assert.equal(emptyModel.lead.name, 'Empty Thread')
  })

  it('folds idle leaf workers onto the 3D shell without ghost outer orbits while keeping idle sub-leads with active children', () => {
    const idleLeafSnap = makeTeam(
      [
        makeLead({ status: 'running', runtime: 'gemini', model: 'gemini-3.1-pro' }),
        makeAgent('w-idle', { name: 'Graph Perf & Data Auditor', runtime: 'gemini', model: 'gemini-3.1-pro', status: 'idle' }),
        makeAgent('sub-idle', { status: 'idle', runtime: 'claude' }),
        makeAgent('w-child-run', { parentId: 'sub-idle', status: 'running', runtime: 'codex' }),
      ],
      [
        makeTask('w-idle', { status: 'working', delivery: 'none' }),
        makeTask('sub-idle', { status: 'done', delivery: 'received' }),
        makeTask('w-child-run', { parentId: 'sub-idle', status: 'working', delivery: 'none' }),
      ],
    )
    const model = buildNeuralModel(idleLeafSnap)
    const idleLeaf = model.byId.get('w-idle')
    assert.ok(idleLeaf)
    assert.equal(idleLeaf.status, 'idle')
    assert.equal(idleLeaf.kind, 'dust', 'idle leaf worker folds onto the 3D shell')
    assert.equal(model.live.some(n => n.id === 'w-idle'), false)
    assert.equal(model.links.some(l => l.id === 'w-idle'), false)
    assert.ok(model.counts.settled >= 1)
    assert.equal(model.byId.get('sub-idle')?.kind, 'sub', 'idle sub-lead holding an active child stays outer')
    assert.equal(model.byId.get('w-child-run')?.kind, 'worker')

    // Re-activating an idle leaf brings it smoothly back out to orbit.
    const resumedSnap = makeTeam(
      [
        makeLead({ status: 'running', runtime: 'gemini' }),
        makeAgent('w-idle', { name: 'Graph Perf & Data Auditor', runtime: 'gemini', status: 'running' }),
      ],
      [makeTask('w-idle', { status: 'working', delivery: 'none' })],
    )
    const resumed = buildNeuralModel(resumedSnap)
    assert.equal(resumed.byId.get('w-idle')?.kind, 'worker')
    assert.equal(resumed.live.some(n => n.id === 'w-idle'), true)
  })

  it('enforces 0 FPS idle gate in neuralMotionInterval', () => {
    assert.equal(neuralMotionInterval(false, { visible: true, live: true, mode: 'full' }), null)
    assert.equal(neuralMotionInterval(true, { visible: false, live: true, mode: 'full' }), null)
    assert.equal(neuralMotionInterval(true, { visible: true, live: false, mode: 'full' }), null)
    assert.equal(neuralMotionInterval(true, { visible: true, live: true, mode: 'off' }), null)

    assert.equal(neuralMotionInterval(true, { visible: true, live: true, mode: 'full' }), 16)
    assert.equal(neuralMotionInterval(true, { visible: true, live: true, mode: 'low' }), 33)
    assert.equal(neuralMotionInterval(false, { visible: true, live: true, mode: 'full', hasMerges: true }), 16)
    assert.equal(neuralMotionInterval(false, { visible: true, live: true, mode: 'low', pulsingCore: true }), 33)
  })

  it('animates active-to-settled merges, re-binds across snapshots, and brakes smoothly on hover', () => {
    const snapA = makeTeam([makeLead(), makeAgent('w1', { status: 'running' }), makeAgent('w2', { status: 'done' })], [makeTask('w2', { delivery: 'received' })])
    const snapB = makeTeam([makeLead(), makeAgent('w1', { status: 'done' }), makeAgent('w2', { status: 'done' })], [makeTask('w1', { delivery: 'received' }), makeTask('w2', { delivery: 'received' })])
    const snapC = makeTeam([makeLead(), makeAgent('w1', { status: 'done' }), makeAgent('w2', { status: 'done' })], [makeTask('w1', { delivery: 'received' }), makeTask('w2', { delivery: 'received' })])

    const viewport = { width: 960, height: 640 }
    const stateA = layoutNeuralScene(buildNeuralModel(snapA), viewport)
    const stateB = layoutNeuralScene(buildNeuralModel(snapB), viewport, stateA)

    detectSettledTransitions(stateA, stateB, 2.0, true, true)
    assert.equal(stateB.merges.length, 1)
    assert.equal(stateB.merges[0].vert.id, 'w1')
    assert.equal(stateB.merges[0].vert.merging, true)
    assert.ok(stateB.merges[0].newEdges.length > 0)
    assert.ok(stateB.model.shell.edges.some(e => e.mergeRef === stateB.merges[0]))

    // Re-bind across a subsequent snapshot update while merge is still in flight.
    const stateC = layoutNeuralScene(buildNeuralModel(snapC), viewport, stateB)
    detectSettledTransitions(stateB, stateC, 2.2, true, true)
    assert.equal(stateC.merges.length, 1)
    assert.equal(stateC.merges[0].vert, stateC.model.byId.get('w1'))
    assert.equal(stateC.model.byId.get('w1')?.merging, true)

    // Advance past 1.85s MERGE_DURATION_SEC to finish merge & ignite corePulse.
    for (let i = 0; i < 4; i++) stepNeuralSimulation(stateC, 0.5, 'full', null, null)
    assert.equal(stateC.merges.length, 0)
    assert.equal(stateC.model.byId.get('w1')?.merging, false)
    assert.ok(stateC.corePulse > 0)
    assert.ok(stateC.model.shell.edges.every(e => e.mergeRef == null))

    // Non-animated transitions skip merge creation.
    const stateStatic = layoutNeuralScene(buildNeuralModel(snapB), viewport, stateA)
    detectSettledTransitions(stateA, stateStatic, 2.0, true, false)
    assert.equal(stateStatic.merges.length, 0)

    // Magnetic hover braking accelerates when unhovered and damps down when hovered.
    const stateOrbit = layoutNeuralScene(buildNeuralModel(snapA), viewport)
    for (let i = 0; i < 10; i++) stepNeuralSimulation(stateOrbit, 0.05, 'full', null, null)
    const freeVel = stateOrbit.orbitVel
    assert.ok(freeVel > 0.04)
    for (let i = 0; i < 10; i++) stepNeuralSimulation(stateOrbit, 0.05, 'full', 'w1', null)
    assert.ok(stateOrbit.orbitVel < freeVel * 0.2)

    // Failed worker folds into crimson 3D shell vertex, and re-emerges to outer orbit when resumed.
    const snapRun = makeTeam([makeLead(), makeAgent('f1', { status: 'running' })], [makeTask('f1', { status: 'working', delivery: 'none' })])
    const snapFail = makeTeam([makeLead(), makeAgent('f1', { status: 'failed' })], [makeTask('f1', { status: 'failed', delivery: 'none' })])
    const snapResume = makeTeam([makeLead(), makeAgent('f1', { status: 'running' })], [makeTask('f1', { status: 'working', delivery: 'none' })])

    const stRun = layoutNeuralScene(buildNeuralModel(snapRun), viewport)
    const stFail = layoutNeuralScene(buildNeuralModel(snapFail), viewport, stRun)
    detectSettledTransitions(stRun, stFail, 2.0, true, true)
    assert.equal(stFail.merges.length, 1)
    assert.equal(stFail.merges[0].rtCol, NEURAL_PALETTE.fail)
    for (let i = 0; i < 4; i++) stepNeuralSimulation(stFail, 0.5, 'full', null, null)
    assert.equal(stFail.merges.length, 0)
    assert.equal(stFail.model.byId.get('f1')?.kind, 'dust')

    const stResume = layoutNeuralScene(buildNeuralModel(snapResume), viewport, stFail)
    detectSettledTransitions(stFail, stResume, 4.0, true, true)
    assert.equal(stResume.emerges.length, 1)
    assert.equal(stResume.emerges[0].id, 'f1')
    assert.equal(stResume.model.byId.get('f1')?.kind, 'worker')
    for (let i = 0; i < 3; i++) stepNeuralSimulation(stResume, 0.45, 'full', null, null)
    assert.equal(stResume.emerges.length, 0)
  })

  it('keeps tight orbit geometry across tall portrait and wide landscape panes', () => {
    const settled = Array.from({ length: 46 }, (_, i) => makeAgent(`s-${i}`, { runtime: RUNTIMES[i % RUNTIMES.length], status: 'done' }))
    const settledTasks = settled.map(a => makeTask(a.id, { delivery: 'received' }))
    const snap = makeTeam([
      makeLead(),
      ...settled,
      makeAgent('w1', { status: 'running' }),
      makeAgent('w2', { status: 'thinking' }),
    ], [
      ...settledTasks,
      makeTask('w1', { status: 'working', delivery: 'none' }),
      makeTask('w2', { status: 'working', delivery: 'none' }),
    ])
    const model = buildNeuralModel(snap)

    for (const vp of [{ width: 380, height: 1032 }, { width: 1284, height: 757 }]) {
      const state = layoutNeuralScene(model, vp)
      assert.ok(state.ry <= state.model.shell.r * 2.2, `ry ${state.ry} exceeded 2.2x shellR ${state.model.shell.r} at ${vp.width}x${vp.height}`)
      assert.ok(state.rx <= state.model.shell.r * 2.2, `rx ${state.rx} exceeded 2.2x shellR ${state.model.shell.r} at ${vp.width}x${vp.height}`)
    }
  })

  it('renders energetic 3D chords, motes, and precession while preserving zero shadowBlur and live gradients', () => {
    withMockDocument(() => {
      const liveRec: CanvasRecorder = { gradients: 0, maxShadowBlur: 0, texts: [], draws: 0 }
      const liveCtx = createMockCanvasContext(liveRec)
      const settled = Array.from({ length: 24 }, (_, i) => makeAgent(`v-${i}`, { runtime: RUNTIMES[i % RUNTIMES.length], status: 'done' }))
      const snap = makeTeam([makeLead(), ...settled, makeAgent('w1', { status: 'running' })], [
        ...settled.map(s => makeTask(s.id, { delivery: 'received' })),
        makeTask('w1', { status: 'working', delivery: 'none' }),
      ])
      const state = layoutNeuralScene(buildNeuralModel(snap), { width: 900, height: 600 })
      assert.ok(state.model.shell.chords.length > 0)
      assert.ok(state.model.shell.motes.length > 0)

      renderNeuralFrame(liveCtx, state, 2.0, 'full', null, null, 2)
      const posA = state.model.shell.verts.slice(0, 6).map(v => [v.x, v.y])
      renderNeuralFrame(liveCtx, state, 3.5, 'full', null, null, 2)
      const posB = state.model.shell.verts.slice(0, 6).map(v => [v.x, v.y])

      const moved = posA.some((p, idx) => Math.hypot(p[0] - posB[idx][0], p[1] - posB[idx][1]) > 1)
      assert.ok(moved, '3D geodesic shell vertices must rotate and breathe cleanly over time')
      assert.equal(liveRec.gradients, 0)
      assert.equal(liveRec.maxShadowBlur, 0)
    })
  })

  it('builds seamless Live multi-working-lead cosmos, avoids overlaps, brakes per system, and enforces 0 FPS idle fallback', () => {
    withMockDocument(offscreens => {
      const liveRec: CanvasRecorder = { gradients: 0, maxShadowBlur: 0, texts: [], draws: 0 }
      const liveCtx = createMockCanvasContext(liveRec)

      const sessions: SessionInfo[] = [
        { id: 't3:idle1', label: 'Idle 1', status: 'completed', startTime: 1, lastActivityTime: 10 },
        { id: 't3:w1', label: 'Work 1', status: 'active', startTime: 2, lastActivityTime: 20 },
        { id: 't3:w2', label: 'Work 2', status: 'active', startTime: 3, lastActivityTime: 30 },
        { id: 't3:w3', label: 'Work 3', status: 'active', startTime: 4, lastActivityTime: 40 },
        { id: 't3:w4', label: 'Work 4', status: 'active', startTime: 5, lastActivityTime: 50 },
        { id: 't3:idle2', label: 'Idle 2', status: 'completed', startTime: 6, lastActivityTime: 60 },
      ]
      const makeWorking = (id: string, ask = false) => makeTeam(
        [
          makeLead(),
          makeAgent(`${id}-s1`, { status: 'done' }),
          makeAgent(`${id}-s2`, { status: 'done' }),
          makeAgent(`${id}-run`, { status: ask ? 'waiting_approval' : 'running' }),
        ],
        [
          makeTask(`${id}-s1`, { delivery: 'received' }),
          makeTask(`${id}-s2`, { delivery: 'received' }),
          makeTask(`${id}-run`, { status: 'working', delivery: 'none' }),
        ],
        id,
        id,
      )
      const allSnaps: Record<string, TeamSnapshot> = {
        't3:idle1': makeTeam([makeLead({ status: 'idle' })], [], 't3:idle1', 'Idle 1'),
        't3:w1': makeWorking('t3:w1', false),
        't3:w2': makeWorking('t3:w2', true),
        't3:w3': makeWorking('t3:w3', false),
        't3:w4': makeWorking('t3:w4', false),
        't3:idle2': makeTeam([makeLead({ status: 'idle' })], [], 't3:idle2', 'Idle 2'),
      }

      // Filters strictly to working sessions when mixed with idle sessions and preserves stable spatial slots.
      const prevMap = new Map<string, NeuralRenderState>()
      const cosmos2 = buildLiveCosmos(sessions.slice(0, 3), allSnaps, { width: 1280, height: 760 }, prevMap, 1.0, true)
      assert.equal(cosmos2.systems.length, 2)
      assert.equal(cosmos2.isFallbackIdle, false)
      assert.equal(cosmos2.hasMotion, true)
      assert.deepEqual(cosmos2.slotOrder, ['t3:w1', 't3:w2'], 'initial same-project sessions keep immutable startTime order without volatile jumping')

      // Volatile updatedAt & working-count flips must NOT swap already-occupied slots!
      const volatileSnaps: Record<string, TeamSnapshot> = {
        ...allSnaps,
        't3:w1': { ...allSnaps['t3:w1'], updatedAt: 500 },
        't3:w2': { ...makeWorking('t3:w2', false), updatedAt: 999999 },
      }
      const cosmosLocked = buildLiveCosmos(sessions.slice(0, 3), volatileSnaps, { width: 1280, height: 760 }, prevMap, 1.2, true, cosmos2.slotOrder)
      assert.deepEqual(cosmosLocked.slotOrder, ['t3:w1', 't3:w2'])

      // New same-project session clusters adjacent to its sibling; different-project session appends.
      const mixedProjSnaps: Record<string, TeamSnapshot> = {
        ...volatileSnaps,
        't3:w3': { ...makeWorking('t3:w3', false), project: 'quick-vendor' },
        't3:w4': { ...makeWorking('t3:w4', false), project: 'AgentFlow' },
      }
      const cosmosAdd = buildLiveCosmos(
        [sessions[1], sessions[2], sessions[4], sessions[3]],
        mixedProjSnaps,
        { width: 1280, height: 760 },
        prevMap,
        1.4,
        true,
        cosmosLocked.slotOrder,
      )
      assert.deepEqual(cosmosAdd.slotOrder, ['t3:w1', 't3:w2', 't3:w4', 't3:w3'])
      assert.deepEqual(liveCosmosBridges(cosmosAdd), [[0, 1], [1, 2]], 'bridges connect same-project neighbors only, never AgentFlow -> quick-vendor')

      // Check non-overlapping orbits across N=2, 3, 4 on both portrait and landscape viewports.
      for (const n of [2, 3, 4]) {
        const subSessions = sessions.slice(1, 1 + n)
        for (const vp of [{ width: 380, height: 900 }, { width: 1280, height: 760 }]) {
          const c = buildLiveCosmos(subSessions, allSnaps, vp, new Map(), 1.0, true)
          assert.equal(c.systems.length, n)
          for (let i = 0; i < c.systems.length; i++) {
            for (let j = i + 1; j < c.systems.length; j++) {
              const a = c.systems[i].state, b = c.systems[j].state
              const dist = Math.hypot(a.cx - b.cx, a.cy - b.cy)
              assert.ok(dist >= (a.rx + b.rx) * 0.92, `Overlap at N=${n} ${vp.width}x${vp.height}: dist=${dist}, rx=${a.rx}+${b.rx}`)
            }
          }
        }
      }

      // All-idle Live enters Standby without showing old idle teams and renders static Dormant Resonance Sphere at 0 FPS.
      const idleOnly = buildLiveCosmos(
        [sessions[0], sessions[5]],
        allSnaps,
        { width: 900, height: 600 },
        new Map(),
        1.0,
        true,
      )
      assert.equal(idleOnly.systems.length, 0)
      assert.equal(idleOnly.isFallbackIdle, true)
      assert.equal(idleOnly.hasMotion, false)
      assert.equal(neuralMotionInterval(idleOnly.hasMotion, { visible: true, live: true, mode: 'full' }), null)
      const standbyRec: CanvasRecorder = { gradients: 0, maxShadowBlur: 0, texts: [], draws: 0 }
      const standbyCtx = createMockCanvasContext(standbyRec)
      renderLiveStandbyFrame(standbyCtx, { width: 900, height: 600 }, 2)
      assert.equal(standbyRec.gradients, 0)
      assert.equal(standbyRec.maxShadowBlur, 0)
      assert.ok(standbyRec.draws > 0)

      // Per-system hover braking & Live cosmos rendering / hit-testing invariants.
      for (let i = 0; i < 8; i++) stepLiveCosmos(cosmos2, 0.05, 'full', null, null)
      for (let i = 0; i < 12; i++) stepLiveCosmos(cosmos2, 0.05, 'full', { sessionId: 't3:w2', nodeId: 't3:w2-run' }, null)
      assert.ok(cosmos2.systems[1].state.orbitVel < 0.02, 'hovered system must brake smoothly')
      assert.ok(cosmos2.systems[0].state.orbitVel > 0.05, 'non-hovered working system must continue orbiting')

      const bgCtx = document.createElement('canvas').getContext('2d')!
      paintLiveCosmosBackdrop(bgCtx, cosmos2)
      const pills = renderLiveCosmosFrame(liveCtx, cosmos2, 2.5, 'full', { sessionId: 't3:w2', nodeId: 't3:w2-run' }, null, 2)
      assert.ok(pills.length >= 1)

      const s0Node = cosmos2.systems[0].state.model.byId.get('t3:w1-run')!
      assert.deepEqual(hitLiveCosmos(cosmos2, s0Node.x, s0Node.y, pills), { sessionId: 't3:w1', nodeId: 't3:w1-run' })
      const s1Lead = cosmos2.systems[1].state
      assert.deepEqual(hitLiveCosmos(cosmos2, s1Lead.cx, s1Lead.cy, pills), { sessionId: 't3:w2', nodeId: 'lead' })

      assert.equal(liveRec.gradients, 0)
      assert.equal(liveRec.maxShadowBlur, 0)
      assert.ok(offscreens.length > 0 && offscreens.every(r => r.maxShadowBlur === 0))
    })
  })

  it('enforces sameRealProject boundaries, resolves all AI brands (Lead + sub-agents), glides smoothly, and surfaces active Lead status', () => {
    withMockDocument(offscreens => {
      const liveRec: CanvasRecorder = { gradients: 0, maxShadowBlur: 0, texts: [], draws: 0 }
      const liveCtx = createMockCanvasContext(liveRec)

      // 1. Project bridge truth table
      assert.equal(sameRealProject('quick-vendor', 'quick-vendor'), true)
      assert.equal(sameRealProject('quick-vendor', 'AgentFlow'), false)
      assert.equal(sameRealProject('No project', 'No project'), false)
      assert.equal(sameRealProject(null, null), false)

      // 2. Brand resolution across runtimes and model names (e.g. Grok where runtime is null)
      assert.equal(resolveBrand('claude', null), 'claude')
      assert.equal(resolveBrand('codex', 'gpt-6.1-sol'), 'codex')
      assert.equal(resolveBrand('gemini', 'gemini-3.8-flash'), 'gemini')
      assert.equal(resolveBrand(null, 'grok-4.7-build-fast'), 'grok')
      assert.equal(resolveBrand('copilot', null), 'copilot')
      assert.equal(resolveBrand('cursor', null), 'cursor')
      assert.equal(resolveBrand(null, null), 'generic')

      // 3. Render full frames across every AI brand for both Lead shells and outer sub-agents
      const brands: Array<{ expected: NeuralBrand; runtime: AgentRuntime | null; model: string | null }> = [
        { expected: 'claude', runtime: 'claude', model: 'claude-opus-5-5' },
        { expected: 'codex', runtime: 'codex', model: 'gpt-6.1-sol' },
        { expected: 'gemini', runtime: 'gemini', model: 'gemini-3.8-flash' },
        { expected: 'grok', runtime: null, model: 'grok-4.7' },
        { expected: 'copilot', runtime: 'copilot', model: 'copilot-chat' },
        { expected: 'cursor', runtime: 'cursor', model: 'cursor-small' },
        { expected: 'generic', runtime: null, model: null },
      ]
      for (const b of brands) {
        const snap = makeTeam(
          [
            makeLead({ runtime: b.runtime, model: b.model, status: 'running' }),
            makeAgent('d-1', { runtime: b.runtime, model: b.model, status: 'done' }),
            makeAgent('w-act', {
              runtime: b.runtime,
              model: b.model,
              status: 'running',
              activities: [{ id: 'a1', type: 'command_execution', toolName: null, title: 'build', startedAt: 1 }],
            }),
            makeAgent('w-think', { runtime: b.runtime, model: b.model, status: 'thinking' }),
            makeAgent('w-sent', { runtime: b.runtime, model: b.model, status: 'done' }),
          ],
          [
            makeTask('d-1', { delivery: 'received' }),
            makeTask('w-act', { status: 'working', delivery: 'none' }),
            makeTask('w-think', { status: 'working', delivery: 'none' }),
            makeTask('w-sent', { status: 'done', delivery: 'delivered' }),
          ],
          `t3:brand-${b.expected}`,
          BRAND_META[b.expected].label,
        )
        const model = buildNeuralModel(snap)
        assert.equal(model.leadBrand, b.expected)
        assert.equal(model.shell.brand, b.expected)
        const st = layoutNeuralScene(model, { width: 800, height: 600 })
        renderNeuralFrame(liveCtx, st, 2.5, 'full', 'w-act', null, 2)
      }

      // 4. Smooth anchor glide when working system count shifts from 2 -> 3
      const prevStates = new Map<string, NeuralRenderState>()
      const sess3: SessionInfo[] = [
        { id: 't3:s1', label: 'S1', status: 'active', startTime: 1, lastActivityTime: 10 },
        { id: 't3:s2', label: 'S2', status: 'active', startTime: 2, lastActivityTime: 20 },
        { id: 't3:s3', label: 'S3', status: 'active', startTime: 3, lastActivityTime: 30 },
      ]
      const soloSettledSnap = (id: string, proj: string): TeamSnapshot => ({
        ...makeTeam(
          [
            makeLead({ status: 'running' }),
            ...Array.from({ length: 7 }, (_, i) => makeAgent(`${id}-d${i}`, { status: 'done' })),
          ],
          Array.from({ length: 7 }, (_, i) => makeTask(`${id}-d${i}`, { delivery: 'received' })),
          id,
          id,
        ),
        project: proj,
      })
      const snaps3: Record<string, TeamSnapshot> = {
        't3:s1': soloSettledSnap('t3:s1', 'quick-vendor'),
        't3:s2': soloSettledSnap('t3:s2', 'quick-vendor'),
        't3:s3': soloSettledSnap('t3:s3', 'AgentFlow'),
      }
      assert.equal(buildNeuralModel(snaps3['t3:s1']).leadActive, true)
      assert.equal(buildNeuralModel(snaps3['t3:s1']).hasMotion, true)

      const cBefore = buildLiveCosmos(sess3.slice(0, 2), snaps3, { width: 380, height: 900 }, prevStates, 1.0, true)
      const oldY = cBefore.systems[0].state.cy
      const cAfter = buildLiveCosmos(sess3, snaps3, { width: 380, height: 900 }, prevStates, 1.1, true, cBefore.slotOrder)
      assert.equal(cAfter.systems[0].state.cy, oldY, 'expanding cosmos must start from previous anchor before gliding')
      assert.notEqual(cAfter.systems[0].targetCy, oldY)
      stepLiveCosmos(cAfter, 0.05, 'full', null, null)
      assert.ok(Math.abs(cAfter.systems[0].state.cy - cAfter.systems[0].targetCy) < Math.abs(oldY - cAfter.systems[0].targetCy))
      for (let i = 0; i < 40; i++) stepLiveCosmos(cAfter, 0.05, 'full', null, null)
      assert.equal(cAfter.systems[0].state.cy, cAfter.systems[0].targetCy)

      renderLiveCosmosFrame(liveCtx, cAfter, 3.0, 'full', null, null, 2)
      assert.ok(liveRec.texts.some(t => t.includes('lead working')), 'active Lead with 0 active children must show lead working subtitle')
      assert.equal(liveRec.gradients, 0)
      assert.equal(liveRec.maxShadowBlur, 0)
      assert.ok(offscreens.length > 0 && offscreens.every(r => r.maxShadowBlur === 0))
    })
  })

  it('renders Focus & All modes with zero shadows/live gradients, hover-only pills, and accurate hit-testing', () => {
    withMockDocument(offscreens => {
      const liveRec: CanvasRecorder = { gradients: 0, maxShadowBlur: 0, texts: [], draws: 0 }
      const liveCtx = createMockCanvasContext(liveRec)

      const settled = [
        makeAgent('s-1', { status: 'done', runtime: 'claude' }),
        makeAgent('s-2', { status: 'done', runtime: 'codex' }),
      ]
      const snap = makeTeam(
        [
          makeLead(),
          ...settled,
          makeAgent('w-run', { status: 'running', runtime: 'codex' }),
          makeAgent('w-wait', { status: 'waiting_approval', requestKind: 'exec', runtime: 'gemini' }),
        ],
        [
          makeTask('s-1', { delivery: 'received' }),
          makeTask('s-2', { delivery: 'received' }),
          makeTask('w-run', { status: 'working', delivery: 'none' }),
          makeTask('w-wait', { status: 'working', delivery: 'none' }),
        ],
      )
      const viewport = { width: 900, height: 600 }
      const state = layoutNeuralScene(buildNeuralModel(snap), viewport)

      const bgCtx = document.createElement('canvas').getContext('2d')!
      paintNeuralBackdrop(bgCtx, viewport.width, viewport.height, state.cx, state.cy, state.model.shell.r, state.rx, state.ry, false, false, false)

      // Rest state: only Needs-You node has a label pill.
      const restPills = renderNeuralFrame(liveCtx, state, 3.0, 'full', null, null, 2)
      assert.deepEqual(restPills.map(p => p.node.id), ['w-wait'])

      // Hovering normal running node adds its pill alongside Needs-You.
      const hoverRunPills = renderNeuralFrame(liveCtx, state, 3.0, 'full', 'w-run', null, 2)
      assert.deepEqual(new Set(hoverRunPills.map(p => p.node.id)), new Set(['w-wait', 'w-run']))

      // Hovering a settled shell vertex reveals its pill.
      const hoverVertPills = renderNeuralFrame(liveCtx, state, 3.0, 'full', 's-1', null, 2)
      assert.deepEqual(new Set(hoverVertPills.map(p => p.node.id)), new Set(['w-wait', 's-1']))

      // Solo decorative vert never spawns a pill and never hit-tests.
      const soloState = layoutNeuralScene(buildNeuralModel(makeTeam([makeLead({ status: 'idle' })], [])), viewport)
      renderNeuralFrame(liveCtx, soloState, 3.0, 'still', null, null, 1)
      const decorVert = soloState.model.shell.verts.find(v => Math.hypot(v.x - soloState.cx, v.y - soloState.cy) > 25)!
      assert.ok(decorVert)
      assert.equal(decorVert.decorative, true)
      assert.equal(computeVisibleLabels(soloState, decorVert.id, 1).length, 0)
      assert.equal(hitNeuralNode(soloState, decorVert.x, decorVert.y, []), null)

      // Hit-test live node, pill hitbox, settled shell vertex, and lead core.
      const runNode = state.model.byId.get('w-run')!
      assert.equal(hitNeuralNode(state, runNode.x, runNode.y, restPills), 'w-run')
      const waitPill = restPills[0]
      assert.equal(hitNeuralNode(state, waitPill.x + 2, waitPill.y + 2, restPills), 'w-wait')
      const realVert = state.model.shell.verts.find(v => v.id === 's-1')!
      assert.equal(hitNeuralNode(state, realVert.x, realVert.y, []), 's-1')
      assert.equal(hitNeuralNode(state, state.cx, state.cy, []), 'lead')

      // Multi-session overview cards + sorting + hit-testing.
      const sessions: SessionInfo[] = [
        { id: 't3:idle', label: 'Idle Team', status: 'completed', startTime: 1, lastActivityTime: 5 },
        { id: 't3:wait', label: 'Wait Team', status: 'active', startTime: 2, lastActivityTime: 6 },
        { id: 't3:work', label: 'Work Team', status: 'active', startTime: 3, lastActivityTime: 7 },
      ]
      const snapshots: Record<string, TeamSnapshot> = {
        't3:idle': makeTeam([makeLead({ status: 'idle' })], [], 't3:idle', 'Idle Team'),
        't3:wait': makeTeam([makeLead(), makeAgent('ask', { status: 'waiting_input' })], [makeTask('ask', { status: 'working', delivery: 'none' })], 't3:wait', 'Wait Team'),
        't3:work': makeTeam([makeLead(), makeAgent('wrk', { status: 'running' })], [makeTask('wrk', { status: 'working', delivery: 'none' })], 't3:work', 'Work Team'),
      }
      const cards = buildOverviewCards(sessions, snapshots, viewport)
      assert.equal(cards.length, 3)
      assert.equal(cards[0].sessionId, 't3:wait')
      assert.equal(cards[1].sessionId, 't3:work')
      renderOverviewFrame(liveCtx, cards, viewport, 3.0, 'full', 't3:wait', 't3:work', 2)
      for (const card of cards) {
        assert.equal(hitOverviewSession(cards, card.cx, card.cy), card.sessionId)
      }

      // Rendering invariants: zero gradients and zero shadowBlur on the live canvas context.
      assert.equal(liveRec.gradients, 0, 'gradients must never be allocated on live canvas context')
      assert.equal(liveRec.maxShadowBlur, 0, 'shadowBlur must remain 0 on live canvas context')
      assert.ok(offscreens.length > 0 && offscreens.every(r => r.maxShadowBlur === 0), 'offscreen sprites/backdrops must not use shadowBlur')
    })
  })
})

describe('NeuralShellGraph SSR & CSS guards', () => {
  it('renders Focus/All switch, session strip, and Jump button for multi-session waiting teams, and hides switch when single-session', () => {
    const waitSnap = makeTeam(
      [makeLead(), makeAgent('approver', { name: 'ApproverBot', status: 'waiting_approval' })],
      [makeTask('approver', { status: 'working', delivery: 'none' })],
      't3:s1',
      'Alpha Shell',
    )
    const idleSnap = makeTeam([makeLead({ status: 'idle' })], [], 't3:s2', 'Beta Shell')
    const sessions: SessionInfo[] = [
      { id: 't3:s1', label: 'Alpha Shell', status: 'active', startTime: 1, lastActivityTime: 10 },
      { id: 't3:s2', label: 'Beta Shell', status: 'completed', startTime: 2, lastActivityTime: 5 },
    ]

    const multiHtml = renderToStaticMarkup(
      <NeuralShellGraph
        sessions={sessions}
        selectedSessionId="t3:s1"
        onSelectSession={() => {}}
        teamSnapshots={{ 't3:s1': waitSnap, 't3:s2': idleSnap }}
        live
        visible
        animationMode="full"
        selectedAgentId={null}
        onSelect={() => {}}
      />,
    )
    assert.match(multiHtml, />Live<\/button>/)
    assert.match(multiHtml, />Focus<\/button>/)
    assert.match(multiHtml, />All<\/button>/)
    assert.match(multiHtml, /class="af-ns-session-trigger"/)
    assert.match(multiHtml, /aria-haspopup="listbox"/)
    assert.match(multiHtml, /class="af-ns-jump"/)
    assert.match(multiHtml, /ApproverBot/)
    assert.doesNotMatch(multiHtml, /class="af-ns-sessions"/)

    const singleHtml = renderToStaticMarkup(
      <NeuralShellGraph
        sessions={[sessions[1]]}
        selectedSessionId="t3:s2"
        onSelectSession={() => {}}
        teamSnapshots={{ 't3:s2': idleSnap }}
        live
        visible
        animationMode="full"
        selectedAgentId={null}
        onSelect={() => {}}
      />,
    )
    assert.doesNotMatch(singleHtml, /af-ns-session-trigger/)
    assert.doesNotMatch(singleHtml, /af-ns-view-switch/)
    assert.doesNotMatch(singleHtml, /af-ns-jump/)

    const soloSettledLeadSnap = makeTeam(
      [makeLead({ status: 'running' }), makeAgent('d-1', { status: 'done' })],
      [makeTask('d-1', { delivery: 'received' })],
      't3:lead-only',
      'Lead Only Team',
    )
    const leadOnlyHtml = renderToStaticMarkup(
      <NeuralShellGraph
        sessions={[
          { id: 't3:lead-only', label: 'Lead Only Team', status: 'active', startTime: 3, lastActivityTime: 20 },
          sessions[1],
        ]}
        selectedSessionId="t3:lead-only"
        onSelectSession={() => {}}
        teamSnapshots={{ 't3:lead-only': soloSettledLeadSnap, 't3:s2': idleSnap }}
        live
        visible
        animationMode="full"
        selectedAgentId={null}
        onSelect={() => {}}
      />,
    )
    assert.match(leadOnlyHtml, /Live · 1 Working/)
    assert.match(leadOnlyHtml, /lead working/)

    const focusBoardHtml = renderToStaticMarkup(
      <NeuralShellGraph
        sessions={sessions}
        selectedSessionId="t3:s1"
        onSelectSession={() => {}}
        teamSnapshots={{ 't3:s1': waitSnap, 't3:s2': idleSnap }}
        live
        visible
        animationMode="full"
        selectedAgentId={null}
        onSelect={() => {}}
        preferredLiveMode="focus"
        onOpenInBoard={() => {}}
      />,
    )
    assert.match(focusBoardHtml, /class="af-ns-board-btn"[^>]*>Board ↗<\/button>/)
    assert.match(focusBoardHtml, /aria-pressed="true"[^>]*>Focus<\/button>/)
    assert.match(focusBoardHtml, /aria-pressed="false"[^>]*>Live<\/button>/)

    const relayLink = { fromSessionId: 't3:lead-only', fromAgentId: 'lead', toSessionId: 't3:s2', toAgentId: 'd-2', kind: 'send' as const, updatedAt: 42 }
    const linkedSnap = {
      ...soloSettledLeadSnap,
      crossLinks: [relayLink],
    }
    const partnerIdleSnap = makeTeam(
      [makeLead({ status: 'idle' }), makeAgent('d-2', { status: 'done' })],
      [makeTask('d-2', { delivery: 'received' })],
      't3:s2',
      'Linked Origin',
    )
    const linkedHtml = renderToStaticMarkup(
      <NeuralShellGraph
        sessions={[
          { id: 't3:lead-only', label: 'Lead Only Team', status: 'active', startTime: 3, lastActivityTime: 20 },
          sessions[1],
        ]}
        selectedSessionId="t3:lead-only"
        onSelectSession={() => {}}
        teamSnapshots={{ 't3:lead-only': linkedSnap, 't3:s2': partnerIdleSnap }}
        live
        visible
        animationMode="full"
        selectedAgentId={null}
        onSelect={() => {}}
      />,
    )
    assert.match(linkedHtml, /Live · 1 Working/)
    assert.match(linkedHtml, /\+1 linked/)

    const allIdleHtml = renderToStaticMarkup(
      <NeuralShellGraph
        sessions={sessions}
        selectedSessionId="t3:s2"
        onSelectSession={() => {}}
        teamSnapshots={{
          't3:s1': makeTeam([makeLead({ status: 'idle' })], [], 't3:s1', 'Idle One'),
          't3:s2': partnerIdleSnap,
        }}
        live
        visible
        animationMode="full"
        selectedAgentId={null}
        onSelect={() => {}}
      />,
    )
    assert.match(allIdleHtml, /Live · Standby/)
    assert.match(allIdleHtml, /all quiet · standby/)
    assert.match(allIdleHtml, /class="af-ns-standby"/)
    assert.match(allIdleHtml, /Latest \(Focus\)/)
  })

  it('assigns varied 3D orbital planes & mixed directions, prefers foreground nodes on hit, and renders cross-session relays', () => {
    withMockDocument(offscreens => {
      const liveRec: CanvasRecorder = { gradients: 0, maxShadowBlur: 0, texts: [], draws: 0 }
      const liveCtx = createMockCanvasContext(liveRec)

      const multiWorkerSnap = makeTeam(
        [
          makeLead(),
          makeAgent('w1', { status: 'running' }),
          makeAgent('w2', { status: 'running' }),
          makeAgent('w3', { status: 'thinking' }),
          makeAgent('w4', { status: 'running' }),
        ],
        [makeTask('w1', { status: 'working', delivery: 'none' }), makeTask('w2', { status: 'working', delivery: 'none' })],
      )
      const st = layoutNeuralScene(buildNeuralModel(multiWorkerSnap), { width: 800, height: 600 })
      const workers = st.model.live.filter(n => n.kind !== 'lead')
      assert.equal(new Set(workers.map(w => w.orbitDir)).size, 2, 'must mix CW and CCW orbital directions')
      assert.ok(workers.every(w => Math.abs(w.orbitIncX) >= 0.9), 'must assign steep 3D inclinations')
      assert.ok(new Set(workers.map(w => Math.round(w.orbitIncX * 100))).size >= 2, 'must assign distinct 3D inclinations')

      st.orbitPhase = 1.1
      updateNeuralOrbits(st, 4.0, true)
      assert.ok(workers.some(w => Math.abs(w.orbitZ) > 0.2), '3D orbits must produce strong nonzero depth z')
      const basePos = workers.map(w => [w.x, w.y])
      const scales = new Set<number>()
      for (const ph of [0.3, 1.1, 2.2, 3.4]) {
        st.orbitPhase = ph
        updateNeuralOrbits(st, 4.0, true)
        workers.forEach(w => scales.add(Math.round(w.orbitScale * 100) / 100))
      }
      assert.ok(Math.max(...scales) - Math.min(...scales) >= 0.25, '3D depth must modulate orbitScale by >= 0.25')

      // Interactive pointer / drag 3D camera tilt must visibly shift projected 3D node positions
      st.orbitPhase = 1.1
      st.viewTiltX = 0.24
      st.viewTiltY = -0.26
      updateNeuralOrbits(st, 4.0, true)
      assert.ok(workers.some((w, i) => Math.hypot(w.x - basePos[i][0], w.y - basePos[i][1]) > 1.5))
      st.viewTiltX = 0
      st.viewTiltY = 0

      // When a front worker and back worker overlap on screen, hitNeuralNode must pick the foreground node.
      const backNode = workers.find(w => w.orbitZ < 0) ?? workers[0]
      const frontNode = workers.find(w => w.id !== backNode.id) ?? workers[1]
      backNode.x = 300; backNode.y = 300; backNode.orbitZ = -0.7; backNode.orbitScale = 0.8
      frontNode.x = 302; frontNode.y = 300; frontNode.orbitZ = 0.75; frontNode.orbitScale = 1.1
      assert.equal(hitNeuralNode(st, 301, 300, []), frontNode.id)

      // Cross-session relay pulls an idle owner session into Live cosmos and resolves tether directly to borrowed worker.
      const relayLink = {
        fromSessionId: 't3:new',
        fromAgentId: 'new-lead',
        toSessionId: 't3:owner',
        toAgentId: 'slice-g',
        kind: 'send' as const,
        updatedAt: 99,
      }
      const ownerSnap: TeamSnapshot = {
        ...makeTeam(
          [
            makeLead({ id: 'owner-lead', status: 'idle' }),
            makeAgent('slice-g', { parentId: 'owner-lead', name: 'Slice G', status: 'done' }),
          ],
          [makeTask('slice-g', { parentId: 'owner-lead', delivery: 'received' })],
          't3:owner',
          'รับช่วงงาน Handoff ในฐานะ Lead',
        ),
        project: 'quick-vendor',
        crossLinks: [relayLink],
      }
      const newSnap: TeamSnapshot = {
        ...makeTeam(
          [makeLead({ id: 'new-lead', name: 'New Handoff', status: 'thinking' })],
          [],
          't3:new',
          'Continue Lead Handoff Progress',
        ),
        project: 'quick-vendor',
        crossLinks: [relayLink],
      }
      const cosmos = buildLiveCosmos(
        [
          { id: 't3:owner', label: 'Owner', status: 'completed', startTime: 1, lastActivityTime: 50 },
          { id: 't3:new', label: 'New', status: 'active', startTime: 2, lastActivityTime: 99 },
        ],
        { 't3:owner': ownerSnap, 't3:new': newSnap },
        { width: 380, height: 800 },
        new Map(),
        2.0,
        true,
      )
      assert.equal(cosmos.systems.length, 2, 'idle cross-link owner must join active caller in Live cosmos')
      const ownerSys = cosmos.systems.find(s => s.sessionId === 't3:owner')!
      const newSys = cosmos.systems.find(s => s.sessionId === 't3:new')!

      const ownerInitX = ownerSys.state.cx
      const ownerInitY = ownerSys.state.cy
      const newInitX = newSys.state.cx
      const newInitY = newSys.state.cy
      stepLiveCosmos(cosmos, 1.5, 'full', null, null)
      assert.equal(ownerSys.state.cx, ownerInitX, 'owner Lead must stay stationary without orbiting another Lead')
      assert.equal(ownerSys.state.cy, ownerInitY)
      assert.equal(newSys.state.cx, newInitX)
      assert.equal(newSys.state.cy, newInitY)

      // Passive historical read from an idle caller into an active session must NOT pull the idle Lead into Live cosmos
      const passiveRead = {
        fromSessionId: 't3:idle-reader',
        fromAgentId: 'idle-lead',
        toSessionId: 't3:new',
        toAgentId: 'new-lead',
        kind: 'read' as const,
        updatedAt: 50,
      }
      const noPassivePull = buildLiveCosmos(
        [
          { id: 't3:idle-reader', label: 'IdleReader', status: 'completed', startTime: 1, lastActivityTime: 50 },
          { id: 't3:new', label: 'New', status: 'active', startTime: 2, lastActivityTime: 99 },
        ],
        {
          't3:idle-reader': {
            ...makeTeam([makeLead({ id: 'idle-lead', status: 'idle' })], [], 't3:idle-reader', 'Idle Reader'),
            project: 'quick-vendor',
            crossLinks: [passiveRead],
          },
          't3:new': { ...newSnap, crossLinks: [passiveRead] },
        },
        { width: 380, height: 800 },
        new Map(),
        2.0,
        true,
      )
      assert.deepEqual(noPassivePull.systems.map(s => s.sessionId), ['t3:new'])

      const tethers = liveCosmosCrossTethers(cosmos)
      assert.equal(tethers.length, 1)
      assert.equal(tethers[0].fromNode.id, 'new-lead')
      assert.equal(tethers[0].toNode.id, 'slice-g')

      const livePills = renderLiveCosmosFrame(liveCtx, cosmos, 2.0, 'full', null, null, 2)
      const sliceG = tethers[0].toNode
      const pulledDistToNew = Math.hypot(sliceG.x - newSys.state.cx, sliceG.y - newSys.state.cy)
      const pulledDistFromOwner = Math.hypot(sliceG.x - ownerSys.state.cx, sliceG.y - ownerSys.state.cy)
      const hostDist = Math.hypot(ownerSys.state.cx - newSys.state.cx, ownerSys.state.cy - newSys.state.cy)
      assert.ok(pulledDistToNew < hostDist, 'borrowed worker must be pulled out toward borrowing New Lead')
      assert.ok(pulledDistFromOwner > ownerSys.state.model.shell.r + 20, 'borrowed worker must be pulled clear outside owner Lead shell')
      assert.deepEqual(hitLiveCosmos(cosmos, sliceG.x, sliceG.y, livePills), { sessionId: 't3:owner', nodeId: 'slice-g' })

      // Dormant Origin Dim + Tidal Shell Pull + Energized New Lead Siphon when borrowed sub-agent is actively working
      const siphonRec: CanvasRecorder = { gradients: 0, maxShadowBlur: 0, texts: [], draws: 0 }
      const siphonCtx = createMockCanvasContext(siphonRec)
      const siphonSettled = Array.from({ length: 18 }, (_, i) =>
        makeAgent(`o-d${i}`, { parentId: 'owner-lead', status: 'done', runtime: i % 2 === 0 ? 'claude' : 'codex' }),
      )
      const siphonLink = {
        fromSessionId: 't3:siphon-new',
        fromAgentId: 'new-lead',
        toSessionId: 't3:siphon-owner',
        toAgentId: 'slice-g',
        kind: 'send' as const,
        updatedAt: 199,
      }
      const siphonOwnerSnap: TeamSnapshot = {
        ...makeTeam(
          [
            makeLead({ id: 'owner-lead', status: 'idle' }),
            ...siphonSettled,
            makeAgent('slice-g', { parentId: 'owner-lead', name: 'Slice G', status: 'running' }),
          ],
          [
            ...siphonSettled.map(a => makeTask(a.id, { parentId: 'owner-lead', delivery: 'received' })),
            makeTask('slice-g', { parentId: 'owner-lead', status: 'working', delivery: 'none' }),
          ],
          't3:siphon-owner',
          'รับช่วงงาน Handoff ในฐานะ Lead',
        ),
        project: 'quick-vendor',
        crossLinks: [siphonLink],
      }
      const siphonNewSnap: TeamSnapshot = {
        ...makeTeam(
          [makeLead({ id: 'new-lead', name: 'New Handoff', status: 'idle' }), makeAgent('n-d1', { parentId: 'new-lead', status: 'done' })],
          [makeTask('n-d1', { parentId: 'new-lead', delivery: 'received' })],
          't3:siphon-new',
          'Continue Lead Handoff Progress',
        ),
        project: 'quick-vendor',
        crossLinks: [siphonLink],
      }
      const siphonCosmos = buildLiveCosmos(
        [
          { id: 't3:siphon-owner', label: 'Owner', status: 'completed', startTime: 1, lastActivityTime: 50 },
          { id: 't3:siphon-new', label: 'New', status: 'active', startTime: 2, lastActivityTime: 199 },
        ],
        { 't3:siphon-owner': siphonOwnerSnap, 't3:siphon-new': siphonNewSnap },
        { width: 380, height: 800 },
        new Map(),
        2.0,
        true,
      )
      assert.equal(siphonCosmos.systems.length, 2)
      renderLiveCosmosFrame(siphonCtx, siphonCosmos, 2.0, 'full', null, null, 2)
      const sOwner = siphonCosmos.systems.find(s => s.sessionId === 't3:siphon-owner')!
      const sNew = siphonCosmos.systems.find(s => s.sessionId === 't3:siphon-new')!
      assert.ok(sOwner.state.tidalPull && sOwner.state.tidalPull.strength > 0.5, 'dormant lending Origin shell must receive tidalPull')
      assert.ok(sNew.state.siphonIn && sNew.state.siphonIn.strength > 0.7, 'borrowing New Lead must receive energized siphonIn swarm')
      const pull = sOwner.state.tidalPull!
      let alignedMax = 0
      let oppositeMax = 0
      for (const v of sOwner.state.model.shell.verts) {
        const vx = v.x - sOwner.state.cx
        const vy = v.y - sOwner.state.cy
        const distFromCenter = Math.hypot(vx, vy)
        const along = (vx * pull.ux + vy * pull.uy) / Math.max(1, sOwner.state.model.shell.r)
        if (along > 0.75 && distFromCenter > alignedMax) alignedMax = distFromCenter
        if (along < -0.55 && distFromCenter > oppositeMax) oppositeMax = distFromCenter
      }
      assert.ok(alignedMax > oppositeMax * 1.12, `tidal pull must stretch shell vertices facing New Lead (alignedMax=${alignedMax}, oppositeMax=${oppositeMax})`)
      assert.ok(siphonRec.texts.some(t => t.includes('1 shared')), 'dormant Origin subtitle must say shared rather than working')
      assert.equal(siphonRec.texts.some(t => !t.includes('⇄') && t.includes('1 working')), false, 'dormant Origin must not claim active 1 working')
      assert.ok(siphonRec.texts.some(t => t.includes('⇄ 1 working')), 'borrowing New Lead subtitle must highlight ⇄ 1 working')
      assert.equal(siphonRec.gradients, 0)
      assert.equal(siphonRec.maxShadowBlur, 0)

      // Bidirectional reversed cross-link direction (borrowed sub-agent sends back to borrowing New Lead)
      const revRec: CanvasRecorder = { gradients: 0, maxShadowBlur: 0, texts: [], draws: 0 }
      const revCtx = createMockCanvasContext(revRec)
      const revLink = {
        fromSessionId: 't3:siphon-owner',
        fromAgentId: 'slice-g',
        toSessionId: 't3:siphon-new',
        toAgentId: 'new-lead',
        kind: 'send' as const,
        updatedAt: 210,
      }
      const revOwnerSnap: TeamSnapshot = { ...siphonOwnerSnap, crossLinks: [revLink] }
      const revNewSnap: TeamSnapshot = { ...siphonNewSnap, crossLinks: [revLink] }
      const revCosmos = buildLiveCosmos(
        [
          { id: 't3:siphon-owner', label: 'Owner', status: 'completed', startTime: 1, lastActivityTime: 50 },
          { id: 't3:siphon-new', label: 'New', status: 'active', startTime: 2, lastActivityTime: 210 },
        ],
        { 't3:siphon-owner': revOwnerSnap, 't3:siphon-new': revNewSnap },
        { width: 380, height: 800 },
        new Map(),
        2.0,
        true,
      )
      assert.equal(revCosmos.systems.length, 2)
      const revPills = renderLiveCosmosFrame(revCtx, revCosmos, 2.0, 'full', null, null, 2)
      const rOwner = revCosmos.systems.find(s => s.sessionId === 't3:siphon-owner')!
      const rNew = revCosmos.systems.find(s => s.sessionId === 't3:siphon-new')!
      const rSliceG = rOwner.state.model.byId.get('slice-g')!
      assert.ok(rOwner.state.tidalPull && rOwner.state.tidalPull.strength > 0.5, 'reversed crossLink must still apply tidalPull to Origin shell')
      assert.ok(rNew.state.siphonIn && rNew.state.siphonIn.strength > 0.7, 'reversed crossLink must still energize borrowing New Lead')
      assert.ok(Math.hypot(rSliceG.x - rOwner.state.cx, rSliceG.y - rOwner.state.cy) > rOwner.state.model.shell.r + 20, 'reversed crossLink must pull shared worker clear outside Origin shell')
      assert.deepEqual(hitLiveCosmos(revCosmos, rSliceG.x, rSliceG.y, revPills), { sessionId: 't3:siphon-owner', nodeId: 'slice-g' })
      assert.ok(revRec.texts.some(t => t.includes('1 shared')), 'reversed crossLink must label dormant Origin as shared')
      assert.equal(revRec.texts.some(t => !t.includes('⇄') && t.includes('1 working')), false)
      assert.ok(revRec.texts.some(t => t.includes('⇄ 1 working')), 'reversed crossLink must promote borrowing New Lead to ⇄ 1 working')
      assert.equal(revRec.gradients, 0)
      assert.equal(revRec.maxShadowBlur, 0)

      // Partial ghost shell & peeling shards never inflate real model.shell.verts, preserve hit-test, and support full/low/still with 0 gradients
      const newShellBefore = rNew.state.model.shell.verts.length
      for (const mode of ['full', 'low', 'still'] as const) {
        renderLiveCosmosFrame(revCtx, revCosmos, 3.2, mode, null, null, 2)
      }
      assert.equal(rNew.state.model.shell.verts.length, newShellBefore, 'ghost shell must not mutate real done vertices in model.shell.verts')
      assert.deepEqual(hitLiveCosmos(revCosmos, rSliceG.x, rSliceG.y, revPills), { sessionId: 't3:siphon-owner', nodeId: 'slice-g' })
      assert.equal(revRec.gradients, 0)
      assert.equal(revRec.maxShadowBlur, 0)

      // Two active sub-agents must occupy separated non-overlapping 3D rings, and 1-worker teams must span wide orbital angles
      const twoSnap = makeTeam(
        [
          makeLead(),
          makeAgent('w-alpha', { status: 'running' }),
          makeAgent('w-beta', { status: 'thinking' }),
        ],
        [
          makeTask('w-alpha', { status: 'working', delivery: 'none' }),
          makeTask('w-beta', { status: 'working', delivery: 'none' }),
        ],
        't3:two-sub',
        'Two Subagents',
      )
      const twoScene = layoutNeuralScene(buildNeuralModel(twoSnap), { width: 700, height: 500 })
      const twoLive = twoScene.model.live.filter(n => n.kind !== 'lead')
      assert.equal(twoLive.length, 2)
      assert.ok(Math.abs(twoLive[0].orbitF - twoLive[1].orbitF) >= 0.14, '2 sub-agents must occupy distinct orbital radii')
      const dIncY = Math.abs(twoLive[0].orbitIncY - twoLive[1].orbitIncY)
      assert.ok(Math.min(dIncY, Math.PI - dIncY) >= 0.8, '2 sub-agents must separate orbital roll angles modulo PI')
      assert.ok(Math.abs(Math.abs(twoLive[0].orbitIncX) - Math.abs(twoLive[1].orbitIncX)) >= 0.15, '2 sub-agents must vary 3D tilt angle')

      const soloYaws = Array.from({ length: 6 }, (_, i) => {
        const snap = makeTeam(
          [makeLead({ id: `l-${i}` }), makeAgent(`solo-w-${i}`, { parentId: `l-${i}`, status: 'running' })],
          [makeTask(`solo-w-${i}`, { parentId: `l-${i}`, status: 'working', delivery: 'none' })],
          `t3:sess-${i}`,
          `Solo ${i}`,
        )
        const s = layoutNeuralScene(buildNeuralModel(snap), { width: 700, height: 500 })
        return s.model.live.find(n => n.kind !== 'lead')!.orbitIncY
      })
      assert.ok(Math.max(...soloYaws) - Math.min(...soloYaws) >= 1.2, 'single sub-agent sessions must vary 3D orbital angles')

      // Lead lifecycle bursts: no trigger on initial load or when animated=false; triggers ignite/complete/fail and expires cleanly
      const vp = { width: 700, height: 500 }
      const sIdle = layoutNeuralScene(buildNeuralModel(makeTeam([makeLead({ status: 'idle' })], [], 't3:life', 'Lifecycle')), vp)
      detectSettledTransitions(null, sIdle, 1.0, false, true)
      assert.equal(sIdle.leadEffects.length, 0, 'initial load must not replay start/finish burst')

      const sNoAnim = layoutNeuralScene(buildNeuralModel(makeTeam([makeLead({ status: 'running' })], [], 't3:life', 'Lifecycle')), vp, sIdle)
      detectSettledTransitions(sIdle, sNoAnim, 1.5, false, false)
      assert.equal(sNoAnim.leadEffects.length, 0, 'disabled animations must not spawn lead effects')

      const sRun = layoutNeuralScene(buildNeuralModel(makeTeam([makeLead({ status: 'running' })], [], 't3:life', 'Lifecycle')), vp, sIdle)
      detectSettledTransitions(sIdle, sRun, 2.0, true, true)
      assert.deepEqual(sRun.leadEffects.map(e => e.kind), ['ignite'])
      renderNeuralFrame(liveCtx, sRun, 2.15, 'full', null, null, 2)
      for (let i = 0; i < 4; i++) stepNeuralSimulation(sRun, 0.5, 'full', null, null)
      assert.equal(sRun.leadEffects.length, 0, 'ignite effect must expire smoothly after duration')

      const sDone = layoutNeuralScene(buildNeuralModel(makeTeam([makeLead({ status: 'idle' })], [], 't3:life', 'Lifecycle')), vp, sRun)
      detectSettledTransitions(sRun, sDone, 4.5, true, true)
      assert.deepEqual(sDone.leadEffects.map(e => e.kind), ['complete'])
      renderNeuralFrame(liveCtx, sDone, 4.85, 'full', null, null, 2)
      stepNeuralSimulation(sDone, 0.9, 'full', null, null)
      assert.ok(sDone.corePulse > 0.5, 'complete mid-convergence must pulse lead core')
      renderNeuralFrame(liveCtx, sDone, 5.4, 'full', null, null, 2)
      for (let i = 0; i < 4; i++) stepNeuralSimulation(sDone, 0.5, 'full', null, null)
      assert.equal(sDone.leadEffects.length, 0, 'complete effect must expire cleanly')

      const sFail = layoutNeuralScene(buildNeuralModel(makeTeam([makeLead({ status: 'failed' })], [], 't3:life', 'Lifecycle')), vp, sRun)
      detectSettledTransitions(sRun, sFail, 6.0, true, true)
      assert.deepEqual(sFail.leadEffects.map(e => e.kind), ['fail'])
      renderNeuralFrame(liveCtx, sFail, 6.2, 'full', null, null, 2)
      for (let i = 0; i < 4; i++) stepNeuralSimulation(sFail, 0.5, 'full', null, null)
      assert.equal(sFail.leadEffects.length, 0, 'fail effect must expire cleanly')

      // Brand-new sub-agent launch creates emerge rays from parent without prior dust presence
      const sSubSpawn = layoutNeuralScene(
        buildNeuralModel(
          makeTeam(
            [makeLead({ status: 'running' }), makeAgent('fresh-w', { status: 'running' })],
            [makeTask('fresh-w', { status: 'working', delivery: 'none' })],
            't3:life',
            'Lifecycle',
          ),
        ),
        vp,
        sRun,
      )
      detectSettledTransitions(sRun, sSubSpawn, 6.5, true, true)
      assert.equal(sSubSpawn.emerges.length, 1, 'brand-new sub-agent must trigger launch emerge ray')
      assert.equal(sSubSpawn.emerges[0].startX, sRun.cx)
      assert.equal(sSubSpawn.emerges[0].startY, sRun.cy)
      assert.ok(sSubSpawn.corePulse >= 0.72)
      stepNeuralSimulation(sSubSpawn, 0.3, 'full', null, null)
      renderNeuralFrame(liveCtx, sSubSpawn, 6.8, 'full', null, null, 2)

      // Live Cosmos: initial load suppresses spawn burst, brand-new Lead fires ignite+emerge, finishing Lead lingers in departing until complete+merge expire
      const sAlpha: SessionInfo = { id: 't3:alpha', label: 'Alpha', status: 'active', startTime: 1, lastActivityTime: 10 }
      const sBeta: SessionInfo = { id: 't3:beta', label: 'Beta', status: 'active', startTime: 2, lastActivityTime: 20 }
      const sGamma: SessionInfo = { id: 't3:gamma', label: 'Gamma', status: 'active', startTime: 3, lastActivityTime: 30 }
      const snapAlpha = makeTeam([makeLead({ status: 'running' })], [], 't3:alpha', 'Alpha')
      const snapBeta = makeTeam(
        [makeLead({ status: 'running' }), makeAgent('bw', { status: 'running' })],
        [makeTask('bw', { status: 'working', delivery: 'none' })],
        't3:beta',
        'Beta',
      )
      const snapGamma = makeTeam(
        [makeLead({ status: 'thinking' }), makeAgent('gw', { status: 'running' })],
        [makeTask('gw', { status: 'working', delivery: 'none' })],
        't3:gamma',
        'Gamma',
      )
      const cosmosStates = new Map<string, NeuralRenderState>()
      const cosmosInit = buildLiveCosmos(
        [sAlpha, sBeta],
        { 't3:alpha': snapAlpha, 't3:beta': snapBeta },
        vp,
        cosmosStates,
        1.0,
        true,
        [],
        [],
        false,
      )
      assert.ok(cosmosInit.systems.every(s => s.state.leadEffects.length === 0 && s.state.emerges.length === 0), 'initial Live Cosmos must not replay spawn bursts')

      const cosmosSpawn = buildLiveCosmos(
        [sAlpha, sBeta, sGamma],
        { 't3:alpha': snapAlpha, 't3:beta': snapBeta, 't3:gamma': snapGamma },
        vp,
        cosmosStates,
        2.0,
        true,
        cosmosInit.slotOrder,
        cosmosInit.departing,
        true,
      )
      const gammaSys = cosmosSpawn.systems.find(s => s.sessionId === 't3:gamma')!
      assert.deepEqual(gammaSys.state.leadEffects.map(e => e.kind), ['ignite'])
      assert.equal(gammaSys.state.emerges.length, 1, 'new Lead in Live Cosmos must also ignite initial active sub-agents')

      const snapBetaDone = makeTeam(
        [makeLead({ status: 'idle' }), makeAgent('bw', { status: 'done' })],
        [makeTask('bw', { status: 'done', delivery: 'received' })],
        't3:beta',
        'Beta',
      )
      const cosmosDepart = buildLiveCosmos(
        [sAlpha, sBeta, sGamma],
        { 't3:alpha': snapAlpha, 't3:beta': snapBetaDone, 't3:gamma': snapGamma },
        vp,
        cosmosStates,
        3.0,
        true,
        cosmosSpawn.slotOrder,
        cosmosSpawn.departing,
        true,
      )
      assert.equal(cosmosDepart.systems.some(s => s.sessionId === 't3:beta'), false)
      assert.equal(cosmosDepart.departing.length, 1)
      const depBeta = cosmosDepart.departing[0]
      assert.deepEqual(depBeta.state.leadEffects.map(e => e.kind), ['complete'])
      assert.equal(depBeta.state.merges.length, 1)
      renderLiveCosmosFrame(liveCtx, cosmosDepart, 3.25, 'full', null, null, 2)
      for (let i = 0; i < 6; i++) stepLiveCosmos(cosmosDepart, 0.4, 'full', null, null)
      assert.equal(cosmosDepart.departing.length, 0, 'departing Lead must clean up cleanly after complete+merge expire')

      assert.equal(liveRec.gradients, 0)
      assert.equal(liveRec.maxShadowBlur, 0)
      assert.ok(offscreens.length > 0 && offscreens.every(r => r.maxShadowBlur === 0))
    })
  })

  it('keeps CSS free of prefers-reduced-motion media overrides and CSS keyframe loops', () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const css = fs.readFileSync(path.resolve(here, '../components/agent-visualizer/canvas/neural-shell-graph.css'), 'utf8')
    assert.equal(css.includes('prefers-reduced-motion'), false)
    assert.equal(css.includes('@keyframes'), false)
  })
})

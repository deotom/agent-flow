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
  buildNeuralModel,
  buildOverviewCards,
  clearNeuralSpriteCaches,
  computeVisibleLabels,
  detectSettledTransitions,
  hitNeuralNode,
  hitOverviewSession,
  layoutNeuralScene,
  neuralMotionInterval,
  paintNeuralBackdrop,
  renderNeuralFrame,
  renderOverviewFrame,
  stepNeuralSimulation,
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
    assert.equal(model.shell.verts.length, 45)
    assert.ok(model.shell.edges.length >= 45)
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
  })

  it('keeps CSS free of prefers-reduced-motion media overrides and CSS keyframe loops', () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const css = fs.readFileSync(path.resolve(here, '../components/agent-visualizer/canvas/neural-shell-graph.css'), 'utf8')
    assert.equal(css.includes('prefers-reduced-motion'), false)
    assert.equal(css.includes('@keyframes'), false)
  })
})

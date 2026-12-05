import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {it} from 'node:test'
import type { TeamSnapshot } from '../lib/team-types'
const previousCss=require.extensions['.css']
require.extensions['.css']=()=>{}
const { ORB_REPLY_MAX_AGE, collectOrbLifecycleBursts, orbAnimationDelay, resolveOrbHitTarget, stepOrbReplyFade } = require('../components/orb/orb-view') as typeof import('../components/orb/orb-view')
const { layoutOrbConstellation, orbResonance, orbSonarRings } = require('../components/orb/orb-constellation') as typeof import('../components/orb/orb-constellation')
const {
  ORB_AUDIO_BAND_COUNT,
  ORB_AUDIO_SILENCE_MS,
  createOrbAudioMeter,
  stepOrbAudioMeter,
} = require('../components/orb/orb-audio') as typeof import('../components/orb/orb-audio')
const { drawOrbPedestal, isPointInOrbPedestal, orbPedestalSparks, ORB_SPARK_COLORS } = require('../components/orb/orb-pedestal') as typeof import('../components/orb/orb-pedestal')
const { clearNeuralSpriteCaches } = require('../components/agent-visualizer/canvas/neural-shell/sprites') as typeof import('../components/agent-visualizer/canvas/neural-shell/sprites')
const { orbOverview } = require('../lib/orb-model') as typeof import('../lib/orb-model')
if(previousCss)require.extensions['.css']=previousCss
else delete require.extensions['.css']

it('steps orb reply fade to rest without a continuous idle timer', () => {
  const idle = stepOrbReplyFade(0, false, 0, false, 'ok')
  assert.deepEqual(idle, { alpha: 0, nextDelayMs: null })

  const easing = stepOrbReplyFade(0, true, 1000, false, 'ok')
  assert.ok(easing.alpha > 0 && easing.alpha < 0.42)
  assert.equal(easing.nextDelayMs, 66)

  const staleEasing = stepOrbReplyFade(0, true, 1000, false, 'stale')
  assert.equal(staleEasing.nextDelayMs, 125)

  const settled = stepOrbReplyFade(0.42, true, 1000, false, 'ok')
  assert.equal(settled.alpha, 0.42)
  assert.equal(settled.nextDelayMs, ORB_REPLY_MAX_AGE - 1000 + 50)

  const hovered = stepOrbReplyFade(0.42, true, 1000, true, 'ok')
  assert.ok(hovered.alpha > 0.42 && hovered.alpha < 0.96)
  assert.equal(hovered.nextDelayMs, 66)

  const snappedExpired = stepOrbReplyFade(0.002, true, ORB_REPLY_MAX_AGE + 100, false, 'ok')
  assert.deepEqual(snappedExpired, { alpha: 0, nextDelayMs: null })
})

it('schedules live orb animation by health, visibility, workload, standby, hover, audio, and density', () => {
  assert.equal(orbAnimationDelay('ok', false, true, false, 40), 33)
  assert.equal(orbAnimationDelay('ok', false, false, true, 40), 33)
  assert.equal(orbAnimationDelay('ok', false, true, false, 300), 45)
  assert.equal(orbAnimationDelay('ok', false, false, false, 40), 66)
  assert.equal(orbAnimationDelay('ok', false, false, false, 40, false, false, true), 45)
  assert.equal(orbAnimationDelay('ok', false, false, false, 300), 90)
  assert.equal(orbAnimationDelay('ok', false, false, false, 300, false, false, true), 45)
  assert.equal(orbAnimationDelay('ok', false, false, false, 24, true, false), 110)
  assert.equal(orbAnimationDelay('ok', false, false, false, 24, true, true), 45)
  assert.equal(orbAnimationDelay('ok', false, false, false, 24, true, false, true), 45)
  assert.equal(orbAnimationDelay('ok', false, false, true, 24, true, false), 33)
  assert.equal(orbAnimationDelay('ok', true, true, false, 40), null)
  assert.equal(orbAnimationDelay('stale', false, true, false, 40), null)
  assert.equal(orbAnimationDelay('offline', false, true, false, 40), null)
})

it('does not gate Orb motion on prefers-reduced-motion', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../components/orb/orb-view.tsx'), 'utf8')
  assert.equal(src.includes('prefers-reduced-motion'), false)
})

it('detects Lead ignite/complete/fail and sub-agent spawn/settle/fail bursts in Orb without initial-load spam', () => {
  const mkAgent = (id: string, status: TeamSnapshot['agents'][number]['status'], role: 'lead' | 'worker' = 'worker') => ({
    id,
    parentId: role === 'lead' ? null : 'lead',
    role,
    name: id,
    runtime: 'claude' as const,
    model: 'claude-sonnet',
    status,
    task: null,
    activities: [],
    requestKind: null,
    context: null,
    toolCallCount: 0,
    hasThread: true,
    startedAt: 1,
    updatedAt: 1,
    completedAt: null,
  })
  const team = (sessionId: string, agents: TeamSnapshot['agents']): TeamSnapshot => ({
    sessionId,
    title: sessionId,
    active: true,
    updatedAt: 1,
    agents,
    tasks: [],
  })

  const pos = new Map([
    ['t3:existing\0lead', { x: 10, y: -5 }],
    ['t3:new\0lead', { x: -12, y: 8 }],
    ['t3:new\0w1', { x: 75, y: 24 }],
  ])

  // Initial load produces 0 bursts
  const first = collectOrbLifecycleBursts(null, null, [team('t3:existing', [mkAgent('lead', 'running', 'lead')])], pos, false, 100)
  assert.deepEqual(first.leadBursts, [])
  assert.deepEqual(first.workerBursts, [])

  // Brand-new working Lead + brand-new working sub-agent spawn
  const spawned = collectOrbLifecycleBursts(
    first.nextLeads,
    first.nextWorkers,
    [
      team('t3:existing', [mkAgent('lead', 'running', 'lead')]),
      team('t3:new', [mkAgent('lead', 'thinking', 'lead'), mkAgent('w1', 'running', 'worker')]),
    ],
    pos,
    true,
    200,
  )
  assert.deepEqual(spawned.leadBursts.map(b => [b.leadId, b.kind]), [['t3:new\0lead', 'ignite']])
  assert.deepEqual(spawned.workerBursts.map(b => [b.workerId, b.kind, b.fromX, b.fromY]), [['t3:new\0w1', 'spawn', -12, 8]])

  // Working Lead finishes cleanly + working sub-agent settles, plus another sub-agent fails
  const withTwoWorkers = collectOrbLifecycleBursts(
    spawned.nextLeads,
    spawned.nextWorkers,
    [
      team('t3:existing', [mkAgent('lead', 'idle', 'lead')]),
      team('t3:new', [mkAgent('lead', 'running', 'lead'), mkAgent('w1', 'done', 'worker'), mkAgent('w2', 'running', 'worker')]),
    ],
    pos,
    true,
    300,
  )
  const exDone = withTwoWorkers.leadBursts.find(b => b.leadId === 't3:existing\0lead')!
  assert.equal(exDone.kind, 'complete')
  assert.equal(exDone.x, 10)
  assert.equal(exDone.y, -5)
  assert.deepEqual(withTwoWorkers.workerBursts.map(b => [b.workerId, b.kind, b.fromX, b.fromY]), [
    ['t3:new\0w1', 'settle', 75, 24],
    ['t3:new\0w2', 'spawn', -12, 8],
  ])

  const failed = collectOrbLifecycleBursts(
    withTwoWorkers.nextLeads,
    withTwoWorkers.nextWorkers,
    [team('t3:new', [mkAgent('lead', 'running', 'lead'), mkAgent('w2', 'failed', 'worker')])],
    pos,
    true,
    400,
  )
  assert.deepEqual(failed.workerBursts.map(b => [b.workerId, b.kind]), [['t3:new\0w2', 'fail']])

  // Empty-baseline hydration (0 teams -> 1st Lead) still ignites the first Lead
  const hydratedZero = collectOrbLifecycleBursts(new Map(), new Map(), [], pos, true, 500)
  assert.deepEqual(hydratedZero.leadBursts, [])
  const firstFromZero = collectOrbLifecycleBursts(
    hydratedZero.nextLeads,
    hydratedZero.nextWorkers,
    [team('t3:first', [mkAgent('lead', 'running', 'lead')])],
    pos,
    true,
    600,
  )
  assert.deepEqual(firstFromZero.leadBursts.map(b => [b.leadId, b.kind]), [['t3:first\0lead', 'ignite']])
})

it('resolves clicked orb targets with unprefixed raw agentId and sessionId', () => {
  const scene = layoutOrbConstellation(
    [
      {
        id: 't3:s1\0lead',
        parentId: null,
        role: 'lead',
        name: 'Lead',
        runtime: 'claude',
        model: null,
        status: 'thinking',
        task: null,
        activities: [],
        requestKind: null,
        context: null,
        toolCallCount: 0,
        hasThread: true,
        startedAt: 1,
        updatedAt: 1,
        completedAt: null,
        sessionId: 't3:s1',
        teamTitle: 'Team 1',
      },
      {
        id: 't3:s1\0w-sub',
        parentId: 't3:s1\0lead',
        role: 'worker',
        name: 'Worker',
        runtime: 'codex',
        model: null,
        status: 'running',
        task: null,
        activities: [],
        requestKind: null,
        context: null,
        toolCallCount: 0,
        hasThread: true,
        startedAt: 2,
        updatedAt: 2,
        completedAt: null,
        sessionId: 't3:s1',
        teamTitle: 'Team 1',
      },
    ],
    [],
  )
  const workerPt = scene.byId.get('t3:s1\0w-sub')!
  assert.deepEqual(resolveOrbHitTarget(scene, workerPt.x, workerPt.y), {
    id: 't3:s1\0w-sub',
    sessionId: 't3:s1',
    agentId: 'w-sub',
  })
  assert.equal(resolveOrbHitTarget(null, 0, 0), null)
})

it('maps FFT bins into 9 symmetric audio bands with smooth decay and 1.5s silence sleep', () => {
  const meter = createOrbAudioMeter()
  const bins = new Uint8Array(32)
  // Strong bass in bins 1..2, moderate mid in 6..10, subtle treble in 17..26
  bins[1] = 240; bins[2] = 220
  bins[3] = 160; bins[4] = 150; bins[5] = 140
  bins[6] = 110; bins[7] = 100
  bins[17] = 70; bins[18] = 60

  let frame = stepOrbAudioMeter(meter, bins, 100)
  assert.equal(frame.bands.length, ORB_AUDIO_BAND_COUNT)
  assert.equal(frame.active, true)
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.abs(frame.bands[i] - frame.bands[8 - i]) < 1e-9, `band ${i} must mirror band ${8 - i}`)
  }
  const peaked = stepOrbAudioMeter(meter, bins, 145)
  assert.ok(peaked.bands[4] > peaked.bands[0], 'center bass band should exceed treble wings')
  assert.ok(peaked.bass > 0.25)

  // Brief silence stays active for responsiveness
  const silentBins = new Uint8Array(32)
  const briefSilence = stepOrbAudioMeter(meter, silentBins, 500)
  assert.equal(briefSilence.active, true)
  assert.ok(briefSilence.bass < peaked.bass, 'bands decay cleanly when audio stops')

  // Sustained silence for >= 1500ms decays to 0 and returns to sleep
  let t = 545
  let last = briefSilence
  while (t <= 145 + ORB_AUDIO_SILENCE_MS + 1200) {
    last = stepOrbAudioMeter(meter, silentBins, t)
    t += 45
  }
  assert.equal(last.active, false)
  assert.equal(last.bass, 0)
  assert.equal(last.energy, 0)
  assert.deepEqual(last.bands, [0, 0, 0, 0, 0, 0, 0, 0, 0])
})

it('renders docked and floating Silk Glass Dock pedestals with 0 live per-frame gradients and 0 shadowBlur', () => {
  assert.equal(isPointInOrbPedestal(0, 162, true), true)
  assert.equal(isPointInOrbPedestal(106, 161, true), true)
  assert.equal(isPointInOrbPedestal(118, 161, true), false)
  assert.equal(isPointInOrbPedestal(0, 158, false), false)
  assert.equal(isPointInOrbPedestal(0, 140, false), true)

  const mkAgent = (id: string, status: TeamSnapshot['agents'][number]['status'], role: 'lead' | 'worker' = 'worker') => ({
    id, parentId: role === 'lead' ? null : 'lead', role, name: id, runtime: 'codex' as const, model: 'gpt-test',
    status, task: null, activities: [], requestKind: null, context: null, toolCallCount: 0, hasThread: true,
    startedAt: 1, updatedAt: 1, completedAt: null,
  })
  const standbyOver = orbOverview({
    't3:idle': { sessionId: 't3:idle', title: 'Idle', active: false, updatedAt: 1, agents: [mkAgent('lead', 'idle', 'lead')], tasks: [] },
  }, null)
  const liveOver = orbOverview({
    't3:live': { sessionId: 't3:live', title: 'Build Team', active: true, updatedAt: 2, agents: [mkAgent('lead', 'thinking', 'lead'), mkAgent('w1', 'running')], tasks: [] },
  }, null)
  const alertOver = orbOverview({
    't3:wait': { sessionId: 't3:wait', title: 'Ask Team', active: true, updatedAt: 3, agents: [mkAgent('lead', 'idle', 'lead'), mkAgent('w1', 'waiting_approval')], tasks: [] },
  }, null)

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
      textAlign: 'center',
      textBaseline: 'middle',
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

  const activeAudio = {
    bands: [0.22, 0.38, 0.55, 0.72, 0.90, 0.72, 0.55, 0.38, 0.22],
    bass: 0.82,
    energy: 0.56,
    active: true,
  }
  const silentAudio = {
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0],
    bass: 0,
    energy: 0,
    active: false,
  }

  const prevDoc = (globalThis as { document?: unknown }).document
  clearNeuralSpriteCaches()
  ;(globalThis as { document?: unknown }).document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => mockCtx() }),
  }
  try {
    const warmCtx = mockCtx()
    for (const audio of [silentAudio, activeAudio]) {
      for (const docked of [true, false]) {
        drawOrbPedestal(warmCtx, standbyOver, '#9cb4a8', 2, docked, audio)
        drawOrbPedestal(warmCtx, liveOver, '#3fd8e0', 2, docked, audio)
        drawOrbPedestal(warmCtx, alertOver, '#ffae42', 2, docked, audio)
      }
    }
    liveGradients = 0
    maxShadowBlur = 0
    const ctx = mockCtx()
    for (const audio of [silentAudio, activeAudio]) {
      for (const docked of [true, false]) {
        drawOrbPedestal(ctx, standbyOver, '#9cb4a8', 2, docked, audio)
        drawOrbPedestal(ctx, liveOver, '#3fd8e0', 2, docked, audio)
        drawOrbPedestal(ctx, alertOver, '#ffae42', 2, docked, audio)
      }
    }
    assert.equal(liveGradients, 0, 'drawOrbPedestal must allocate 0 live per-frame gradients once sprites are cached')
    assert.equal(maxShadowBlur, 0, 'drawOrbPedestal must never set shadowBlur')
  } finally {
    clearNeuralSpriteCaches()
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document
    else (globalThis as { document?: unknown }).document = prevDoc
  }
})

it('resonates the Orb itself with audio: latitude bands, bass sonar and rising ridge sparks, all silent without sound', () => {
  const bands = [0.9, 0.7, 0.5, 0.3, 0.2, 0.1, 0.05, 0, 0]
  assert.equal(orbResonance(-1, bands), 0, 'top of the shell follows the highest band')
  assert.equal(orbResonance(1, bands), 0.9, 'bottom of the shell follows the bass band')
  assert.equal(orbResonance(0.3, null), 0)
  assert.deepEqual(orbSonarRings(1.3, 0.03), [], 'no sonar below the bass threshold')
  const rings = orbSonarRings(1.3, 0.8)
  assert.equal(rings.length, 2)
  for (const ring of rings) { assert.ok(ring.r > 68 && ring.r < 68 * 1.4); assert.ok(ring.alpha >= 0 && ring.alpha <= 0.75) }
    assert.deepEqual(orbPedestalSparks(null, 1), [])
  assert.deepEqual(orbPedestalSparks({ bands, bass: 0, energy: 0, active: false }, 1), [], 'silence: no sparks, calm hairline only')
  const sparks = orbPedestalSparks({ bands, bass: 0.6, energy: 0.4, active: true }, 1.7)
  assert.ok(sparks.length >= 6 && sparks.length <= 18)
  for (const s of sparks) {
    assert.ok(s.y <= 124 && s.y >= -80 && Math.abs(s.x) <= 80, 'motes rise from the ridge and flow along the Orb rim')
    assert.ok(s.alpha >= 0 && s.alpha <= 1)
    assert.ok((ORB_SPARK_COLORS as readonly string[]).includes(s.color))
  }
  assert.ok(new Set(sparks.map(s => s.color)).size >= 5, 'several frequency colours at once')
  const louder = orbPedestalSparks({ bands: bands.map(b => Math.min(1, b * 1.6)), bass: 0.9, energy: 0.6, active: true }, 1.7)
  assert.deepEqual(louder.map(s => [s.x, s.y]), sparks.map(s => [s.x, s.y]), 'loudness changes brightness only, never position (no jumping)')
  const later = orbPedestalSparks({ bands, bass: 0.6, energy: 0.4, active: true }, 1.9)
  assert.notDeepEqual(later.map(s => s.y), sparks.map(s => s.y), 'sparks move over time')
})

it('stamps the keyline halo one device pixel around the Orb at every DPR', () => {
  const { orbKeylineOffsets } = require('../components/orb/orb-keyline') as typeof import('../components/orb/orb-keyline')
  assert.deepEqual(orbKeylineOffsets(1), [[1, 0], [-1, 0], [0, 1], [0, -1]])
  assert.deepEqual(orbKeylineOffsets(2), [[2, 0], [-2, 0], [0, 2], [0, -2]])
})

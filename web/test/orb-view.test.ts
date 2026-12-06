import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {it} from 'node:test'
import type { TeamSnapshot } from '../lib/team-types'
const previousCss=require.extensions['.css']
require.extensions['.css']=()=>{}
const { ORB_REPLY_MAX_AGE, collectOrbLifecycleBursts, isOrbReplyInteractive, orbAnimationDelay, resolveOrbHitTarget, stepOrbReplyFade } = require('../components/orb/orb-view') as typeof import('../components/orb/orb-view')
const { layoutOrbConstellation, orbResonance, orbSonarRings } = require('../components/orb/orb-constellation') as typeof import('../components/orb/orb-constellation')
const {
  ORB_AUDIO_BAND_COUNT,
  ORB_AUDIO_SILENCE_MS,
  createOrbAudioMeter,
  orbAudioBandRanges,
  startOrbAudioCapture,
  stepOrbAudioMeter,
} = require('../components/orb/orb-audio') as typeof import('../components/orb/orb-audio')
const { drawOrbPedestal, drawOrbPedestalSparks, isPointInOrbPedestal, orbPedestalSparks, ORB_SPARK_COLORS } = require('../components/orb/orb-pedestal') as typeof import('../components/orb/orb-pedestal')
const { clearOrbKeylineCache, drawWithOrbKeyline, orbKeylineOffsets } = require('../components/orb/orb-keyline') as typeof import('../components/orb/orb-keyline')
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

it('maps FFT bins into 9 monotonic low-to-high audio bands with sample-rate awareness, smooth decay, and 1.5s silence sleep', () => {
  const meter = createOrbAudioMeter()
  const bins = new Uint8Array(32)
  // Strong bass in bin 1, moderate mid in 7..9, subtle treble in 22..26
  bins[1] = 240
  bins[2] = 200
  bins[7] = 150; bins[8] = 140; bins[9] = 120
  bins[22] = 70; bins[23] = 60

  const frame = stepOrbAudioMeter(meter, bins, 100)
  assert.equal(frame.bands.length, ORB_AUDIO_BAND_COUNT)
  assert.equal(frame.active, true)
  const peaked = stepOrbAudioMeter(meter, bins, 145)
  assert.ok(peaked.bands[0] > peaked.bands[4], 'bass band[0] should exceed mid band[4]')
  assert.ok(peaked.bands[4] > peaked.bands[8], 'mid band[4] should exceed treble band[8]')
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

  // Sample-rate-aware bin ranges at 44.1kHz, 48kHz, and 96kHz (512 bins from fftSize=1024)
  for (const rate of [44100, 48000, 96000]) {
    const ranges = orbAudioBandRanges(512, rate)
    assert.equal(ranges.length, ORB_AUDIO_BAND_COUNT)
    assert.equal(ranges[0][0], 1, `sub-bass bin 1 must be included at ${rate}Hz`)
    for (let i = 0; i < ranges.length; i++) {
      const [lo, hi] = ranges[i]
      assert.ok(lo >= 1 && hi >= lo && hi < 512, `band ${i} range [${lo},${hi}] must be valid at ${rate}Hz`)
      if (i > 0) assert.ok(lo >= ranges[i - 1][0], `band ${i} must stay monotonic at ${rate}Hz`)
    }
  }

  // Bass-only signal at 48kHz wakes active even when upper bands are silent
  const bassOnlyMeter = createOrbAudioMeter()
  const bassOnlyBins = new Uint8Array(512)
  bassOnlyBins[1] = 220
  bassOnlyBins[2] = 200
  const bassFrame = stepOrbAudioMeter(bassOnlyMeter, bassOnlyBins, 100, 48000)
  assert.equal(bassFrame.active, true)
  assert.ok(bassFrame.bands[0] > 0.2 && bassFrame.bands[8] === 0)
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
        drawOrbPedestal(warmCtx, standbyOver, '#9cb4a8', 2, docked, audio, 1.7, true)
        drawOrbPedestal(warmCtx, liveOver, '#3fd8e0', 2, docked, audio, 1.7, false)
        drawOrbPedestal(warmCtx, alertOver, '#ffae42', 2, docked, audio, 1.7, true)
      }
    }
    drawOrbPedestalSparks(warmCtx, liveOver, activeAudio, 1.7, 2, 'crisp')
    drawOrbPedestalSparks(warmCtx, liveOver, activeAudio, 1.7, 2, 'bloom')
    liveGradients = 0
    maxShadowBlur = 0
    const ctx = mockCtx()
    for (const audio of [silentAudio, activeAudio]) {
      for (const docked of [true, false]) {
        drawOrbPedestal(ctx, standbyOver, '#9cb4a8', 2, docked, audio, 1.9, true)
        drawOrbPedestal(ctx, liveOver, '#3fd8e0', 2, docked, audio, 1.9, false)
        drawOrbPedestal(ctx, alertOver, '#ffae42', 2, docked, audio, 1.9, true)
      }
    }
    drawOrbPedestalSparks(ctx, liveOver, activeAudio, 1.9, 2, 'crisp')
    drawOrbPedestalSparks(ctx, liveOver, activeAudio, 1.9, 2, 'bloom')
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
  assert.equal(orbResonance(0, bands), 0.2, 'equator follows the middle band')
  assert.ok(Math.abs(orbResonance(0.875, bands) - 0.8) < 1e-9, 'orbResonance interpolates smoothly between adjacent bands')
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

  // Side consistency: sparks entering from the left or right dock lane sweep up their own side without crossing x = 0.
  const leftOnly = [0, 0, 0, 0, 0, 0, 0, 0, 0.9]
  const rightOnly = [0, 0, 0, 0, 0, 0, 0, 0.9, 0]
  for (const t of [1.0, 1.4, 1.8, 2.2, 2.6, 3.0]) {
    const ls = orbPedestalSparks({ bands: leftOnly, bass: 0, energy: 0.1, active: true }, t)
    const rs = orbPedestalSparks({ bands: rightOnly, bass: 0, energy: 0.1, active: true }, t)
    assert.ok(ls.length > 0 && ls.every(s => s.x < 0), `left-lane sparks must stay on the left rim at t=${t}`)
    assert.ok(rs.length > 0 && rs.every(s => s.x > 0), `right-lane sparks must stay on the right rim at t=${t}`)
  }
})

it('stamps the keyline halo one device pixel around the Orb at every DPR and isolates offscreen state', () => {
  assert.deepEqual(orbKeylineOffsets(1), [[1, 0], [-1, 0], [0, 1], [0, -1]])
  assert.deepEqual(orbKeylineOffsets(2), [[2, 0], [-2, 0], [0, 2], [0, -2]])

  const created: Array<{ width: number; height: number; ops: Array<unknown[]> }> = []
  const makeMockCtx = (ops: Array<unknown[]>) => {
    const target: Record<string, unknown> = {
      fillStyle: '#000',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      save() { ops.push(['save']) },
      restore() { ops.push(['restore']) },
      setTransform(...args: number[]) { ops.push(['setTransform', ...args]) },
      translate(x: number, y: number) { ops.push(['translate', x, y]) },
      clearRect(x: number, y: number, w: number, h: number) { ops.push(['clearRect', x, y, w, h]) },
      fillRect(x: number, y: number, w: number, h: number) {
        ops.push(['fillRect', target.globalCompositeOperation, target.fillStyle, x, y, w, h])
      },
      drawImage(img: unknown, dx: number, dy: number) {
        ops.push(['drawImage', img, dx, dy, target.globalAlpha, target.globalCompositeOperation])
      },
    }
    return target as unknown as CanvasRenderingContext2D
  }

  const prevDoc = (globalThis as { document?: unknown }).document
  clearOrbKeylineCache()
  ;(globalThis as { document?: unknown }).document = {
    createElement: () => {
      const ops: Array<unknown[]> = []
      const ctx = makeMockCtx(ops)
      const canvas = { width: 0, height: 0, getContext: () => ctx, ops }
      created.push(canvas)
      return canvas
    },
  }
  try {
    const mainOps: Array<unknown[]> = []
    const mainCtx = makeMockCtx(mainOps)
    let paintedCalls = 0
    drawWithOrbKeyline(mainCtx, { width: 260, height: 330 }, 2, { x: 130, y: 168 }, g => {
      paintedCalls++
      g.fillRect(-10, -10, 20, 20)
    }, 0.5)
    assert.equal(paintedCalls, 1)
    assert.equal(created.length, 2, 'allocates exactly two reusable offscreen canvases (layer + silhouette)')
    assert.deepEqual([created[0].width, created[0].height], [520, 660])
    assert.deepEqual([created[1].width, created[1].height], [520, 660])
    assert.ok(created[0].ops.some(op => op[0] === 'save') && created[0].ops.some(op => op[0] === 'restore'))
    assert.ok(created[1].ops.some(op => op[0] === 'fillRect' && op[1] === 'source-in' && op[2] === 'rgb(6,10,18)'))
    const stamps = mainOps.filter(op => op[0] === 'drawImage')
    assert.deepEqual(
      stamps.slice(0, 4).map(op => [op[1], op[2], op[3], op[4]]),
      [
        [created[1], 2, 0, 0.5],
        [created[1], -2, 0, 0.5],
        [created[1], 0, 2, 0.5],
        [created[1], 0, -2, 0.5],
      ],
    )
    assert.deepEqual([stamps[4][1], stamps[4][2], stamps[4][3], stamps[4][4]], [created[0], 0, 0, 1])

    // Second call reuses the exact same offscreen buffers
    drawWithOrbKeyline(mainCtx, { width: 260, height: 330 }, 2, { x: 130, y: 168 }, () => {})
    assert.equal(created.length, 2)

    // Null-context fallback paints directly onto main ctx
    clearOrbKeylineCache()
    ;(globalThis as { document?: unknown }).document = {
      createElement: () => ({ width: 0, height: 0, getContext: () => null }),
    }
    let fallbackTarget: unknown = null
    drawWithOrbKeyline(mainCtx, { width: 260, height: 330 }, 1, { x: 130, y: 168 }, g => { fallbackTarget = g })
    assert.equal(fallbackTarget, mainCtx)
  } finally {
    clearOrbKeylineCache()
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document
    else (globalThis as { document?: unknown }).document = prevDoc
  }
})

it('manages audio capture lifecycle, stops dummy video tracks, cleans up on error, and recovers from track end', async () => {
  const prevNav = (globalThis as { navigator?: unknown }).navigator
  const prevAudioCtx = (globalThis as { AudioContext?: unknown }).AudioContext

  try {
    // 1. Unavailable API
    delete (globalThis as { navigator?: unknown }).navigator
    const statusesUnavailable: string[] = []
    const unavail = startOrbAudioCapture(s => statusesUnavailable.push(s))
    assert.equal(unavail.status(), 'unavailable')
    assert.deepEqual(statusesUnavailable, ['unavailable'])
    unavail.stop()

    // Helper mocks for mediaDevices + AudioContext
    const listeners = new Map<string, Set<() => void>>()
    const mkTrack = (kind: string) => {
      const trackListeners = new Map<string, Set<() => void>>()
      return {
        kind,
        stopped: false,
        stop() { this.stopped = true },
        addEventListener(ev: string, fn: () => void) {
          if (!trackListeners.has(ev)) trackListeners.set(ev, new Set())
          trackListeners.get(ev)!.add(fn)
        },
        emit(ev: string) { for (const fn of trackListeners.get(ev) ?? []) fn() },
      }
    }

    let createdContexts: Array<{ closed: boolean; suspended: boolean; resumed: boolean; analyserFft: number }> = []
    let throwOnConnectSource = false
    class MockAudioContext {
      state = 'running'
      sampleRate = 48000
      closed = false
      suspended = false
      resumed = false
      analyserFft = 0
      constructor() { createdContexts.push(this) }
      createMediaStreamSource() {
        if (throwOnConnectSource) throw new Error('source failed')
        return { connect() {}, disconnect() {} }
      }
      createAnalyser() {
        const self = this
        return {
          set fftSize(v: number) { self.analyserFft = v },
          get fftSize() { return self.analyserFft },
          frequencyBinCount: 512,
          smoothingTimeConstant: 0,
          minDecibels: -100,
          maxDecibels: -30,
          getByteFrequencyData() {},
        }
      }
      async suspend() { this.state = 'suspended'; this.suspended = true }
      async resume() { this.state = 'running'; this.resumed = true }
      async close() { this.closed = true }
    }
    ;(globalThis as { AudioContext?: unknown }).AudioContext = MockAudioContext

    // 2. Ready -> dummy video stopped -> pause/resume -> ended triggers bounded retry -> ready again
    let captureCount = 0
    let firstAudioTrack: ReturnType<typeof mkTrack> | null = null
    let firstVideoTrack: ReturnType<typeof mkTrack> | null = null
    ;(globalThis as { navigator?: unknown }).navigator = {
      mediaDevices: {
        addEventListener(ev: string, fn: () => void) {
          if (!listeners.has(ev)) listeners.set(ev, new Set())
          listeners.get(ev)!.add(fn)
        },
        removeEventListener(ev: string, fn: () => void) { listeners.get(ev)?.delete(fn) },
        async getDisplayMedia() {
          captureCount++
          const v = mkTrack('video')
          const a = mkTrack('audio')
          if (captureCount === 1) { firstVideoTrack = v; firstAudioTrack = a }
          return {
            getTracks: () => [v, a],
            getVideoTracks: () => [v],
            getAudioTracks: () => [a],
          }
        },
      },
    }

    const statuses: string[] = []
    const ctrl = startOrbAudioCapture(s => statuses.push(s), { retryDelaysMs: [15] })
    await new Promise(r => setTimeout(r, 10))
    assert.equal(ctrl.status(), 'ready')
    assert.equal(firstVideoTrack!.stopped, true, 'dummy video track must be stopped immediately')
    assert.equal(createdContexts[0].analyserFft, 1024)
    ctrl.setPaused(true)
    assert.equal(createdContexts[0].suspended, true)
    ctrl.setPaused(false)
    assert.equal(createdContexts[0].resumed, true)

    // Track ends -> cleans up -> unavailable -> auto-recovers after retry delay
    firstAudioTrack!.emit('ended')
    assert.equal(ctrl.status(), 'unavailable')
    assert.equal(createdContexts[0].closed, true)
    await new Promise(r => setTimeout(r, 40))
    assert.equal(captureCount, 2)
    assert.equal(ctrl.status(), 'ready')
    ctrl.stop()
    assert.equal(ctrl.status(), 'off')
    assert.equal(listeners.get('devicechange')?.size ?? 0, 0, 'devicechange listener must be removed on stop')

    // 3. createMediaStreamSource throws -> AudioContext still gets closed
    createdContexts = []
    throwOnConnectSource = true
    ;(globalThis as { navigator?: unknown }).navigator = {
      mediaDevices: {
        addEventListener() {},
        removeEventListener() {},
        async getDisplayMedia() {
          const a = mkTrack('audio')
          return { getTracks: () => [a], getVideoTracks: () => [], getAudioTracks: () => [a] }
        },
      },
    }
    const errCtrl = startOrbAudioCapture(undefined, { retryDelaysMs: [15] })
    await new Promise(r => setTimeout(r, 10))
    assert.equal(errCtrl.status(), 'unavailable')
    assert.equal(createdContexts[0].closed, true, 'AudioContext must close if createMediaStreamSource throws')
    errCtrl.stop()
    throwOnConnectSource = false

    // 4. NotAllowedError does not retry
    let deniedCalls = 0
    ;(globalThis as { navigator?: unknown }).navigator = {
      mediaDevices: {
        addEventListener() {},
        removeEventListener() {},
        async getDisplayMedia() {
          deniedCalls++
          const e = new Error('Permission denied')
          e.name = 'NotAllowedError'
          throw e
        },
      },
    }
    const deniedCtrl = startOrbAudioCapture(undefined, { retryDelaysMs: [10] })
    await new Promise(r => setTimeout(r, 35))
    assert.equal(deniedCtrl.status(), 'unavailable')
    assert.equal(deniedCalls, 1, 'non-recoverable permission denial must not retry')
    deniedCtrl.stop()
  } finally {
    if (prevNav === undefined) delete (globalThis as { navigator?: unknown }).navigator
    else (globalThis as { navigator?: unknown }).navigator = prevNav
    if (prevAudioCtx === undefined) delete (globalThis as { AudioContext?: unknown }).AudioContext
    else (globalThis as { AudioContext?: unknown }).AudioContext = prevAudioCtx
  }
})

it('treats expired replies as click-through while keeping fresh replies interactive', () => {
  const now = 1_000_000
  assert.equal(isOrbReplyInteractive(null, now), false)
  assert.equal(isOrbReplyInteractive({ at: now - 1000 }, now), true)
  assert.equal(isOrbReplyInteractive({ at: undefined }, now), true)
  assert.equal(isOrbReplyInteractive({ at: now - ORB_REPLY_MAX_AGE - 1 }, now), false)
})

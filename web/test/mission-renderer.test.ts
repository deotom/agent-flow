import { it } from 'node:test'
import assert from 'node:assert/strict'
import { drawMissionDynamic, drawMissionStatic, expandedPlate, missionRemaining, prepareMissionScene, setFocus, setLeaving, tagShown, type MissionMotion } from '../components/agent-visualizer/canvas/draw-mission'
import { TONE_COLORS } from '../lib/constellation-model'
import { cometPlan, cometProgress } from '../components/agent-visualizer/canvas/mission-signals'
import { layoutConstellation, overlapArea, type Viewport } from '../lib/constellation-layout'
import type { MissionLink, MissionNode, MissionStage, MissionView } from '../lib/mission-model'

type RecordEntry = { kind: string; args: unknown[]; color: unknown; alpha: unknown; width: unknown; dash: unknown; offset: unknown }
let gradients = 0
let offscreenText: string[] = []
function recorder(offscreen = false) {
  const records: RecordEntry[] = []
  const props: Record<string, unknown> = { globalAlpha: 1, lineWidth: 1, lineDashOffset: 0, dash: [], font: '', shadowBlur: 0 }
  const stack: Record<string, unknown>[] = []
  const ctx = new Proxy(props, {
    get(target, key: string) {
      if (key in target) return target[key]
      if (key === 'save') return () => stack.push({ ...props })
      if (key === 'restore') return () => Object.assign(props, stack.pop())
      if (key === 'setLineDash') return (dash: number[]) => { props.dash = dash }
      if (key === 'measureText') return (text: string) => ({ width: Array.from(text).length * 6 })
      if (key === 'createRadialGradient' || key === 'createLinearGradient' || key === 'createConicGradient') return () => {
        assert.ok(offscreen, 'gradient allocated on live rendering context')
        gradients++
        return { addColorStop() {} }
      }
      return (...args: unknown[]) => {
        if (offscreen && key === 'fillText') offscreenText.push(String(args[0]))
        records.push({ kind: key, args: key === 'drawImage' ? args.slice(1) : args,
          color: key === 'fillText' || key === 'fill' ? props.fillStyle : props.strokeStyle,
          alpha: props.globalAlpha, width: props.lineWidth, dash: props.dash, offset: props.lineDashOffset })
      }
    },
    set(target, key: string, value) {
      if (key === 'shadowBlur') assert.equal(value, 0)
      target[key] = value
      return true
    },
  }) as unknown as CanvasRenderingContext2D
  return { ctx, records }
}
Object.defineProperty(globalThis, 'document', { configurable: true, value: {
  createElement: () => ({ width: 0, height: 0, getContext: () => recorder(true).ctx }),
} })

function node(id: string, overrides: Partial<MissionNode> = {}): MissionNode {
  return { id, activity: null, name: id, parentId: id === 'lead' ? null : 'lead', runtime: 'codex', model: 'gpt-6.1-sol', status: 'thinking',
    context: id === 'lead' ? { used: 30, max: 100 } : null, role: id === 'lead' ? 'lead' : 'worker', depth: id === 'lead' ? 0 : 1, x: 0, y: 0,
    plate: 'compact', glyph: '>_', attention: null, collapsed: false, hiddenChildren: 0, summary: { children: 0, working: 0, waiting: 0, failed: 0 },
    tools: 3, requestKind: null, modelLine: 'codex::gpt-6.1-sol', statusLine: '› thinking', ...overrides }
}
function mission(links: MissionLink[], nodes: MissionNode[] = [node('lead'), ...links.map(link => node(link.to, { parentId: link.from, status: 'done' }))]): MissionView {
  return { nodes: new Map(nodes.map(item => [item.id, item])), links, dataRing: 'agents:2 · tools:3 · depth:1 · ', title: 'Team', counts: {} }
}
const one = (stage: MissionStage, alert: MissionLink['alert'] = stage === 'waiting' ? 'waiting' : null) => mission([{ from: 'lead', to: 'worker', stage, alert }])
const WIDE: Viewport = { width: 1000, height: 700 }

function scene(view: MissionView, selected: string | null = null, viewport = WIDE) {
  return prepareMissionScene(view, layoutConstellation(view, viewport)!, selected)
}
function frame(view: MissionView, time: number, motion: MissionMotion, hovered: string | null = null) {
  const prepared = scene(view), r = recorder()
  drawMissionDynamic(r.ctx, prepared, time, motion, 1, 1, hovered)
  return { prepared, records: r.records }
}
const HEAD = 2.5
/** Centres of the comet heads on screen: a white dot of the head's radius. */
function heads(view: MissionView, time: number, motion: MissionMotion = 'full') {
  const records = frame(view, time, motion).records
  const found: [number, number][] = []
  records.forEach((r, i) => {
    if (r.kind === 'arc' && Number(r.args[2]) === HEAD && records[i + 1]?.color === '#ffffff') found.push([Number(r.args[0]), Number(r.args[1])])
  })
  return found
}
const rails = (view: MissionView, selected: string | null = null, zoom = 1) => {
  const prepared = scene(view, selected), r = recorder()
  drawMissionStatic(r.ctx, prepared, zoom, zoom)
  return { prepared, records: r.records }
}
/** Filled ribbons in one colour, with their width at the parent and child ends and their opacity. */
function ribbons(records: RecordEntry[], color: string) {
  const found: { from: number; to: number; alpha: number }[] = []
  records.forEach((r, i) => {
    if (r.kind !== 'fill' || r.color !== color || records[i - 1]?.kind !== 'closePath') return
    let start = i - 2
    while (records[start].kind !== 'moveTo') start--
    // One side out from the parent, then the other side back to it.
    const outline = records.slice(start, i - 1).map(point => [Number(point.args[0]), Number(point.args[1])])
    const half = outline.length / 2
    const across = (a: number, b: number) => Math.hypot(outline[a][0] - outline[b][0], outline[a][1] - outline[b][1])
    found.push({ from: across(0, outline.length - 1), to: across(half - 1, half), alpha: Number(r.alpha) })
  })
  return found
}
const near = (actual: number, expected: number, what: string) => assert.ok(Math.abs(actual - expected) < 0.02, `${what}: ${actual} != ${expected}`)

it('draws one fixed pose with motion still, for every delivery stage', () => {
  for (const stage of Object.keys(TONE_COLORS).filter(tone => tone !== 'idle') as MissionStage[]) {
    assert.deepEqual(frame(one(stage), 0, 'still').records, frame(one(stage), 13.4, 'still').records, stage)
  }
})

it('draws each link as a thin beam tapering from the parent to the child, in its stage colour', () => {
  for (const stage of ['working', 'sent', 'received', 'failed', 'queued'] as const) {
    const [beam, ...extra] = ribbons(rails(one(stage)).records, TONE_COLORS[stage])
    assert.equal(extra.length, 0, `${stage}: one ribbon and no glow`)
    near(beam.from, 2.5, stage)
    near(beam.to, 1, stage)
    near(beam.alpha, stage === 'received' ? 0.38 : 0.75, stage)
  }
  const [zoomed] = ribbons(rails(one('working'), null, 2).records, TONE_COLORS.working)
  near(zoomed.from, 1.25, 'constant on screen')
})

it('lays a soft glow under every hop that leads to somebody waiting', () => {
  const view = mission([{ from: 'lead', to: 'sub', stage: 'working', alert: 'waiting' }, { from: 'sub', to: 'ask', stage: 'waiting', alert: 'waiting' }, { from: 'lead', to: 'b', stage: 'working', alert: null }])
  const amber = ribbons(rails(view).records, TONE_COLORS.waiting)
  assert.equal(amber.length, 4, 'a glow and a beam per needs-you hop')
  assert.equal(amber.filter(ribbon => ribbon.alpha === 0.18 && ribbon.from > 9).length, 2)
  assert.equal(ribbons(rails(view).records, TONE_COLORS.working).length, 1)
})

it('moves a comet evenly along its hop, each link a step apart', () => {
  assert.equal(cometProgress(0, 0, 0.42), 0)
  near(cometProgress(1, 0, 0.42), 0.42, 'one second')
  near(cometProgress(1 / 0.42 + 1, 0, 0.42), 0.42, 'it repeats')
  near(cometProgress(0, 2, 0.42), 0.54, 'phase offset')
  const link = { tone: 'working' as MissionStage, length: 150, focus: 'none' as const, presence: 1 }
  assert.deepEqual(cometPlan(link, 'full'), { speed: 0.42, returning: false, tail: 6, glow: true })
  assert.deepEqual(cometPlan(link, 'low'), { speed: 0.42, returning: false, tail: 2, glow: false })
  assert.equal(cometPlan({ ...link, tone: 'sent' }, 'full')!.returning, true)
  assert.equal(cometPlan({ ...link, tone: 'waiting' }, 'full')!.speed, 0.3, 'a slow comet climbs to the question')
  assert.equal(cometPlan({ ...link, tone: 'waiting' }, 'low'), null)
  for (const tone of ['queued', 'received', 'failed', 'discarded', 'cancelled', 'unknown'] as const) assert.equal(cometPlan({ ...link, tone }, 'full'), null, tone)
  assert.equal(cometPlan({ ...link, length: 30 }, 'full'), null)
  assert.equal(cometPlan({ ...link, focus: 'other' }, 'full'), null)
  assert.equal(cometPlan({ ...link, presence: 0.5 }, 'full'), null)
})

it('carries work away from the lead and a sent result back to it, and draws no comet when still', () => {
  const travel = (stage: MissionStage) => {
    const view = one(stage)
    const lead = scene(view).layout.nodes.get('lead')!
    const distance = (time: number) => { const [[x, y]] = heads(view, time); return Math.hypot(x - lead.x, y - lead.y) }
    return distance(0.9) - distance(0.5)
  }
  assert.ok(travel('working') > 0)
  assert.ok(travel('sent') < 0)
  assert.equal(heads(one('working'), 0.5, 'still').length, 0)
  assert.equal(heads(one('received'), 0.5).length, 0)
  assert.equal(heads(one('waiting'), 0.5, 'low').length, 0)
  const dots = (motion: MissionMotion) => frame(one('working'), 1.2, motion).records.filter(r => r.kind === 'arc' && Number(r.args[2]) <= 3).length
  assert.ok(dots('full') > dots('low') && dots('low') > dots('still'))
})

it('picks the whole chain of the hovered or selected agent: up to the lead and down through its reports', () => {
  const view = mission([{ from: 'lead', to: 'sub', stage: 'working', alert: 'waiting' }, { from: 'sub', to: 'ask', stage: 'waiting', alert: 'waiting' },
    { from: 'sub', to: 'c', stage: 'working', alert: null }, { from: 'lead', to: 'b', stage: 'working', alert: null }])
  const prepared = scene(view)
  const chain = (hovered: string | null) => { setFocus(prepared, hovered); return prepared.beams.filter(link => link.focus === 'chain').map(link => link.beam.to).sort() }
  assert.deepEqual(chain('sub'), ['ask', 'c', 'sub'])
  assert.deepEqual(chain('ask'), ['ask', 'sub'])
  assert.deepEqual(chain('lead'), ['ask', 'b', 'c', 'sub'])
  assert.deepEqual(chain(null), [])
  assert.ok(prepared.beams.every(link => link.focus === 'none'), 'clearing the hover restores every link')
})

it('keeps the focused chain bright and hushes the other beams', () => {
  const view = mission([{ from: 'lead', to: 'a', stage: 'working', alert: null }, { from: 'lead', to: 'b', stage: 'working', alert: null }])
  assert.deepEqual(ribbons(rails(view, 'a').records, TONE_COLORS.working).map(ribbon => Number(ribbon.alpha.toFixed(2))).sort(), [0.12, 1])
})

it('tags the hop into a waiting agent, and otherwise only the chain being looked at', () => {
  const view = mission([{ from: 'lead', to: 'sub', stage: 'working', alert: 'waiting' }, { from: 'sub', to: 'ask', stage: 'waiting', alert: 'waiting' }, { from: 'lead', to: 'b', stage: 'working', alert: null }],
    [node('lead'), node('sub', { status: 'thinking', role: 'sublead' }), node('ask', { status: 'waiting_approval', parentId: 'sub' }), node('b')])
  const shown = (selected: string | null, hovered: string | null) => {
    const prepared = scene(view, selected)
    return prepared.tags.filter((_, i) => tagShown(prepared, i, hovered)).map(tag => tag.to).sort()
  }
  assert.deepEqual(shown(null, null), ['ask'])
  assert.deepEqual(shown(null, 'b'), ['ask', 'b'])
  assert.deepEqual(shown('ask', null), ['ask', 'sub'])
})

it('draws satellites faint when finished, never moving, and names one only when pointed at', () => {
  const view: MissionView = { ...mission([]), moons: [
    { id: 'm1', parentId: 'lead', name: 'Old review', runtime: 'claude', stage: 'received', kind: 'settled' },
    { id: 'm2', parentId: 'lead', name: 'Unread result', runtime: 'codex', stage: 'sent', kind: 'quiet' }] }
  const { prepared, records } = rails(view)
  assert.deepEqual(prepared.moons.map(moon => moon.id), ['m2', 'm1'], 'unread results ride the inner ring')
  const rim = (color: string) => records.find(r => r.kind === 'stroke' && r.color === color && r.width === 1.4)!
  assert.equal(rim(TONE_COLORS.received).alpha, 0.4)
  assert.equal(rim(TONE_COLORS.sent).alpha, 0.88)
  offscreenText = []
  frame(view, 1, 'full')
  assert.ok(!offscreenText.some(text => text.startsWith('Old review')))
  frame(view, 1, 'still', 'm1')
  assert.ok(offscreenText.includes('Old review · done // acked'))
})

it('dims everything outside the selected chain', () => {
  const view = mission([{ from: 'lead', to: 'a', stage: 'working', alert: null }, { from: 'a', to: 'deep', stage: 'working', alert: null }, { from: 'lead', to: 'b', stage: 'working', alert: null }])
  const { prepared } = rails(view, 'a')
  assert.deepEqual(prepared.nodes.filter(entry => entry.dim).map(entry => entry.box.id), ['b'])
  assert.deepEqual(prepared.beams.filter(link => link.focus === 'other').map(link => link.beam.to), ['b'])
})

it('shows white remaining context on the lead, amber while compacting, and nothing for unreported capacity', () => {
  assert.equal(missionRemaining({ context: { used: 30, max: 100 } }), 0.7)
  assert.equal(missionRemaining({ context: { used: 200, max: 100 } }), 0)
  assert.equal(missionRemaining({ context: null }), null)
  const gauge = (lead: MissionNode) => {
    const view = mission([], [lead])
    return frame(view, 1, 'still').records.filter(r => r.kind === 'stroke' && r.width === 4.5)
  }
  assert.ok(gauge(node('lead')).some(r => r.color === '#eaf6ff'))
  assert.ok(gauge(node('lead', { activity: 'compacting' })).some(r => r.color === '#ffb627'))
  assert.equal(gauge(node('lead', { context: null })).length, 0)
})

it('rasterises plates, tags and gradients once and then only copies them', () => {
  const prepared = scene(one('waiting'))
  const draw = (time: number) => {
    const r = recorder()
    drawMissionStatic(r.ctx, prepared, 1, 1)
    drawMissionDynamic(r.ctx, prepared, time, 'full', 1, 1)
    return r.records
  }
  draw(1)
  const before = gradients
  offscreenText = []
  const second = draw(2)
  assert.equal(gradients, before)
  assert.deepEqual(offscreenText, [], 'no text is rasterised again')
  assert.ok(second.some(r => r.kind === 'drawImage'))
  assert.ok(!second.some(r => r.kind === 'fillText' && r.args[0] === 'await you()'), 'tag words come from the cached sprite')
})

it('shows a folded sub-team as a count that never moves', () => {
  const view = mission([], [node('lead', { collapsed: true, hiddenChildren: 4, status: 'done' })])
  assert.deepEqual(frame(view, 0, 'still').records, frame(view, 8, 'still').records)
  assert.ok(frame(view, 0, 'full').records.some(r => r.kind === 'fillText' && r.args[0] === '+4'))
})

it('opens a compact plate away from its core', () => {
  const view = mission([{ from: 'lead', to: 'a', stage: 'working', alert: null }, { from: 'lead', to: 'b', stage: 'sent', alert: null }])
  const prepared = scene(view, null, { width: 380, height: 600 })
  assert.ok(prepared.layout.compact)
  for (const entry of prepared.nodes) {
    const open = expandedPlate(entry.box)
    const core = { x: entry.box.x - entry.box.r, y: entry.box.y - entry.box.r, w: entry.box.r * 2, h: entry.box.r * 2 }
    assert.ok(open.h > entry.box.plate.h && open.w >= entry.box.plate.w)
    assert.equal(overlapArea(open, core), 0, `${entry.box.id} ${entry.box.side}`)
  }
})

it('draws finished work dimmed and still, until the selection chain includes it', () => {
  const view = mission([{ from: 'lead', to: 'old', stage: 'received', alert: null }, { from: 'lead', to: 'fresh', stage: 'sent', alert: null }])
  const entry = (selected: string | null, id: string) => scene(view, selected).nodes.find(item => item.box.id === id)!
  assert.equal(entry(null, 'old').opacity, 0.35)
  assert.equal(entry(null, 'fresh').opacity, 1)
  assert.equal(entry(null, 'lead').opacity, 1)
  assert.equal(entry('old', 'old').opacity, 1)
  const alone = mission([{ from: 'lead', to: 'old', stage: 'received', alert: null }])
  for (const time of [0.2, 0.5, 1.4]) assert.equal(heads(alone, time).length, 0, 'nothing travels to settled work')
})

it('fades an agent and its link together while it leaves, with no comet', () => {
  const prepared = scene(one('sent'))
  const alpha = () => {
    const r = recorder()
    drawMissionStatic(r.ctx, prepared, 1, 1)
    return ribbons(r.records, TONE_COLORS.sent)[0].alpha
  }
  assert.equal(alpha(), 0.75)
  setLeaving(prepared, { ids: new Set(['worker']), alpha: 0.5 })
  assert.equal(alpha(), 0.375)
  const r = recorder()
  drawMissionDynamic(r.ctx, prepared, 0.5, 'full', 1, 1)
  assert.ok(!r.records.some(record => record.kind === 'arc' && record.args[2] === HEAD), 'no comet toward a leaver')
  setLeaving(prepared, null)
  assert.equal(alpha(), 0.75)
})

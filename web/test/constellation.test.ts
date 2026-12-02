import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildGraphView, buildMissionView, type MissionView } from '../lib/mission-model'
import { deliveryTrack, departedAgents, linkTag, missionHud, motionInterval, plateMeta, plateStatus, spotlightSet } from '../lib/constellation-model'
import { MIN_LEAD_PIXELS, constellationFit, hitConstellation, layoutConstellation, overlapArea, placeLabel, revealCamera, type ConstellationLayout, type Rect, type Viewport } from '../lib/constellation-layout'
import { createDemandLoop } from '../lib/frame-loop'
import type { TeamAgentRow, TeamSnapshot, TeamTaskRow } from '../lib/team-types'

const agent = (id: string, fields: Partial<TeamAgentRow> = {}): TeamAgentRow => ({
  id, parentId: 'lead', role: 'worker', name: id, runtime: 'claude', model: 'claude-sonnet-5-5', status: 'running', task: null, activities: [],
  requestKind: null, context: null, toolCallCount: 4, hasThread: true, startedAt: 1, updatedAt: 1, completedAt: null, ...fields,
})
const task = (childId: string, fields: Partial<TeamTaskRow> = {}): TeamTaskRow => ({
  id: `t-${childId}`, childId, parentId: 'lead', name: childId, model: null, task: null, result: null, status: 'working', delivery: 'none',
  startedAt: 1, completedAt: 2, updatedAt: 2, ...fields,
})
const activity = (type: string) => [{ id: '1', type, toolName: null, title: null, startedAt: null }]
const lead = agent('lead', { parentId: null, role: 'lead', status: 'running', activities: activity('delegate'), context: { used: 48, max: 100 } })
const team: TeamSnapshot = { sessionId: 't3:x', title: 'T3 · Startup error', active: true, updatedAt: 1, agents: [
  lead, agent('tracer', { activities: activity('command_execution'), startedAt: 2 }), agent('squad', { status: 'thinking', startedAt: 3 }),
  agent('auditor', { parentId: 'squad', status: 'waiting_approval', requestKind: 'command_approval', startedAt: 4 }),
  agent('patch', { parentId: 'squad', activities: activity('file_change'), startedAt: 5 }), agent('verifier', { status: 'done', startedAt: 6 }),
  agent('auth', { status: 'done', startedAt: 7 }), agent('auth1', { parentId: 'auth', status: 'done' }),
], tasks: [task('tracer'), task('squad'), task('auditor', { parentId: 'squad' }), task('patch', { parentId: 'squad' }),
  task('verifier', { status: 'done', delivery: 'delivered' }), task('auth', { status: 'done', delivery: 'received' }), task('auth1', { parentId: 'auth', status: 'done', delivery: 'received' })] }
const view = buildMissionView(team)!
const settled = buildMissionView({ ...team, agents: [{ ...lead, status: 'idle', activities: [] }, agent('verifier', { status: 'done' })],
  tasks: [task('verifier', { status: 'done', delivery: 'received' })] })!

const core = (box: { x: number; y: number; r: number }): Rect => ({ x: box.x - box.r, y: box.y - box.r, w: box.r * 2, h: box.r * 2 })
function assertSeparate(layout: ConstellationLayout, label: string) {
  const solid: [string, Rect][] = []
  for (const box of layout.nodes.values()) solid.push([`plate ${box.id}`, box.plate], [`core ${box.id}`, core(box)])
  for (const [id, satellite] of layout.satellites) solid.push([`satellite ${id}`, satellite.rect])
  // The one tag that is always on screen: the hop into whoever is waiting.
  for (const [id, tag] of layout.tags) if (id === 'auditor') solid.push([`tag ${id}`, tag.rect])
  for (let i = 0; i < solid.length; i++) for (let j = i + 1; j < solid.length; j++) {
    assert.ok(overlapArea(solid[i][1], solid[j][1]) < 1, `${label}: ${solid[i][0]} overlaps ${solid[j][0]}`)
  }
  // Satellites also stay off every link.
  for (const satellite of layout.satellites.values()) for (const beam of layout.beams) for (let i = 0; i < beam.points.length; i += 2) {
    const x = beam.points[i], y = beam.points[i + 1], r = satellite.rect
    assert.ok(x < r.x || x > r.x + r.w || y < r.y || y > r.y + r.h, `${label}: a link crosses satellite ${satellite.id}`)
  }
}

describe('orbital constellation layout', () => {
  const panes: Viewport[] = [{ width: 380, height: 610 }, { width: 700, height: 640 }, { width: 1300, height: 700 }]

  it('keeps cores, plates and satellites apart on narrow and wide panes', () => {
    for (const pane of panes) {
      const layout = layoutConstellation(view, pane)!
      assert.equal(layout.crowding, 0, `${pane.width}`)
      assertSeparate(layout, `${pane.width}`)
    }
  })

  it('circles the lead instead of listing a tree', () => {
    for (const pane of panes) {
      const layout = layoutConstellation(view, pane)!
      const centre = layout.nodes.get('lead')!
      const around = view.links.filter(link => link.from === 'lead').map(link => layout.nodes.get(link.to)!)
      // Reports surround the lead: some above and some below, some left and some right.
      assert.ok(around.some(box => box.y < centre.y) && around.some(box => box.y > centre.y), `${pane.width} vertical`)
      assert.ok(around.some(box => box.x < centre.x) && around.some(box => box.x > centre.x), `${pane.width} horizontal`)
      // A report of a report sits farther out than its parent.
      const far = (id: string) => Math.hypot(layout.nodes.get(id)!.x - centre.x, layout.nodes.get(id)!.y - centre.y)
      assert.ok(far('auditor') > far('squad') && far('patch') > far('squad'), `${pane.width} outer orbit`)
      assert.equal(layout.orbits.length, 2)
    }
  })

  it('pins plates to their core, with the lead plate underneath and wide enough for its title', () => {
    const titled = buildMissionView({ ...team, agents: team.agents.map(item => item.id === 'lead' ? { ...item, name: 'Company Net Guard Startup Error' } : item) })!
    for (const pane of panes) {
      const layout = layoutConstellation(titled, pane)!
      const centre = layout.nodes.get('lead')!
      assert.equal(centre.side, 'below')
      assert.ok(centre.plate.y >= centre.y + centre.r + 20 && Math.abs(centre.plate.x + centre.plate.w / 2 - centre.x) < 0.01)
      assert.ok(centre.plate.w <= 200 && centre.plate.h > (layout.compact ? 42 : 62), 'a long title takes a second line')
      for (const box of layout.nodes.values()) {
        if (box.id === 'lead') continue
        const dx = Math.max(box.plate.x - box.x, 0, box.x - box.plate.x - box.plate.w)
        const dy = Math.max(box.plate.y - box.y, 0, box.y - box.plate.y - box.plate.h)
        const gap = Math.hypot(dx, dy) - box.r
        if (box.pushed) assert.ok(gap > 8.5)
        else assert.ok(gap <= 8.5, `${pane.width} ${box.id}: ${gap}`)
      }
    }
  })

  it('uses compact plates on a narrow pane and full plates on a wide one', () => {
    assert.equal(layoutConstellation(view, panes[0])!.compact, true)
    assert.equal(layoutConstellation(view, panes[2])!.compact, false)
  })

  it('fits the whole map at a readable zoom', () => {
    for (const pane of panes) {
      const layout = layoutConstellation(view, pane)!
      const camera = constellationFit(layout, pane)
      assert.ok(camera.scale >= 0.76, `${pane.width}: ${camera.scale}`)
      const { bounds } = layout
      assert.ok(bounds.x * camera.scale + camera.x >= -0.5 && (bounds.x + bounds.w) * camera.scale + camera.x <= pane.width + 0.5)
      assert.ok(bounds.y * camera.scale + camera.y >= -0.5 && (bounds.y + bounds.h) * camera.scale + camera.y <= pane.height + 0.5)
    }
  })

  it('never moves an agent because its status changed', () => {
    const changed = buildMissionView({ ...team, agents: team.agents.map(item => item.id === 'tracer' ? { ...item, status: 'waiting_input' as const, activities: [] } : item) })!
    const places = (layout: ConstellationLayout) => [...layout.nodes.values()].map(box => [box.id, box.x, box.y, box.plate.x, box.plate.y])
    const first = layoutConstellation(view, panes[2])!
    assert.deepEqual(places(layoutConstellation(changed, panes[2])!), places(first), 'solved afresh')
    assert.deepEqual(places(layoutConstellation(changed, panes[2], first)!), places(first), 'reused')
  })

  it('holds its solve while a detail panel narrows the pane a little, and solves again when the pane changes a lot', () => {
    const wide = layoutConstellation(view, { width: 1300, height: 700 })!
    const beside = layoutConstellation(view, { width: 1060, height: 700 }, wide)!
    assert.equal(beside.nodes, wide.nodes)
    assert.equal(layoutConstellation(view, { width: 1300, height: 700 }, beside)!.nodes, wide.nodes)
    assert.notEqual(layoutConstellation(view, { width: 380, height: 610 }, wide)!.nodes, wide.nodes)
    assert.notEqual(layoutConstellation(view, { width: 1300, height: 700 }, layoutConstellation(view, { width: 380, height: 610 })!)!.compact, true)
  })

  it('gives a solo lead a place for workers to appear', () => {
    const solo = buildMissionView({ ...team, agents: [lead], tasks: [] })!
    const layout = layoutConstellation(solo, panes[0])!
    assert.ok(layout.slot && overlapArea(layout.slot, layout.nodes.get('lead')!.plate) === 0)
  })

  it('separates a crowded team too', () => {
    const many = Array.from({ length: 11 }, (_, i) => agent(`w${i}`, { startedAt: i + 2 }))
    const crowd = buildMissionView({ ...team, agents: [lead, ...many], tasks: many.map(item => task(item.id)) })!
    const layout = layoutConstellation(crowd, panes[2])!
    assert.equal(layout.crowding, 0)
    assert.ok(constellationFit(layout, panes[2]).scale >= 0.85)
    const narrow = layoutConstellation(crowd, panes[0])!
    assert.ok(constellationFit(narrow, panes[0]).scale * narrow.nodes.get('lead')!.r * 2 >= MIN_LEAD_PIXELS - 0.01)
  })

  it('terminates on a malformed cycle of links', () => {
    const looped: MissionView = { ...view, links: [...view.links, { from: 'auditor', to: 'lead', stage: 'working', alert: null }, { from: 'auditor', to: 'squad', stage: 'working', alert: null }] }
    assert.equal(layoutConstellation(looped, panes[2])!.nodes.size, view.nodes.size)
  })

  it('hits an agent by its core or plate and reveals one that is off screen', () => {
    const layout = layoutConstellation(view, panes[2])!
    const box = layout.nodes.get('auditor')!
    assert.equal(hitConstellation(layout, box.x, box.y), 'auditor')
    assert.equal(hitConstellation(layout, box.plate.x + 3, box.plate.y + 3), 'auditor')
    assert.equal(hitConstellation(layout, layout.bounds.x - 50, layout.bounds.y - 50), null)
    const camera = revealCamera({ x: -5000, y: -5000, scale: 1 }, box, panes[2])
    assert.ok(box.x + camera.x > 0 && box.x + camera.x < panes[2].width && box.y + camera.y > 0 && box.y + camera.y < panes[2].height)
    const still = constellationFit(layout, panes[2])
    assert.deepEqual(revealCamera(still, box, panes[2]), still, 'a visible agent does not move the camera')
  })
})

describe('label placement', () => {
  const rect = (x: number): Rect => ({ x, y: 0, w: 10, h: 10 })
  it('takes the first free candidate', () => {
    assert.deepEqual(placeLabel([rect(0), rect(20), rect(40)], [rect(0)]), rect(20))
  })
  it('leaves an optional label out when nothing is free, and gives a required one the least overlap', () => {
    const obstacles = [{ x: 0, y: 0, w: 35, h: 10 }]
    assert.equal(placeLabel([rect(0), rect(28)], obstacles), null)
    assert.deepEqual(placeLabel([rect(0), rect(28)], obstacles, true), rect(28))
  })
})

describe('render loop idles unless something moves', () => {
  const on = { visible: true, live: true, mode: 'full' as const }
  it('stops when hidden, disconnected, switched off, or with nothing in flight', () => {
    assert.equal(motionInterval(view, { ...on, visible: false }), null)
    assert.equal(motionInterval(view, { ...on, live: false }), null)
    assert.equal(motionInterval(view, { ...on, mode: 'off' }), null)
    assert.equal(motionInterval(settled, on), null)
    assert.equal(motionInterval(settled, { ...on, mode: 'low' }), null)
  })
  it('runs only while work or a sent result is travelling, slower in low', () => {
    assert.equal(motionInterval(view, on), 16)
    assert.equal(motionInterval(view, { ...on, mode: 'low' }), 33)
  })
  it('sends a waiting-only team one slow comet in full motion, and is fully idle otherwise', () => {
    const waiting = buildMissionView({ ...team, agents: [lead, agent('squad', { status: 'thinking' }), agent('auditor', { parentId: 'squad', status: 'waiting_approval' })],
      tasks: [task('squad'), task('auditor', { parentId: 'squad' })] })!
    assert.deepEqual(waiting.links.map(link => link.alert), ['waiting', 'waiting'])
    assert.equal(motionInterval(waiting, on), 33)
    for (const off of [{ mode: 'low' as const }, { mode: 'off' as const }, { live: false }, { visible: false }]) assert.equal(motionInterval(waiting, { ...on, ...off }), null, JSON.stringify(off))
    // A sent result is in flight until the lead reads it.
    const sent = buildMissionView({ ...team, agents: [{ ...lead, status: 'idle', activities: [] }, agent('verifier', { status: 'done' })], tasks: [task('verifier', { status: 'done', delivery: 'delivered' })] })!
    assert.equal(motionInterval(sent, on), 16)
  })
  it('keeps nothing scheduled once a frame asks to stop, until it is invalidated', () => {
    let next = 1
    const requests = new Map<number, (time: number) => void>(), timers = new Map<number, () => void>()
    const waits: (number | null)[] = [16, 33, null]
    let drawn = 0
    const loop = createDemandLoop({
      request: callback => { requests.set(next, callback); return next++ }, cancel: id => { requests.delete(id) },
      delay: callback => { timers.set(next, callback); return next++ }, clear: id => { timers.delete(id) },
    }, () => { drawn++; return waits.length ? waits.shift()! : null })
    const flush = () => {
      for (const map of [timers, requests] as Map<number, (time: number) => void>[]) {
        const [id, callback] = map.entries().next().value ?? []
        if (id !== undefined) { map.delete(id); callback!(drawn * 16); return true }
      }
      return false
    }
    loop.invalidate()
    loop.invalidate()
    assert.equal(requests.size, 1, 'invalidations coalesce')
    while (flush()) assert.ok(drawn < 10)
    assert.equal(drawn, 3)
    assert.ok(loop.idle() && !requests.size && !timers.size)
    loop.invalidate()
    flush()
    assert.equal(drawn, 4)
    assert.ok(loop.idle())
    loop.invalidate()
    loop.setVisible(false)
    assert.ok(loop.idle() && !requests.size, 'hiding cancels')
    loop.invalidate()
    assert.ok(loop.idle(), 'a hidden loop ignores invalidation')
    loop.setVisible(true)
    assert.equal(requests.size, 1)
    loop.dispose()
    assert.ok(loop.idle() && !requests.size)
  })
})

describe('what the constellation says', () => {
  const nodeOf = (id: string) => view.nodes.get(id)!
  it('names the work in code style', () => {
    assert.equal(plateStatus(nodeOf('tracer'), 'working')[0], '$ Running a command')
    assert.equal(plateStatus(nodeOf('patch'), 'working')[0], '</> Editing files')
    assert.equal(plateStatus(nodeOf('auditor'), 'waiting')[0], '! Needs approval · command')
    assert.equal(plateStatus(nodeOf('squad'), 'working')[0], '› 1 waiting for you')
    assert.equal(plateStatus(nodeOf('lead'), 'working', 4)[0], '⑂ Delegating · 4 branches')
    assert.equal(plateStatus(nodeOf('verifier'), 'sent')[0], 'sent // await ack')
    assert.equal(plateMeta(nodeOf('tracer'))[0], 'claude::sonnet-5-5 · 4t')
    assert.equal(plateMeta({ modelLine: 'gemini::gemini-4-neon', runtime: 'gemini', tools: 0 })[0], 'gemini::4-neon')
  })
  it('tags the needs-you path and shows delivery as four steps', () => {
    assert.equal(linkTag({ stage: 'working', alert: 'waiting' }), 'await you()')
    assert.equal(linkTag({ stage: 'working', alert: null }), 'dispatch()')
    assert.equal(linkTag({ stage: 'sent', alert: null }), 'send() ↗')
    assert.equal(linkTag({ stage: 'received', alert: null }), 'ack ✓')
    assert.deepEqual(deliveryTrack('sent'), ['done', 'done', 'sent', 'off'])
    assert.deepEqual(deliveryTrack('unknown'), ['off', 'off', 'off', 'off'])
  })
  it('counts every delegated agent, folded ones included, and lists who needs the user', () => {
    const hud = missionHud(view)
    assert.equal(hud.title, 'Startup error')
    assert.deepEqual(hud.pills.map(pill => pill.label), ['3 Working', '1 Needs you', '1 Sent ↗', '2 Acked ✓'])
    assert.deepEqual(hud.needsYou, [{ id: 'auditor', name: 'auditor' }])
  })
  it('spotlights ancestors and descendants of the selection, and survives a cycle', () => {
    assert.deepEqual([...spotlightSet(view.links, 'squad')].sort(), ['auditor', 'lead', 'patch', 'squad'])
    assert.deepEqual([...spotlightSet(view.links, 'auditor')].sort(), ['auditor', 'lead', 'squad'])
    assert.equal(spotlightSet(view.links, null).size, 0)
    assert.equal(spotlightSet([{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }], 'a').size, 2)
  })
})

describe('which work the Graph shows', () => {
  const ids = (scoped: MissionView) => [...scoped.nodes.keys()].sort()
  it('drops work the lead has read from Active team, and keeps queued, sent and failed', () => {
    const mixed: TeamSnapshot = { ...team, agents: [lead, ...['read', 'sent', 'queued', 'failed', 'dropped', 'stopped'].map((id, i) =>
      agent(id, { startedAt: i + 2, status: id === 'failed' ? 'failed' : id === 'stopped' ? 'cancelled' : 'done' }))], tasks: [
      task('read', { status: 'done', delivery: 'received' }), task('sent', { status: 'done', delivery: 'delivered' }),
      task('queued', { status: 'done', delivery: 'pending' }), task('failed', { status: 'failed', delivery: 'received' }),
      task('dropped', { status: 'done', delivery: 'discarded' }), task('stopped', { status: 'cancelled' })] }
    const active = buildGraphView(mixed, 'active')!
    assert.deepEqual(ids(active), ['failed', 'lead', 'queued', 'sent'])
    assert.equal(active.finishedHidden, 3)
    assert.equal(active.counts.received, undefined)
    assert.equal(buildGraphView(mixed, 'session')!.nodes.size, 7)
  })
  it('never folds a settled sub-team in Active team, so a sent result under it stays in sight', () => {
    const nested: TeamSnapshot = { ...team, agents: [lead, agent('sub', { status: 'done' }), agent('kid', { parentId: 'sub', status: 'done' }), agent('old', { parentId: 'sub', status: 'done' })],
      tasks: [task('sub', { status: 'done', delivery: 'received' }), task('kid', { parentId: 'sub', status: 'done', delivery: 'delivered' }), task('old', { parentId: 'sub', status: 'done', delivery: 'received' })] }
    const active = buildGraphView(nested, 'active')!
    assert.deepEqual(ids(active), ['kid', 'lead', 'sub'])
    assert.ok([...active.nodes.values()].every(node => !node.collapsed))
    assert.equal(buildGraphView(nested, 'session')!.nodes.get('sub')!.collapsed, true)
  })
  it('removes a settled sub-team entirely from Active team and says how much finished', () => {
    const done: TeamSnapshot = { ...team, agents: [lead, agent('sub', { status: 'done' }), agent('kid', { parentId: 'sub', status: 'done' })],
      tasks: [task('sub', { status: 'done', delivery: 'received' }), task('kid', { parentId: 'sub', status: 'done', delivery: 'received' })] }
    const active = buildGraphView(done, 'active')!
    assert.deepEqual(ids(active), ['lead'])
    assert.deepEqual(missionHud(active).pills.at(-1)!.label, '2 finished in orbit')
    assert.deepEqual(active.moons!.map(moon => [moon.id, moon.parentId, moon.kind]), [['sub', 'lead', 'settled'], ['kid', 'lead', 'settled']])
  })
  it('knows who is leaving, and fades nobody when the whole team is swapped', () => {
    const before = buildGraphView(team, 'session')!, after = buildGraphView(team, 'active')!
    assert.deepEqual([...departedAgents(before, after)], ['auth'])
    assert.equal(departedAgents(after, before).size, 0)
    const other = buildMissionView({ ...team, agents: [{ ...lead, id: 'other' }], tasks: [] })!
    assert.equal(departedAgents(before, other).size, 0)
  })
})

describe('sparse and crowded teams on the Graph', () => {
  const pane = { width: 380, height: 1000 }
  const backlog = (() => {
    const many = Array.from({ length: 41 }, (_, i) => agent(`b${i}`, { startedAt: i + 2,
      status: i < 3 ? 'running' : i < 5 ? 'failed' : i === 5 ? 'waiting_input' : 'done' }))
    return { ...team, agents: [lead, ...many], tasks: many.map((item, i) => task(item.id, i < 3 || i === 5 ? {} : i < 5 ? { status: 'failed' } : { status: 'done', delivery: i === 6 ? 'pending' : 'delivered' })) }
  })()

  it('puts a long unread backlog into orbit and keeps plates for work, failures and questions', () => {
    const view = buildGraphView(backlog, 'active')!
    assert.deepEqual([...view.nodes.keys()].sort(), ['b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'lead'])
    assert.equal(view.moons!.length, 35)
    assert.ok(view.moons!.every(moon => moon.kind === 'quiet' && moon.parentId === 'lead'))
    assert.equal(view.counts.sent, 34, 'the header still counts them')
    assert.equal(buildGraphView(team, 'active')!.moons!.filter(moon => moon.kind === 'quiet').length, 0, 'a small team keeps every plate')
  })

  it('keeps satellites clear of every plate, on screen with the lead, and clickable', () => {
    const view = buildGraphView(backlog, 'active')!
    const layout = layoutConstellation(view, pane)!
    assert.equal(layout.crowding, 0)
    assert.equal(layout.moons.length, 35)
    for (const moon of layout.moons) {
      const disc = { x: moon.x - moon.r, y: moon.y - moon.r, w: moon.r * 2, h: moon.r * 2 }
      for (const box of layout.nodes.values()) assert.ok(overlapArea(disc, box.plate) < 1, `${moon.id} under plate ${box.id}`)
      assert.equal(hitConstellation(layout, moon.x, moon.y), moon.id)
    }
    const camera = constellationFit(layout, pane)
    for (const moon of layout.moons) assert.ok(moon.x * camera.scale + camera.x > 0 && moon.x * camera.scale + camera.x < pane.width)
  })

  it('draws a lone lead large and centred, with its finished work around it', () => {
    const done = { ...team, agents: [lead, agent('old', { status: 'done' })], tasks: [task('old', { status: 'done', delivery: 'received' })] }
    for (const view of [buildGraphView(done, 'active')!, buildGraphView({ ...team, agents: [lead], tasks: [] }, 'active')!]) {
      const layout = layoutConstellation(view, pane)!
      const camera = constellationFit(layout, pane)
      const box = layout.nodes.get('lead')!
      assert.ok(box.r * 2 * camera.scale >= MIN_LEAD_PIXELS)
      assert.ok(Math.abs(box.x * camera.scale + camera.x - pane.width / 2) < 1, 'centred')
    }
  })

  it('does not move anyone when a satellite more or less appears', () => {
    const view = buildGraphView(backlog, 'active')!
    const layout = layoutConstellation(view, pane)!
    const fewer = { ...view, moons: view.moons!.slice(1) }
    const next = layoutConstellation(fewer, pane, layout)!
    assert.equal(next.nodes, layout.nodes)
    assert.equal(next.moons.length, 34)
  })
})

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildMissionView } from '../lib/mission-model'
import { officeAppearance } from '../lib/office-model'
import { DesktopMissionTree, humanStatus, missionStatus } from '../components/agent-visualizer/team/desktop-mission-tree'
import type { TeamAgentRow, TeamSnapshot, TeamTaskRow } from '../lib/team-types'

const agent = (id: string, fields: Partial<TeamAgentRow> = {}): TeamAgentRow => ({
  id, parentId: 'lead', role: 'worker', name: id, runtime: 'codex', model: 'gpt-test', status: 'running', task: null, activities: [],
  requestKind: null, context: null, toolCallCount: 0, hasThread: true, startedAt: 1, updatedAt: 1, completedAt: null, ...fields,
})
const task = (childId: string, fields: Partial<TeamTaskRow> = {}): TeamTaskRow => ({
  id: `t-${childId}`, childId, parentId: 'lead', name: childId, model: null, task: null, result: null, status: 'done', delivery: 'none',
  startedAt: 1, completedAt: 2, updatedAt: 2, ...fields,
})
const snapshot: TeamSnapshot = {
  sessionId: 't3:x', title: 'x', active: true, updatedAt: 1,
  agents: [
    agent('lead', { parentId: null, role: 'lead', name: 'Net Guard', status: 'running', context: { used: 48, max: 100 } }),
    agent('squad', { name: 'Squad', startedAt: 2, status: 'thinking' }),
    agent('auditor', { name: 'Auditor', parentId: 'squad', status: 'waiting_approval' }),
    agent('verifier', { name: 'Verifier', startedAt: 3, status: 'done' }),
  ],
  tasks: [task('squad', { status: 'working' }), task('auditor', { parentId: 'squad', status: 'working' }), task('verifier', { delivery: 'delivered' })],
}

const render = (props: Partial<Parameters<typeof DesktopMissionTree>[0]> = {}) => renderToStaticMarkup(
  <DesktopMissionTree mission={buildMissionView(snapshot)!} selected={null} live atlas={null}
    appearanceFor={id => officeAppearance(id.length)} onSelect={() => {}} {...props} />)

describe('desktop graph flow tree', () => {
  it('renders every agent as a card nested under its delegator', () => {
    const html = render()
    for (const id of ['lead', 'squad', 'auditor', 'verifier']) assert.ok(html.includes(`data-flow-node="${id}"`), id)
    assert.ok(html.indexOf('data-flow-node="squad"') < html.indexOf('data-flow-node="auditor"'))
    assert.match(html, /<canvas[^>]*>/, 'real Office portrait canvas is used for avatars')
  })

  it('surfaces the agent that needs the user with a Jump action', () => {
    const html = render()
    assert.match(html, /af-flow-alert[\s\S]*<strong>Auditor<\/strong>/)
    assert.ok(html.includes('>Jump<'))
  })

  it('labels sub-leads by the attention below them and sent results by delivery', () => {
    const view = buildMissionView(snapshot)!
    const link = (id: string) => view.links.find(l => l.to === id)?.stage
    assert.deepEqual(missionStatus(view.nodes.get('squad')!, link('squad')), { label: '1 Needs you', tone: 'waiting' })
    assert.deepEqual(missionStatus(view.nodes.get('verifier')!, link('verifier')), { label: 'Sent ↗', tone: 'sent' })
    assert.deepEqual(missionStatus(view.nodes.get('auditor')!, link('auditor')), { label: 'Needs you', tone: 'waiting' })
  })

  it('keeps a finished sub-lead flagged while someone below still needs the user', () => {
    const done: TeamSnapshot = { ...snapshot, agents: snapshot.agents.map(a => a.id === 'squad' ? { ...a, status: 'done' } : a),
      tasks: snapshot.tasks.map(t => t.childId === 'squad' ? { ...t, status: 'done', delivery: 'delivered' } : t) }
    const view = buildMissionView(done)!
    assert.deepEqual(missionStatus(view.nodes.get('squad')!, view.links.find(l => l.to === 'squad')?.stage), { label: '1 Needs you', tone: 'waiting' })
  })

  it('shows status lines in plain language', () => {
    assert.equal(humanStatus('await you() // approval'), 'Needs approval')
    assert.equal(humanStatus('› thinking'), 'thinking')
    assert.equal(humanStatus('$ running a command'), 'running a command')
    assert.equal(humanStatus('sent // await ack'), 'Result sent · awaiting lead')
    assert.equal(humanStatus('done // acked'), 'Done · acked')
    assert.equal(humanStatus('throw // failed'), 'Failed')
    assert.ok(render().includes('<strong>Auditor</strong> · Needs approval'))
  })

  it('turns animation off when motion is off or the team is not live', () => {
    assert.ok(render().includes('data-animate="true"'))
    assert.ok(render({ motion: 'off' }).includes('data-animate="false"'))
    assert.ok(render({ live: false }).includes('data-animate="false"'))
    assert.ok(render({ visible: false }).includes('data-paused="true"'))
  })

  it('spotlights the selected chain and dims the rest', () => {
    const html = render({ selected: 'auditor' })
    assert.match(html, /data-flow-node="verifier"[^>]*data-dim="true"/)
    assert.doesNotMatch(html, /data-flow-node="squad"[^>]*data-dim="true"/)
  })
})

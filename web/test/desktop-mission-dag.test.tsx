import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildMissionView } from '../lib/mission-model'
import { officeAppearance } from '../lib/office-model'
import { DesktopMissionDag, fanPortY, isWideGraph } from '../components/agent-visualizer/team/desktop-mission-dag'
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
    agent('lead', { parentId: null, role: 'lead', name: 'Net Guard' }),
    agent('squad', { name: 'Squad', startedAt: 2, status: 'thinking' }),
    agent('auditor', { name: 'Auditor', parentId: 'squad', status: 'waiting_approval' }),
    agent('verifier', { name: 'Verifier', startedAt: 3, status: 'done' }),
    agent('auth', { name: 'Auth Squad', startedAt: 4, status: 'done' }),
    agent('auth1', { parentId: 'auth', status: 'done' }),
  ],
  tasks: [
    task('squad', { status: 'working' }), task('auditor', { parentId: 'squad', status: 'working' }), task('verifier', { delivery: 'delivered' }),
    task('auth', { delivery: 'received' }), task('auth1', { parentId: 'auth', delivery: 'received' }),
  ],
}

const render = (props: Partial<Parameters<typeof DesktopMissionDag>[0]> = {}) => renderToStaticMarkup(
  <DesktopMissionDag mission={buildMissionView(snapshot)!} selected={null} live atlas={null}
    appearanceFor={id => officeAppearance(id.length)} onSelect={() => {}} {...props} />)

/** Node ids per rendered column, in document order. */
const columns = (html: string) => html.split(/<div class="af-dag-col"/).slice(1)
  .map(part => [...part.matchAll(/data-flow-node="([^"]+)"/g)].map(match => match[1]))

describe('desktop graph wide DAG', () => {
  it('places agents in columns by delegation depth, siblings in order', () => {
    assert.deepEqual(columns(render()), [['lead'], ['squad', 'verifier', 'auth'], ['auditor']])
  })

  it('renders every shown node once and folds a settled sub-team into a chip', () => {
    const view = buildMissionView(snapshot)!
    const html = render()
    for (const id of view.nodes.keys()) assert.equal(html.split(`data-flow-node="${id}"`).length - 1, 1, id)
    assert.match(html, /class="af-flow-chip af-dag-chip"[^>]*data-flow-node="auth"/)
    assert.ok(html.includes('+1 settled ✓'))
    assert.doesNotMatch(html, /data-flow-node="auth1"/)
    assert.match(html, /<canvas[^>]*>/, 'real Office portrait canvas is used for avatars')
  })

  it('shows role chips for lead and sub-lead and one plain-language status per card', () => {
    const html = render()
    assert.ok(html.includes('data-role="lead">Lead<'))
    assert.ok(html.includes('data-role="sublead">Sub-lead<'))
    assert.ok(html.includes('>Needs approval<'))
    assert.ok(html.includes('>Result sent · awaiting lead<'))
    assert.ok(html.includes('>1 Needs you<'), 'a sub-lead reports the attention waiting below it')
  })

  it('surfaces the agent that needs the user with a Jump action', () => {
    const html = render()
    assert.match(html, /af-flow-alert[\s\S]*<strong>Auditor<\/strong> · Needs approval/)
    assert.ok(html.includes('>Jump<'))
  })

  it('turns animation off when motion is off or the team is not live, and pauses when hidden', () => {
    assert.ok(render().includes('data-animate="true"'))
    assert.ok(render({ motion: 'off' }).includes('data-animate="false"'))
    assert.ok(render({ live: false }).includes('data-animate="false"'))
    assert.ok(render({ visible: false }).includes('data-paused="true"'))
    assert.doesNotMatch(render(), /data-paused/)
  })

  it('spotlights the selected chain and dims the rest', () => {
    const html = render({ selected: 'auditor' })
    for (const id of ['verifier', 'auth']) assert.match(html, new RegExp(`data-flow-node="${id}"[^>]*data-dim="true"`), id)
    for (const id of ['lead', 'squad', 'auditor']) assert.doesNotMatch(html, new RegExp(`data-flow-node="${id}"[^>]*data-dim="true"`), id)
    assert.match(html, /data-flow-node="auditor"[^>]*aria-pressed="true"/)
    assert.doesNotMatch(render(), /data-dim/)
  })

  it('fans source ports along the parent edge so sibling curves never share a start', () => {
    assert.equal(fanPortY(100, 50, 0, 1), 125)
    assert.deepEqual([0, 1, 2].map(i => Math.round(fanPortY(100, 50, i, 3))), [111, 125, 139])
  })

  it('switches to the wide layout at 900px and back only below 860px', () => {
    assert.equal(isWideGraph(899, false), false)
    assert.equal(isWideGraph(900, false), true)
    assert.equal(isWideGraph(860, true), true)
    assert.equal(isWideGraph(859, true), false)
    assert.equal(isWideGraph(0, true), true, 'a hidden pane keeps its layout')
  })
})

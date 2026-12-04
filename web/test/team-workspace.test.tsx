import { it } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { renderToStaticMarkup } from 'react-dom/server'
import { readLiveViewMode, writeLiveViewMode } from '../lib/viewer-preferences'
import type { TeamSnapshot } from '../lib/team-types'
import { OfficeAvatarPortrait } from '../components/agent-visualizer/office/office-avatar-portrait'
import { officeAppearance } from '../lib/office-model'
const require=createRequire(import.meta.url)
// Styles belong to browser rendering; test the actual workspace markup.
const previousCss=require.extensions['.css']
require.extensions['.css']=()=>{}
const { TeamWorkspace, isSnapshotLiveActive, resolveBoardLiveSessions } = require('../components/agent-visualizer/team/team-workspace') as typeof import('../components/agent-visualizer/team/team-workspace')
if(previousCss)require.extensions['.css']=previousCss;else delete require.extensions['.css']
const snapshot:TeamSnapshot={sessionId:'s',title:'Example team',active:true,updatedAt:1,tasks:[],agents:[{id:'lead',parentId:null,role:'lead',name:'Lead',runtime:'codex',model:null,status:'thinking',task:null,activities:[],requestKind:null,context:null,toolCallCount:0,hasThread:true,startedAt:1,updatedAt:1,completedAt:null}]}
const props={sessions:[{id:'s',label:'Example team',status:'active' as const,startTime:1,lastActivityTime:1}],selectedSessionId:'s',onSelectSession:()=>{},teamSnapshots:{s:snapshot},health:null,transport:'open' as const,animationMode:'off' as const,scope:'active' as const,onScope:()=>{},onPane:()=>{},renderGraph:()=> <div data-testid="team-graph">Actual graph slot</div>}
it('provides a decorative portrait that fits a Board row and keeps browser rows unchanged',()=>{
 const portrait=renderToStaticMarkup(<OfficeAvatarPortrait appearance={officeAppearance(1)} size={34}/>)
 assert.match(portrait,/<canvas[^>]*width="48"[^>]*height="56"[^>]*aria-hidden="true"/)
 assert.match(portrait,/width:34px/)
 assert.doesNotMatch(renderToStaticMarkup(<TeamWorkspace {...props} widget={false} pane="board"/>),/class="jv-agent-portrait"/)
})
it('offers Graph alongside Board and Office in a compact desktop widget',()=>{
 const html=renderToStaticMarkup(<TeamWorkspace {...props} widget pane="office"/>)
 assert.match(html,/>Graph<\/button>/)
 assert.match(html,/>Board<\/button>/)
 assert.match(html,/>Office<\/button>/)
})
it('renders the selected graph in both widget and full workspace',()=>{
 for(const widget of [true,false]){
  const html=renderToStaticMarkup(<TeamWorkspace {...props} widget={widget} pane="graph"/>)
  assert.match(html,/data-testid="team-graph"/)
  assert.match(html,/class="jv-graph"/)
  assert.match(html,/aria-pressed="true"[^>]*>Graph<\/button>/)
  assert.doesNotMatch(html,/class="jv-board"/)
 }
})

it('renders the Desktop Board as hierarchy cards and keeps the Graph pane for the constellation canvas',()=>{
 const previousDocument=Object.getOwnPropertyDescriptor(globalThis,'document')
 Object.defineProperty(globalThis,'document',{configurable:true,value:{documentElement:{dataset:{agentFlowHost:'desktop'}}}})
 try{
  const branch={...snapshot,agents:[...snapshot.agents,{...snapshot.agents[0],id:'worker',parentId:'lead',name:'Mira',role:'worker' as const,status:'running' as const}]}
  const graph=renderToStaticMarkup(<TeamWorkspace {...props} teamSnapshots={{s:branch}} widget pane="graph" />)
  assert.match(graph,/data-testid="team-graph"/)
  assert.doesNotMatch(graph,/aria-label="Team relationships"/)
  const html=renderToStaticMarkup(<TeamWorkspace {...props} teamSnapshots={{s:branch}} widget pane="board" />)
  assert.doesNotMatch(html,/data-testid="team-graph"/)
  assert.match(html,/aria-label="Team relationships"/)
  assert.match(html,/aria-label="Mira, Last known: Running, reports to Lead"/)
  assert.match(html,/>Running<\/span>/)
 }finally{
  if(previousDocument)Object.defineProperty(globalThis,'document',previousDocument)
  else Reflect.deleteProperty(globalThis,'document')
 }
})

it('renders a single Desktop navigation row and an actionable Board card', () => {
 const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
 Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: { dataset: { agentFlowHost: 'desktop' } } } })
 try {
  const waiting: TeamSnapshot = {
   ...snapshot,
   agents: [{ ...snapshot.agents[0], status: 'waiting_approval', task: 'Fix build' }],
  }
  const html = renderToStaticMarkup(<TeamWorkspace {...props} teamSnapshots={{ s: waiting }} widget pane="board" />)
  assert.equal((html.match(/aria-label="View"/g) ?? []).length, 1)
  assert.match(html, /<nav class="af-desktop-views"/)
  assert.match(html, /aria-label="Workspace tools"/)
  assert.match(html, /class="af-flow-card" data-flow-node="lead"[^>]*data-tone="waiting"/)
  assert.match(html, /class="af-flow-status" data-tone="waiting">Needs you<\/span>/)
  assert.match(html, /class="af-flow-alert"[\s\S]*>Jump</)
 } finally {
  if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument)
  else Reflect.deleteProperty(globalThis, 'document')
 }
})

it('resolves Board Live sessions strictly to active work, preserves stable slot order across updates, and falls back to latest when idle', () => {
 const mkAgent = (id: string, status: TeamSnapshot['agents'][number]['status'], role: 'lead' | 'worker' = 'worker', parentId: string | null = 'lead') => ({
  id, parentId, role, name: id, runtime: 'claude' as const, model: null, status, task: null, activities: [], requestKind: null, context: null, toolCallCount: 0, hasThread: true, startedAt: 1, updatedAt: 1, completedAt: null,
 })
 const snapRunA: TeamSnapshot = { sessionId: 'sA', title: 'Alpha Lead', project: 'AgentFlow', active: true, updatedAt: 100, tasks: [], agents: [mkAgent('lead', 'running', 'lead', null)] }
 const snapSentB: TeamSnapshot = {
  sessionId: 'sB', title: 'Beta Returning', project: 'VendorSmart', active: false, updatedAt: 200,
  tasks: [{ id: 'tb', childId: 'w1', parentId: 'lead', name: 'w1', model: null, task: null, result: 'ok', status: 'done', delivery: 'delivered', startedAt: 1, completedAt: 2, updatedAt: 200 }],
  agents: [mkAgent('lead', 'idle', 'lead', null), mkAgent('w1', 'done')],
 }
 const snapIdleC: TeamSnapshot = { sessionId: 'sC', title: 'Gamma Idle', project: 'AgentFlow', active: false, updatedAt: 999, tasks: [], agents: [mkAgent('lead', 'idle', 'lead', null)] }
 const snapNewD: TeamSnapshot = { sessionId: 'sD', title: 'Delta Same Project', project: 'AgentFlow', active: true, updatedAt: 50, tasks: [], agents: [mkAgent('lead', 'thinking', 'lead', null)] }

 assert.equal(isSnapshotLiveActive(snapRunA), true)
 assert.equal(isSnapshotLiveActive(snapSentB), true)
 assert.equal(isSnapshotLiveActive(snapIdleC), false)

 const sessions = [
  { id: 'sB', label: 'Beta Returning', status: 'completed' as const, startTime: 20, lastActivityTime: 200 },
  { id: 'sA', label: 'Alpha Lead', status: 'active' as const, startTime: 10, lastActivityTime: 100 },
  { id: 'sC', label: 'Gamma Idle', status: 'completed' as const, startTime: 30, lastActivityTime: 999 },
 ]
 const first = resolveBoardLiveSessions(sessions, { sA: snapRunA, sB: snapSentB, sC: snapIdleC })
 assert.deepEqual(first.entries.map(e => e.session.id), ['sA', 'sB'])
 assert.equal(first.isFallbackIdle, false)
 assert.equal(first.liveCount, 2)

 // Volatile updatedAt bump on sB must not reorder existing slots, and new AgentFlow session sD clusters next to sA.
 const next = resolveBoardLiveSessions(
  [...sessions, { id: 'sD', label: 'Delta Same Project', status: 'active' as const, startTime: 40, lastActivityTime: 50 }],
  { sA: { ...snapRunA, updatedAt: 101 }, sB: { ...snapSentB, updatedAt: 9999 }, sC: snapIdleC, sD: snapNewD },
  first.slotOrder,
 )
 assert.deepEqual(next.entries.map(e => e.session.id), ['sA', 'sD', 'sB'])

 // All-idle Live enters Standby without surfacing old idle team entries.
 const allIdle = resolveBoardLiveSessions(
  [{ id: 'sA', label: 'Alpha', status: 'completed' as const, startTime: 1, lastActivityTime: 10 }, { id: 'sC', label: 'Gamma Idle', status: 'completed' as const, startTime: 2, lastActivityTime: 999 }],
  { sA: { ...snapIdleC, sessionId: 'sA', title: 'Alpha', updatedAt: 10 }, sC: snapIdleC },
 )
 assert.equal(allIdle.isFallbackIdle, true)
 assert.equal(allIdle.liveCount, 0)
 assert.equal(allIdle.linkedCount, 0)
 assert.equal(allIdle.entries.length, 0)
})

it('renders Board Live multi-active-session view by default when multiple sessions exist and unifies cross-team attention', () => {
 const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
 Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: { dataset: { agentFlowHost: 'desktop' } } } })
 try {
  const teamFail: TeamSnapshot = {
   sessionId: 's1', title: 'Team Alpha Fail', project: 'AgentFlow', active: true, updatedAt: 10, tasks: [],
   agents: [
    { id: 'lead', parentId: null, role: 'lead', name: 'Lead A', runtime: 'claude', model: null, status: 'running', task: null, activities: [], requestKind: null, context: null, toolCallCount: 0, hasThread: true, startedAt: 1, updatedAt: 10, completedAt: null },
    { id: 'w-fail', parentId: 'lead', role: 'worker', name: 'Worker Fail', runtime: 'codex', model: null, status: 'failed', task: null, activities: [], requestKind: null, context: null, toolCallCount: 0, hasThread: true, startedAt: 2, updatedAt: 10, completedAt: 10 },
   ],
  }
  const teamWait: TeamSnapshot = {
   sessionId: 's2', title: 'Team Beta Wait', project: 'VendorSmart', active: true, updatedAt: 20, tasks: [],
   agents: [
    { id: 'lead', parentId: null, role: 'lead', name: 'Lead B', runtime: 'codex', model: null, status: 'thinking', task: null, activities: [], requestKind: null, context: null, toolCallCount: 0, hasThread: true, startedAt: 1, updatedAt: 20, completedAt: null },
    { id: 'w-wait', parentId: 'lead', role: 'worker', name: 'Worker Wait', runtime: 'codex', model: null, status: 'waiting_approval', task: 'Deploy', activities: [], requestKind: 'exec', context: null, toolCallCount: 0, hasThread: true, startedAt: 2, updatedAt: 20, completedAt: null },
   ],
  }
  const teamIdle: TeamSnapshot = {
   sessionId: 's3', title: 'Team Gamma Idle', project: 'AgentFlow', active: false, updatedAt: 50, tasks: [],
   agents: [{ id: 'lead', parentId: null, role: 'lead', name: 'Lead C', runtime: 'gemini', model: null, status: 'idle', task: null, activities: [], requestKind: null, context: null, toolCallCount: 0, hasThread: true, startedAt: 1, updatedAt: 50, completedAt: null }],
  }
  const multiHtml = renderToStaticMarkup(
   <TeamWorkspace
    {...props}
    sessions={[
     { id: 's1', label: 'Team Alpha Fail', status: 'active', startTime: 1, lastActivityTime: 10 },
     { id: 's2', label: 'Team Beta Wait', status: 'active', startTime: 2, lastActivityTime: 20 },
     { id: 's3', label: 'Team Gamma Idle', status: 'completed', startTime: 3, lastActivityTime: 50 },
    ]}
    selectedSessionId="s1"
    teamSnapshots={{ s1: teamFail, s2: teamWait, s3: teamIdle }}
    widget
    pane="board"
   />,
  )
  assert.match(multiHtml, /class="af-board-hud"/)
  assert.match(multiHtml, /Live · 2 Working/)
  assert.match(multiHtml, /aria-pressed="true"[^>]*>Live<\/button>/)
  assert.match(multiHtml, /aria-pressed="false"[^>]*>Focus<\/button>/)
  assert.match(multiHtml, /data-flow-session="s1"/)
  assert.match(multiHtml, /data-flow-session="s2"/)
  assert.doesNotMatch(multiHtml, /data-flow-session="s3"/)
  // One unified alert prioritizing waiting in s2 over failed in s1.
  assert.equal((multiHtml.match(/class="af-flow-alert"/g) ?? []).length, 1)
  assert.match(multiHtml, /af-flow-alert[\s\S]*<strong>Worker Wait<\/strong>[\s\S]*\(Team Beta Wait\)/)
  assert.match(multiHtml, /class="af-board-team-project">AgentFlow<\/span>/)
  assert.match(multiHtml, /class="af-board-team-focus"[^>]*>Focus<\/button>/)

  // Single-session renders cleanly without multi-session Board HUD chrome.
  const singleHtml = renderToStaticMarkup(<TeamWorkspace {...props} widget pane="board" />)
  assert.doesNotMatch(singleHtml, /class="af-board-hud"/)
 } finally {
  if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument)
  else Reflect.deleteProperty(globalThis, 'document')
 }
})

it('includes cross-linked partners in Board Live, renders collapse toggles & relay badges, and persists Live/Focus preference', () => {
 const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
 Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: { dataset: { agentFlowHost: 'desktop' } } } })
 try {
  const link = { fromSessionId: 'sNew', fromAgentId: 'lead', toSessionId: 'sOld', toAgentId: 'slice', kind: 'send' as const, updatedAt: 42 }
  const oldOwner: TeamSnapshot = {
   sessionId: 'sOld', title: 'Old Handoff Owner', project: 'quick-vendor', active: false, updatedAt: 10, tasks: [], crossLinks: [link],
   agents: [
    { id: 'lead', parentId: null, role: 'lead', name: 'Old Lead', runtime: 'claude', model: null, status: 'idle', task: null, activities: [], requestKind: null, context: null, toolCallCount: 0, hasThread: true, startedAt: 1, updatedAt: 10, completedAt: null },
    { id: 'slice', parentId: 'lead', role: 'worker', name: 'Slice G', runtime: 'codex', model: null, status: 'idle', task: null, activities: [], requestKind: null, context: null, toolCallCount: 0, hasThread: true, startedAt: 2, updatedAt: 10, completedAt: 10 },
   ],
  }
  const newLead: TeamSnapshot = {
   sessionId: 'sNew', title: 'New Handoff Lead', project: 'quick-vendor', active: true, updatedAt: 50, tasks: [], crossLinks: [link],
   agents: [{ id: 'lead', parentId: null, role: 'lead', name: 'New Lead', runtime: 'claude', model: null, status: 'thinking', task: null, activities: [], requestKind: null, context: null, toolCallCount: 0, hasThread: true, startedAt: 3, updatedAt: 50, completedAt: null }],
  }
  const sessions = [
   { id: 'sOld', label: 'Old Handoff Owner', status: 'completed' as const, startTime: 1, lastActivityTime: 10 },
   { id: 'sNew', label: 'New Handoff Lead', status: 'active' as const, startTime: 2, lastActivityTime: 50 },
  ]
  const resolved = resolveBoardLiveSessions(sessions, { sOld: oldOwner, sNew: newLead })
  assert.deepEqual(resolved.entries.map(e => e.session.id), ['sOld', 'sNew'])
  assert.equal(resolved.liveCount, 1)
  assert.equal(resolved.linkedCount, 1)

  const liveHtml = renderToStaticMarkup(
   <TeamWorkspace {...props} sessions={sessions} selectedSessionId="sNew" teamSnapshots={{ sOld: oldOwner, sNew: newLead }} widget pane="board" />,
  )
  assert.match(liveHtml, /class="af-board-team-toggle"[^>]*aria-expanded="true"/)
  assert.match(liveHtml, /class="af-board-relay-badge"[^>]*>⇄ Slice G<\/span>/)
  assert.match(liveHtml, /\+1 linked/)

  const idleLeadA: TeamSnapshot = {
   sessionId: 'sA', title: 'Idle One', project: 'AgentFlow', active: false, updatedAt: 10, tasks: [],
   agents: [{ id: 'lead', parentId: null, role: 'lead', name: 'Lead A', runtime: 'claude', model: null, status: 'idle', task: null, activities: [], requestKind: null, context: null, toolCallCount: 0, hasThread: true, startedAt: 1, updatedAt: 10, completedAt: null }],
  }
  const idleLeadB: TeamSnapshot = {
   sessionId: 'sB', title: 'Idle Two', project: 'AgentFlow', active: false, updatedAt: 20, tasks: [],
   agents: [{ id: 'lead', parentId: null, role: 'lead', name: 'Lead B', runtime: 'codex', model: null, status: 'idle', task: null, activities: [], requestKind: null, context: null, toolCallCount: 0, hasThread: true, startedAt: 2, updatedAt: 20, completedAt: null }],
  }
  const standbyHtml = renderToStaticMarkup(
   <TeamWorkspace
    {...props}
    sessions={[
     { id: 'sA', label: 'Idle One', status: 'completed', startTime: 1, lastActivityTime: 10 },
     { id: 'sB', label: 'Idle Two', status: 'completed', startTime: 2, lastActivityTime: 20 },
    ]}
    selectedSessionId="sB"
    teamSnapshots={{ sA: idleLeadA, sB: idleLeadB }}
    widget
    pane="board"
   />,
  )
  assert.match(standbyHtml, /Live · Standby/)
  assert.match(standbyHtml, /class="af-board-standby"/)
  assert.match(standbyHtml, /Open latest team/)
  assert.doesNotMatch(standbyHtml, /data-flow-session=/)

  const focusHtml = renderToStaticMarkup(
   <TeamWorkspace {...props} sessions={sessions} selectedSessionId="sNew" teamSnapshots={{ sOld: oldOwner, sNew: newLead }} widget pane="board" liveViewMode="focus" />,
  )
  assert.match(focusHtml, /aria-pressed="false"[^>]*>Live<\/button>/)
  assert.match(focusHtml, /aria-pressed="true"[^>]*>Focus<\/button>/)

  const store = new Map<string, string>()
  const fakeStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } }
  assert.equal(readLiveViewMode(fakeStorage), 'live')
  writeLiveViewMode('focus', fakeStorage)
  assert.equal(readLiveViewMode(fakeStorage), 'focus')
  writeLiveViewMode('live', fakeStorage)
  assert.equal(readLiveViewMode(fakeStorage), 'live')
 } finally {
  if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument)
  else Reflect.deleteProperty(globalThis, 'document')
 }
})

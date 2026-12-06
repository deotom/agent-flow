'use client'

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { SessionInfo } from '@/lib/bridge-types'
import type { SourceHealth, TeamAgentRow, TeamSnapshot, TeamTaskRow, TransportState } from '@/lib/team-types'
import { LEGEND, STATUS_LABEL, ageLabel, buildTeamView, compareTeamTaskRecency, connectionView, deliverySteps, describeActivity, teamTitle, treeGuides, type AttentionItem, type TreeGuide, type ConnectionView, type TeamRow, type TeamScope, type TeamView } from '@/lib/team-model'
import { buildGraphView, buildMissionView, type MissionNode, type MissionView } from '@/lib/mission-model'
import { formatModelName } from '@/lib/utils'
import type { AnimationMode, LiveViewMode } from '@/lib/viewer-preferences'
import { FlowIcon } from '../flow-icon'
import { AgentLamp, ContextMeter, DeliveryTrack, TeamReactor } from './team-visuals'
import { OfficeView } from '../office/office-view'
import { officeAppearance, officeKey } from '@/lib/office-model'
import { OfficeAvatarPortrait } from '../office/office-avatar-portrait'
import { isDesktopAvatarHost, useOfficeAvatarArt } from '../office/use-office-avatar-art'
import { useOfficeIdentities } from '../office/use-office-identities'
import { DesktopMissionTree, findAttention, humanStatus, prefersSmoothScroll } from './desktop-mission-tree'
import { DesktopMissionDag, useWideGraph } from './desktop-mission-dag'
import { sameRealProject } from '../canvas/neural-shell-engine'
import { ATTENTION_NOTIFY_STORAGE_KEY, collectAttentionAlerts, createAttentionTracker, formatAttentionNotification, readAttentionNotifyEnabled, writeAttentionNotifyEnabled } from '@/lib/attention-notify'
import { canNotifyDesktop, notifyDesktop } from '@/lib/desktop-actions'
import '../office/office.css'
import './team.css'
import './desktop-mission-tree.css'
import './desktop-mission-dag.css'

export type TeamPane = 'board' | 'graph' | 'office'

interface TeamWorkspaceProps {
  widget: boolean
  sessions: SessionInfo[]
  selectedSessionId: string | null
  onSelectSession: (id: string) => void
  teamSnapshots: Record<string, TeamSnapshot>
  health: SourceHealth | null
  transport: TransportState
  animationMode: AnimationMode
  visible?: boolean
  scope: TeamScope
  onScope: (scope: TeamScope) => void
  pane: TeamPane
  onPane: (pane: TeamPane) => void
  liveViewMode?: LiveViewMode
  onLiveViewModeChange?: (mode: LiveViewMode) => void
  focusRequest?: { sessionId: string; agentId: string | null; tick: number } | null
  viewerControls?: ReactNode
  renderGraph: (selectedId: string | null, onSelect: (id: string | null) => void, hiddenIds: ReadonlySet<string>, mission: MissionView | undefined, live: boolean) => ReactNode
  /** Prompt bar shown under the board and the graph when the desktop app can send prompts. */
  promptBar?: ReactNode
}

const PROVIDER_NAME: Record<NonNullable<TeamAgentRow['runtime']>, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', copilot: 'Copilot', cursor: 'Cursor' }
const providerName = (runtime: TeamAgentRow['runtime']) => runtime ? PROVIDER_NAME[runtime] : null
const modelName = (agent: TeamAgentRow) => agent.model ? formatModelName(agent.model) : 'Model not reported'
const stamp = (time: number | null) => time ? new Date(time).toLocaleString() : 'Not reported'

export function workspaceClockIntervalMs(pane: TeamPane, visible: boolean): number | null {
  if (!visible) return null
  return pane === 'office' ? 10_000 : 1_000
}

function useClock(intervalMs: number | null): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (intervalMs === null) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
  return now
}

function useDismissOnOutside(open: boolean, close: () => void) {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) close() }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') close() }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
  }, [open, close])
  return root
}

/** Desktop 'All T3 projects' mode: teams come from every project, not one folder. */
const allProjectsScope = () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('scope') === 'all'

function TeamPicker({ sessions, selectedSessionId, onSelect, snapshots, compact }: { sessions: SessionInfo[]; selectedSessionId: string | null; onSelect: (id: string) => void; snapshots: Record<string, TeamSnapshot>; compact: boolean }) {
  const [open, setOpen] = useState(false)
  const root = useDismissOnOutside(open, () => setOpen(false))
  const selected = sessions.find(session => session.id === selectedSessionId)
  const title = selected ? snapshots[selected.id]?.title || teamTitle(selected.label) : 'Choose a team'
  const allScope = allProjectsScope()
  // Name the project once teams can come from more than one.
  const showProject = allScope || new Set(sessions.map(session => snapshots[session.id]?.project).filter(Boolean)).size > 1
  const selectedProject = selected ? snapshots[selected.id]?.project : null
  const ordered = [...sessions].sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active') || b.lastActivityTime - a.lastActivityTime)
  return (
    <div ref={root} className="jv-picker">
      <button className="jv-picker-button" aria-expanded={open} aria-haspopup="listbox" aria-label={`Team: ${title}. Choose another team`} title={title} onClick={() => setOpen(value => !value)}>
        {!compact && <span className="jv-eyebrow">T3 team{showProject && selectedProject ? ` · ${selectedProject}` : ''} · {sessions.length} {allScope ? 'across all projects' : 'in this folder'}</span>}
        <span className="jv-picker-title">{title}</span>
        <span className="jv-picker-caret" aria-hidden="true" />
      </button>
      {open && (
        <div className="jv-popover jv-picker-list" role="listbox" aria-label="Teams">
          {ordered.map(session => {
            const team = snapshots[session.id]
            const working = team?.agents.filter(agent => ['running', 'thinking', 'background', 'waiting_approval', 'waiting_input'].includes(agent.status)).length ?? 0
            return (
              <button key={session.id} role="option" aria-selected={session.id === selectedSessionId} className="jv-picker-option" onClick={() => { onSelect(session.id); setOpen(false) }}>
                <span className="jv-dot" data-active={session.status === 'active'} aria-hidden="true" />
                <span className="jv-picker-option-body">
                  <span className="jv-picker-option-title">{team?.title || teamTitle(session.label)}</span>
                  {showProject && team?.project && <span className="jv-picker-option-project">{team.project}</span>}
                  <span className="jv-muted">{session.status === 'active' ? `Active · ${working} working` : 'No active work'} · {team?.agents.length ?? '?'} agents · {ageLabel(team?.updatedAt ?? session.lastActivityTime, Date.now())}</span>
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function Pipeline({ view, compact }: { view: TeamView; compact: boolean }) {
  const { counts } = view
  const stages = [
    { key: 'working', label: 'Working', value: counts.working, hint: 'Delegated tasks in progress' },
    { key: 'done', label: 'Done', value: counts.done, hint: 'Finished, delivery not yet recorded' },
    { key: 'sent', label: 'Sent', value: counts.sent, hint: 'Delivered, read by the Lead not confirmed' },
    { key: 'received', label: 'Received', value: counts.received, hint: 'A Lead run confirmed receipt' },
  ]
  return (
    <div className="jv-pipeline" data-compact={compact} role="group" aria-label="Delegated task progress">
      {stages.map(stage => (
        <div key={stage.key} className="jv-stage" data-stage={stage.key} data-empty={stage.value === 0} title={stage.hint}>
          <strong>{stage.value}</strong><span>{stage.label}</span>
        </div>
      ))}
    </div>
  )
}

function ConnectionPill({ connection, health, now, compact }: { connection: ConnectionView; health: SourceHealth | null; now: number; compact: boolean }) {
  return (
    <div className="jv-link" data-tone={connection.tone} title={connection.detail} role="status" aria-live="polite">
      <span className="jv-link-dot" aria-hidden="true" />
      <strong>{connection.label}</strong>
      {health && <span className="jv-link-age">{compact ? `checked ${ageLabel(health.lastSuccessAt, now)}` : `Last read ${ageLabel(health.lastSuccessAt, now)}`}</span>}
      {!compact && health?.lastChangeAt && <span className="jv-link-age">Team changed {ageLabel(health.lastChangeAt, now)}</span>}
    </div>
  )
}

function Legend() {
  const [open, setOpen] = useState(false)
  const root = useDismissOnOutside(open, () => setOpen(false))
  return (
    <div ref={root} className="jv-legend">
      <button className="jv-chip-button" aria-label="What the lights mean" aria-expanded={open} title="What the lights mean" onClick={() => setOpen(value => !value)}>?</button>
      {open && (
        <div className="jv-popover jv-legend-panel" role="dialog" aria-label="What the lights mean">
          <h3 className="jv-eyebrow">Status lights</h3>
          <ul>{LEGEND.map(item => <li key={item.status}><AgentLamp status={item.status} size={24} /><span><strong>{STATUS_LABEL[item.status]}</strong><em>{item.meaning}</em></span></li>)}</ul>
          <h3 className="jv-eyebrow">Delivery track</h3>
          <p>Working, Done, Sent, Lead received. A segment lights only when T3 records it. Done alone does not mean the Lead has the result.</p>
          <h3 className="jv-eyebrow">Reactor and CTX</h3>
          <p>Each arc of the reactor is one agent, and it is not a usage gauge. CTX bars appear only when T3 reports real context numbers.</p>
          <p>Lights show the state at the last read. T3 is checked on an interval, so steps between checks are not shown.</p>
        </div>
      )}
    </div>
  )
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string; title?: string }[]; onChange: (value: T) => void; label: string }) {
  return (
    <div className="jv-seg" role="group" aria-label={label}>
      {options.map(option => <button key={option.value} aria-pressed={option.value === value} title={option.title} onClick={() => onChange(option.value)}>{option.label}</button>)}
    </div>
  )
}

const desktopViews = [
  { value: 'board', label: 'Board' },
  { value: 'graph', label: 'Graph' },
  { value: 'office', label: 'Office' },
] as const

function DesktopViews({ pane, onPane }: { pane: TeamPane; onPane: (pane: TeamPane) => void }) {
  return (
    <nav className="af-desktop-views" aria-label="View">
      {desktopViews.map(({ value, label }) => (
        <button key={value} aria-pressed={value === pane} onClick={() => onPane(value)}>
          <FlowIcon name={value} size={16} />
          {label}
        </button>
      ))}
    </nav>
  )
}

function AttentionPanel({ items, onOpen, onDismiss, limit }: { items: AttentionItem[]; onOpen: (id: string) => void; onDismiss: (id: string) => void; limit: number }) {
  const [expanded, setExpanded] = useState(false)
  if (!items.length) return null
  const shown = expanded ? items : items.slice(0, limit)
  return (
    <section className="jv-attention" aria-label="Needs attention">
      {shown.map(item => (
        <div key={item.id} className="jv-alert" data-kind={item.kind}>
          <button className="jv-alert-body" onClick={() => onOpen(item.agentId)} title={`${item.title}: ${item.detail}`}>
            <span className="jv-alert-mark" aria-hidden="true">{item.kind === 'waiting' ? '!' : '×'}</span>
            <span className="jv-alert-text"><strong>{item.detail}</strong><em>{item.title}</em></span>
          </button>
          {item.kind !== 'waiting' && <button className="jv-alert-close" aria-label={`Dismiss: ${item.detail}, ${item.title}`} title="Dismiss until this view is reopened" onClick={() => onDismiss(item.id)}>×</button>}
        </div>
      ))}
      {items.length > limit && <button className="jv-more" onClick={() => setExpanded(value => !value)}>{expanded ? 'Show fewer' : `+${items.length - limit} more`}</button>}
    </section>
  )
}

const rowDepth = (row: TeamRow, compact: boolean) => compact ? Math.min(row.depth, 2) : Math.min(row.depth, 5)

interface AgentPortraitArt { atlas:CanvasImageSource; slot:number }

function AgentRowCard({ row, guides, selected, live, now, compact, portrait, desktop, onSelect }: { row: TeamRow; guides: TreeGuide[]; selected: boolean; live: boolean; now: number; compact: boolean; portrait?:AgentPortraitArt; desktop: boolean; onSelect: (id: string) => void }) {
  const { agent, task } = row
  const provider = providerName(agent.runtime)
  const currentTitle = agent.status === 'running' ? agent.activities.at(-1)?.title?.trim() : undefined
  const depth = rowDepth(row, compact)
  if (desktop) {
    const needsYou = agent.status === 'waiting_input' || agent.status === 'waiting_approval'
    const status = needsYou ? 'Needs you' : STATUS_LABEL[agent.status]
    const activity = currentTitle || agent.task?.trim() || task?.task?.trim() || agent.activities.at(-1)?.title
    return (
      <li className="jv-row-wrap af-desktop-row-wrap">
        <button className="jv-row af-desktop-row" data-selected={selected} data-status={agent.status}
          aria-pressed={selected} title={[agent.name, activity, row.statusText].filter(Boolean).join(' · ')}
          onClick={() => onSelect(agent.id)}>
          {portrait
            ? <OfficeAvatarPortrait appearance={officeAppearance(portrait.slot)} avatarArt={portrait.atlas} size={36} className="af-desktop-portrait" />
            : <AgentLamp status={agent.status} size={36} />}
          <span className="af-desktop-row-text">
            <strong>{agent.name}</strong>
            {activity && <span>{activity}</span>}
          </span>
          <span className="af-desktop-status" data-status={agent.status} title={live ? row.statusText : 'Last known: ' + row.statusText}>
            {status}
          </span>
          <FlowIcon name="chevronRight" size={13} />
        </button>
      </li>
    )
  }
  return (
    <li className="jv-row-wrap" data-depth={depth} data-status={agent.status} data-live={live} style={{ '--jv-depth': depth } as CSSProperties}>
      {guides.map((guide, index) => guide && <span key={index} className="jv-guide" data-guide={guide} aria-hidden="true" style={{ '--jv-level': index + 1 } as CSSProperties} />)}
      {depth > 0 && live && (agent.status === 'running' || agent.status === 'thinking') && <span className="jv-packet" aria-hidden="true" />}
      <button className="jv-row" data-selected={selected} data-status={agent.status} data-role={agent.role} data-live={live} aria-pressed={selected} onClick={() => onSelect(agent.id)}
        title={`${agent.name}${agent.task ? `\n\n${agent.task.slice(0, 300)}` : ''}`}>
        <span className="jv-brackets" aria-hidden="true" />
        {portrait?<OfficeAvatarPortrait appearance={officeAppearance(portrait.slot)} avatarArt={portrait.atlas} size={compact ? 26 : 34} className="jv-agent-portrait"/>:
          <AgentLamp status={agent.status} live={live} size={compact ? 26 : 34} />}
        <span className="jv-row-main">
          <span className="jv-row-head">
            <span className="jv-role" data-role={agent.role}>{agent.role === 'lead' ? 'Lead' : row.depth > 1 ? 'Sub-worker' : 'Worker'}</span>
            <span className="jv-row-name">{agent.name}</span>
          </span>
          <span className="jv-row-status" data-status={agent.status}>
            {!live && <span className="jv-lastknown">Last known: </span>}{row.statusText}{currentTitle && <span className="jv-muted"> · {currentTitle}</span>}
          </span>
          <span className="jv-row-meta">
            {provider && <span className="jv-provider" data-runtime={agent.runtime}>{provider}</span>}
            <span>{modelName(agent)}</span>
            {!compact && agent.updatedAt && <span className="jv-muted">Updated {ageLabel(agent.updatedAt, now)}</span>}
            {row.orphan && <span className="jv-warn-text">Parent not in this team</span>}
          </span>
        </span>
        <span className="jv-row-side">
          {task && <DeliveryTrack task={task} />}
          {!compact && agent.context && <ContextMeter used={agent.context.used} max={agent.context.max} />}
        </span>
      </button>
    </li>
  )
}

function TaskEvidence({ task }: { task: TeamTaskRow }) {
  const { caption } = deliverySteps(task)
  return (
    <section className="jv-section" aria-label="Delegation and delivery">
      <h3 className="jv-eyebrow">Delegation and delivery</h3>
      <DeliveryTrack task={task} showLabels />
      <p className="jv-caption">{caption}</p>
      <dl className="jv-facts">
        <dt>Started</dt><dd>{stamp(task.startedAt)}</dd>
        <dt>Finished</dt><dd>{stamp(task.completedAt)}</dd>
      </dl>
    </section>
  )
}

function DetailPanel({ snapshot, agentId, live, now, portrait, teamSnapshots, onSelect, onJumpRelay, onClose }: { snapshot: TeamSnapshot; agentId: string; live: boolean; now: number; portrait?:AgentPortraitArt; teamSnapshots?: Record<string, TeamSnapshot>; onSelect: (id: string) => void; onJumpRelay?: (sessionId: string, agentId: string) => void; onClose: () => void }) {
  const agent = snapshot.agents.find(row => row.id === agentId)
  if (!agent) return null
  const task = snapshot.tasks.filter(row => row.childId === agent.id).sort(compareTeamTaskRecency)[0]
  const parent = agent.parentId ? snapshot.agents.find(row => row.id === agent.parentId) : undefined
  const children = snapshot.agents.filter(row => row.parentId === agent.id)
  const relays = (snapshot.crossLinks ?? []).filter(link =>
    (link.fromSessionId === snapshot.sessionId && link.fromAgentId === agent.id)
    || (link.toSessionId === snapshot.sessionId && link.toAgentId === agent.id),
  )
  const prompt = task?.task ?? agent.task
  return (
    <aside className="jv-detail" aria-label={`Details for ${agent.name}`}>
      <span className="jv-brackets" aria-hidden="true" />
      <header className="jv-detail-head">
        {portrait?<OfficeAvatarPortrait appearance={officeAppearance(portrait.slot)} avatarArt={portrait.atlas} size={42} className="jv-agent-portrait"/>:
          <AgentLamp status={agent.status} live={live} size={42} />}
        <div className="jv-detail-title">
          <span className="jv-eyebrow">{agent.role === 'lead' ? 'Lead' : 'Worker'} · {live ? STATUS_LABEL[agent.status] : `Last known: ${STATUS_LABEL[agent.status]}`}</span>
          <h2>{agent.name}</h2>
        </div>
        <button className="jv-chip-button" aria-label="Close details" onClick={onClose}>×</button>
      </header>
      <div className="jv-detail-scroll">
        <section className="jv-section">
          <dl className="jv-facts">
            <dt>Provider</dt><dd>{providerName(agent.runtime) ?? 'Not reported'}</dd>
            <dt>Model</dt><dd>{agent.model ?? 'Not reported'}</dd>
            <dt>Reports to</dt><dd>{parent ? <button className="jv-link-button" onClick={() => onSelect(parent.id)}>{parent.name}</button> : agent.role === 'lead' ? 'Top of team' : 'Not in this team'}</dd>
            <dt>Started</dt><dd>{stamp(agent.startedAt)}</dd>
            <dt>Last update</dt><dd>{agent.updatedAt ? ageLabel(agent.updatedAt, now) : 'Not reported'}</dd>
            <dt>Tool calls</dt><dd>{agent.toolCallCount}</dd>
            <dt>Context</dt><dd>{agent.context ? <ContextMeter used={agent.context.used} max={agent.context.max} /> : 'Not reported by T3'}</dd>
          </dl>
        </section>
        <section className="jv-section" aria-label="Current activity">
          <h3 className="jv-eyebrow">Now</h3>
          {agent.activities.length ? (
            <ul className="jv-activity">
              {agent.activities.map(activity => {
                const { label, detail } = describeActivity(activity)
                return <li key={activity.id}><strong>{label}</strong>{detail && <span>{detail}</span>}{activity.startedAt && <em>{ageLabel(activity.startedAt, now)}</em>}</li>
              })}
            </ul>
          ) : <p className="jv-caption">{agent.status === 'thinking' ? 'Run in progress, no tool in use at the last read.' : 'No tool in progress at the last read.'}</p>}
          {agent.status === 'background' && <p className="jv-caption">The run ended. T3 is still waiting on these background commands and reports back when they finish.</p>}
          {agent.requestKind && <p className="jv-caption jv-warn-text">Open request in T3: {agent.requestKind.replace(/[_-]+/g, ' ')}</p>}
        </section>
        {task && <TaskEvidence task={task} />}
        {relays.length > 0 && (
          <section className="jv-section" aria-label="Cross-session relays">
            <h3 className="jv-eyebrow">Cross-session relays ({relays.length})</h3>
            <ul className="jv-children">
              {relays.map((relay, idx) => {
                const outgoing = relay.fromSessionId === snapshot.sessionId && relay.fromAgentId === agent.id
                const partnerSession = outgoing ? relay.toSessionId : relay.fromSessionId
                const partnerAgentId = outgoing ? relay.toAgentId : relay.fromAgentId
                const partnerSnap = teamSnapshots?.[partnerSession]
                const partnerTeam = partnerSnap?.title || teamTitle(partnerSession)
                const partnerAgent = partnerSnap?.agents.find(a => a.id === partnerAgentId)?.name
                const label = outgoing
                  ? `${relay.kind} → ${partnerAgent ? `${partnerAgent} (${partnerTeam})` : partnerTeam}`
                  : `${relay.kind} ← ${partnerTeam}`
                return (
                  <li key={`${partnerSession}-${partnerAgentId}-${idx}`}>
                    {onJumpRelay ? (
                      <button className="jv-link-button" onClick={() => onJumpRelay(partnerSession, partnerAgentId)}>
                        <span>⇄ {label}</span>
                      </button>
                    ) : (
                      <span>⇄ {label}</span>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>
        )}
        {children.length > 0 && (
          <section className="jv-section" aria-label="Workers">
            <h3 className="jv-eyebrow">Delegated to ({children.length})</h3>
            <ul className="jv-children">
              {children.map(child => <li key={child.id}><button className="jv-link-button" onClick={() => onSelect(child.id)}><AgentLamp status={child.status} live={live} size={18} /><span>{child.name}</span></button></li>)}
            </ul>
          </section>
        )}
        {prompt && <details className="jv-section jv-expand"><summary className="jv-eyebrow">Task</summary><p>{prompt}</p></details>}
        {task?.result && <details className="jv-section jv-expand" open><summary className="jv-eyebrow">Result</summary><p>{task.result}</p></details>}
      </div>
    </aside>
  )
}

const LIVE_AGENT_STATUSES = new Set<TeamAgentRow['status']>(['running', 'thinking', 'background', 'waiting_approval', 'waiting_input'])

function latestTaskMap(tasks: readonly TeamTaskRow[]): Map<string, TeamTaskRow> {
  const latest = new Map<string, TeamTaskRow>()
  for (const task of tasks) {
    const known = latest.get(task.childId)
    if (!known || compareTeamTaskRecency(task, known) <= 0) latest.set(task.childId, task)
  }
  return latest
}

/** True when a team snapshot has live running/thinking/waiting work or an unacknowledged delivered result. */
export function isSnapshotLiveActive(snapshot: TeamSnapshot): boolean {
  const latest = latestTaskMap(snapshot.tasks)
  return snapshot.agents.some(agent =>
    LIVE_AGENT_STATUSES.has(agent.status) ||
    (agent.role !== 'lead' && agent.status === 'done' && latest.get(agent.id)?.delivery === 'delivered'),
  )
}

export interface BoardLiveEntry {
  session: SessionInfo
  snapshot: TeamSnapshot
  title: string
  project: string | null
  isLive: boolean
  needsYou: number
  working: number
  leadActive: boolean
  totalWorkers: number
  updatedAt: number
}

export interface BoardLiveResult {
  entries: BoardLiveEntry[]
  allSessions: BoardLiveEntry[]
  slotOrder: string[]
  isFallbackIdle: boolean
  liveCount: number
  linkedCount: number
  totalWorkingAgents: number
  totalNeedsYou: number
}

/** Selects active sessions for Board Live mode, preserving spatial slot order and grouping same-project sessions. */
export function resolveBoardLiveSessions(
  sessions: readonly SessionInfo[],
  teamSnapshots: Record<string, TeamSnapshot>,
  prevSlotOrder: readonly string[] = [],
): BoardLiveResult {
  const mapped: BoardLiveEntry[] = []
  for (const session of sessions) {
    const snapshot = teamSnapshots[session.id]
    if (!snapshot) continue
    const latest = latestTaskMap(snapshot.tasks)
    const lead = snapshot.agents.find(a => a.role === 'lead' || !a.parentId) ?? snapshot.agents[0]
    let needsYou = 0
    let working = 0
    for (const agent of snapshot.agents) {
      if (agent.status === 'waiting_approval' || agent.status === 'waiting_input') needsYou++
      if (lead && agent.id === lead.id) continue
      const returning = agent.status === 'done' && latest.get(agent.id)?.delivery === 'delivered'
      if (agent.status === 'running' || agent.status === 'thinking' || agent.status === 'background' || returning) {
        working++
      }
    }
    const leadActive = Boolean(lead && LIVE_AGENT_STATUSES.has(lead.status))
    const isLive = isSnapshotLiveActive(snapshot)
    const totalWorkers = Math.max(0, snapshot.agents.length - (lead ? 1 : 0))
    const updatedAt = snapshot.updatedAt ?? session.lastActivityTime ?? 0
    mapped.push({
      session,
      snapshot,
      title: snapshot.title || teamTitle(session.label),
      project: snapshot.project?.trim() || null,
      isLive,
      needsYou,
      working,
      leadActive,
      totalWorkers,
      updatedAt,
    })
  }

  const allSessions = [...mapped].sort((a, b) => {
    const waitDiff = Number(b.needsYou > 0) - Number(a.needsYou > 0)
    if (waitDiff !== 0) return waitDiff
    const activeDiff = Number(b.isLive) - Number(a.isLive)
    if (activeDiff !== 0) return activeDiff
    return b.updatedAt - a.updatedAt
  })

  const directActive = mapped.filter(entry => entry.isLive)
  const linkedPartners = new Set<string>()
  for (const act of directActive) {
    for (const link of act.snapshot.crossLinks ?? []) {
      if (link.fromSessionId === act.session.id) linkedPartners.add(link.toSessionId)
      if (link.toSessionId === act.session.id && link.kind !== 'read') linkedPartners.add(link.fromSessionId)
    }
  }
  const active = mapped.filter(entry => entry.isLive || linkedPartners.has(entry.session.id))
  let ordered: BoardLiveEntry[]
  if (prevSlotOrder.length > 0 && active.length > 0) {
    const byId = new Map(active.map(entry => [entry.session.id, entry]))
    ordered = []
    for (const id of prevSlotOrder) {
      const existing = byId.get(id)
      if (existing) {
        ordered.push(existing)
        byId.delete(id)
      }
    }
    const additions = [...byId.values()].sort((a, b) =>
      (a.project ?? '').localeCompare(b.project ?? '') ||
      a.session.startTime - b.session.startTime ||
      a.session.id.localeCompare(b.session.id),
    )
    for (const add of additions) {
      let insertAt = -1
      for (let i = ordered.length - 1; i >= 0; i--) {
        if (sameRealProject(ordered[i].project, add.project)) {
          insertAt = i + 1
          break
        }
      }
      if (insertAt >= 0) ordered.splice(insertAt, 0, add)
      else ordered.push(add)
    }
  } else {
    const groupKey = (entry: BoardLiveEntry) => {
      const p = entry.project?.trim() ?? ''
      return p && p.toLowerCase() !== 'no project' ? `proj:${p}` : `solo:${entry.session.id}`
    }
    const groups = new Map<string, BoardLiveEntry[]>()
    for (const entry of active) {
      const key = groupKey(entry)
      const list = groups.get(key)
      if (list) list.push(entry)
      else groups.set(key, [entry])
    }
    const sortedGroups = [...groups.values()].map(list =>
      list.sort((a, b) => a.session.startTime - b.session.startTime || a.session.id.localeCompare(b.session.id)),
    )
    sortedGroups.sort((a, b) => a[0].session.startTime - b[0].session.startTime || a[0].session.id.localeCompare(b[0].session.id))
    ordered = sortedGroups.flat()
  }

  const isFallbackIdle = ordered.length === 0
  const entries = ordered
  const linkedCount = isFallbackIdle ? 0 : entries.filter(entry => !entry.isLive).length

  const totalWorkingAgents = directActive.reduce((sum, entry) => sum + entry.working + (entry.leadActive ? 1 : 0), 0)
  const totalNeedsYou = directActive.reduce((sum, entry) => sum + entry.needsYou, 0)
  return {
    entries,
    allSessions,
    slotOrder: isFallbackIdle ? [] : entries.map(entry => entry.session.id),
    isFallbackIdle,
    liveCount: directActive.length,
    linkedCount,
    totalWorkingAgents,
    totalNeedsYou,
  }
}

function describeTeamRelay(snapshot: TeamSnapshot, teamSnapshots: Record<string, TeamSnapshot>): { label: string; title: string } | null {
  const links = snapshot.crossLinks ?? []
  if (!links.length) return null
  const first = links[0]
  const outgoing = first.fromSessionId === snapshot.sessionId
  const partnerSessionId = outgoing ? first.toSessionId : first.fromSessionId
  const partnerSnap = teamSnapshots[partnerSessionId]
  const partnerTeam = partnerSnap?.title || teamTitle(partnerSessionId)
  const rawAgentName = outgoing
    ? partnerSnap?.agents.find(a => a.id === first.toAgentId)?.name
    : snapshot.agents.find(a => a.id === first.toAgentId)?.name
  const shortAgentName = rawAgentName ? rawAgentName.split(':')[0].trim().slice(0, 18) : ''
  const label = links.length === 1
    ? (shortAgentName ? `⇄ ${shortAgentName}` : '⇄ Relay')
    : `⇄ ${links.length} relays`
  const title = links.map(link => {
    const out = link.fromSessionId === snapshot.sessionId
    const otherSid = out ? link.toSessionId : link.fromSessionId
    const otherSnap = teamSnapshots[otherSid]
    const otherName = otherSnap?.title || teamTitle(otherSid)
    const targetName = (out ? otherSnap : snapshot)?.agents.find(a => a.id === link.toAgentId)?.name ?? link.toAgentId
    return out ? `${link.kind} → ${targetName} (${otherName})` : `${link.kind} ${targetName} ← ${otherName}`
  }).join(' · ')
  return { label: label || `⇄ ${partnerTeam}`, title }
}

interface LiveBoardTeamSectionProps {
  entry: BoardLiveEntry
  mission: MissionView
  selectedAgentId: string | null
  live: boolean
  motion: AnimationMode
  visible: boolean
  collapsed: boolean
  teamSnapshots: Record<string, TeamSnapshot>
  atlas: CanvasImageSource | null
  identitySlots: ReadonlyMap<string, number>
  DesktopGraph: typeof DesktopMissionTree | typeof DesktopMissionDag
  onSelectInSession: (sessionId: string, agentId: string | null) => void
  onFocusSession: (sessionId: string) => void
  onToggleCollapse: (sessionId: string) => void
  showHeader: boolean
}

const LiveBoardTeamSection = memo(function LiveBoardTeamSection({
  entry,
  mission,
  selectedAgentId,
  live,
  motion,
  visible,
  collapsed,
  teamSnapshots,
  atlas,
  identitySlots,
  DesktopGraph,
  onSelectInSession,
  onFocusSession,
  onToggleCollapse,
  showHeader,
}: LiveBoardTeamSectionProps) {
  const onSelect = useCallback(
    (id: string | null) => onSelectInSession(entry.session.id, id),
    [entry.session.id, onSelectInSession],
  )
  const appearanceFor = useCallback(
    (id: string) => {
      const slot = identitySlots.get(officeKey(entry.session.id, id))
      return slot === undefined ? undefined : officeAppearance(slot)
    },
    [identitySlots, entry.session.id],
  )
  const realProject = entry.project && entry.project.toLowerCase() !== 'no project' ? entry.project : null
  const activeAgents = entry.working + (entry.leadActive ? 1 : 0)
  const metaParts: string[] = []
  if (entry.needsYou > 0) metaParts.push(`${entry.needsYou} needs you`)
  else if (activeAgents > 0) metaParts.push(`${activeAgents} active`)
  else metaParts.push(entry.totalWorkers > 0 ? `${entry.totalWorkers} settled` : 'idle')
  const tone = entry.needsYou > 0 ? 'waiting' : entry.isLive ? 'working' : 'idle'
  const relay = describeTeamRelay(entry.snapshot, teamSnapshots)

  return (
    <article className="af-board-live-team" data-flow-session={entry.session.id} data-live-team={entry.isLive || undefined} data-collapsed={collapsed || undefined}>
      {showHeader && (
        <header className="af-board-team-head">
          <button
            type="button"
            className="af-board-team-toggle"
            aria-expanded={!collapsed}
            aria-label={collapsed ? `Expand ${entry.title}` : `Collapse ${entry.title}`}
            title={collapsed ? `Expand ${entry.title}` : `Collapse ${entry.title}`}
            onClick={() => onToggleCollapse(entry.session.id)}
          >
            {collapsed ? '▸' : '▾'}
          </button>
          <span className="af-board-team-dot" data-tone={tone} aria-hidden="true" />
          {realProject && <span className="af-board-team-project">{realProject}</span>}
          <span className="af-board-team-title" title={entry.title}>{entry.title}</span>
          {relay && <span className="af-board-relay-badge" title={relay.title}>{relay.label}</span>}
          <span className="af-board-team-meta">{metaParts.join(' · ')}</span>
          <button type="button" className="af-board-team-focus" onClick={() => onFocusSession(entry.session.id)} title={`Focus ${entry.title}`}>
            Focus
          </button>
        </header>
      )}
      {!collapsed && (
        <DesktopGraph
          embedded
          hideAlert
          mission={mission}
          selected={selectedAgentId}
          live={live}
          motion={motion}
          visible={visible}
          atlas={atlas}
          onSelect={onSelect}
          appearanceFor={appearanceFor}
        />
      )}
    </article>
  )
})

export function TeamWorkspace({ widget, sessions, selectedSessionId, onSelectSession, teamSnapshots, health, transport, animationMode, visible = true, scope, onScope, pane, onPane, liveViewMode, onLiveViewModeChange, focusRequest, viewerControls, renderGraph, promptBar }: TeamWorkspaceProps) {
  const now = useClock(workspaceClockIntervalMs(pane, visible))
  const snapshot = selectedSessionId ? teamSnapshots[selectedSessionId] ?? null : null
  const connection = connectionView(transport, health, now)
  const live = connection.live
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set())
  const view = useMemo(() => snapshot ? buildTeamView(snapshot, scope, dismissed) : null, [snapshot, scope, dismissed])
  const guides = useMemo(() => view ? treeGuides(view.rows.map(row => rowDepth(row, widget))) : [], [view, widget])
  // The graph shows the same agents as the board, so a scope rule holds in both views.
  const hiddenIds = useMemo<ReadonlySet<string>>(() => {
    if (!snapshot || !view) return new Set()
    const shown = new Set(view.rows.map(row => row.agent.id))
    return new Set(snapshot.agents.filter(agent => !shown.has(agent.id)).map(agent => agent.id))
  }, [snapshot, view])
  // Settled sub-teams fold into their sub-lead; selecting a folded sub-lead unfolds it.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())

  // Selection and reading position belong to each team, and survive poll refreshes.
  const selections = useRef(new Map<string, string | null>())
  const scrolls = useRef(new Map<string, number>())
  const list = useRef<HTMLDivElement>(null)
  const workspaceOptions = useRef<HTMLDetailsElement>(null)
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null)
  const [officeSelection, setOfficeSelection] = useState<{ sessionId: string; agentId: string } | null>(null)
  const [localBoardViewMode, setLocalBoardViewMode] = useState<LiveViewMode>('live')
  const boardViewMode = liveViewMode ?? localBoardViewMode
  const setBoardViewMode = useCallback((next: LiveViewMode) => {
    setLocalBoardViewMode(next)
    onLiveViewModeChange?.(next)
  }, [onLiveViewModeChange])
  const [boardMenuOpen, setBoardMenuOpen] = useState(false)
  const [boardLiveSelection, setBoardLiveSelection] = useState<{ sessionId: string; agentId: string } | null>(null)
  const [liveExpanded, setLiveExpanded] = useState<Set<string>>(() => new Set())
  const [collapsedLiveSessions, setCollapsedLiveSessions] = useState<Set<string>>(() => new Set())
  const boardSlotOrderRef = useRef<string[]>([])
  const liveBoardScrollRef = useRef<HTMLElement>(null)
  const toggleLiveCollapsed = useCallback((sessionId: string) => {
    setCollapsedLiveSessions(previous => {
      const next = new Set(previous)
      if (next.has(sessionId)) next.delete(sessionId)
      else next.add(sessionId)
      return next
    })
  }, [])
  const closeBoardMenu = useCallback(() => setBoardMenuOpen(false), [])
  const boardHudRef = useDismissOnOutside(boardMenuOpen, closeBoardMenu)
  const [focusRevealTick, setFocusRevealTick] = useState(0)
  const teamSnapshotsRef = useRef(teamSnapshots)
  teamSnapshotsRef.current = teamSnapshots
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return
      const data = event.data as { type?: unknown; sessionId?: unknown; agentId?: unknown } | null
      if (data?.type !== 'desktop:focus-agent' || typeof data.sessionId !== 'string' || typeof data.agentId !== 'string' || !data.sessionId || !data.agentId) return
      selections.current.set(data.sessionId, data.agentId)
      onSelectSession(data.sessionId)
      setSelectedAgentId(data.agentId)
      setBoardLiveSelection({ sessionId: data.sessionId, agentId: data.agentId })
      const focusedSnap = teamSnapshotsRef.current[data.sessionId]
      if (focusedSnap && !isSnapshotLiveActive(focusedSnap)) setBoardViewMode('focus')
      setOfficeSelection({ sessionId: data.sessionId, agentId: data.agentId })
      setFocusRevealTick(tick => tick + 1)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [onSelectSession, setBoardViewMode])
  const [officeComposerOpen, setOfficeComposerOpen] = useState(false)
  const office = pane === 'office'
  const officeSnapshots = useMemo(() => sessions.flatMap(session => teamSnapshots[session.id] ? [teamSnapshots[session.id]] : []), [sessions, teamSnapshots])
  const desktopPortraits=isDesktopAvatarHost()
  const identitySlots=useOfficeIdentities(officeSnapshots,desktopPortraits)
  const avatarArt=useOfficeAvatarArt(!office)
  const portraitFor=(sessionId:string,agentId:string):AgentPortraitArt|undefined=>{
    const slot=identitySlots.get(officeKey(sessionId,agentId))
    return avatarArt&&slot!==undefined?{atlas:avatarArt,slot}:undefined
  }
  const boardLive = useMemo(
    () => resolveBoardLiveSessions(sessions, teamSnapshots, boardSlotOrderRef.current),
    [sessions, teamSnapshots],
  )
  boardSlotOrderRef.current = boardLive.slotOrder
  const hasMultipleBoardSessions = boardLive.allSessions.length > 1
  const boardLiveActive = pane === 'board' && boardViewMode === 'live' && hasMultipleBoardSessions
  useEffect(() => {
    if (!focusRequest?.tick) return
    selections.current.set(focusRequest.sessionId, focusRequest.agentId)
    setSelectedAgentId(focusRequest.agentId)
    setBoardLiveSelection(focusRequest.agentId ? { sessionId: focusRequest.sessionId, agentId: focusRequest.agentId } : null)
    setCollapsedLiveSessions(previous => {
      if (!previous.has(focusRequest.sessionId)) return previous
      const next = new Set(previous)
      next.delete(focusRequest.sessionId)
      return next
    })
    const targetSnap = teamSnapshotsRef.current[focusRequest.sessionId]
    const inLive = boardLive.entries.some(entry => entry.session.id === focusRequest.sessionId)
    if (targetSnap && !isSnapshotLiveActive(targetSnap) && !inLive) setBoardViewMode('focus')
    // React only when Graph -> Board jump trigger increments
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest?.tick])
  const liveEntriesData = useMemo(() => {
    if (!boardLiveActive) return []
    return boardLive.entries.map(entry => {
      const snap = entry.snapshot
      const teamView = buildTeamView(snap, scope, dismissed)
      const shown = new Set(teamView.rows.map(row => row.agent.id))
      const visible = new Set(snap.agents.filter(agent => shown.has(agent.id)).map(agent => agent.id))
      const open = new Set<string>()
      const prefix = `${snap.sessionId}\0`
      for (const key of liveExpanded) {
        if (key.startsWith(prefix)) open.add(key.slice(prefix.length))
      }
      const activeId = boardLiveSelection?.sessionId === snap.sessionId ? boardLiveSelection.agentId : null
      const parents = new Map(snap.agents.map(agent => [agent.id, agent.parentId]))
      for (let id = activeId ? parents.get(activeId) : null; id && !open.has(id); id = parents.get(id)) open.add(id)
      const teamMission = buildMissionView(snap, visible, open)
      return { entry, teamView, mission: teamMission }
    })
  }, [boardLiveActive, boardLive.entries, scope, dismissed, liveExpanded, boardLiveSelection])
  const liveEntriesRef = useRef(liveEntriesData)
  liveEntriesRef.current = liveEntriesData
  const unifiedAttention = useMemo(() => {
    if (!boardLiveActive) return null
    let fallback: { sessionId: string; teamTitle: string; node: MissionNode } | null = null
    for (const item of liveEntriesData) {
      if (!item.mission) continue
      const node = findAttention(item.mission)
      if (!node) continue
      if (node.attention === 'waiting') return { sessionId: item.entry.session.id, teamTitle: item.entry.title, node }
      fallback ??= { sessionId: item.entry.session.id, teamTitle: item.entry.title, node }
    }
    return fallback
  }, [boardLiveActive, liveEntriesData])
  const browserLiveAttention = useMemo<AttentionItem[]>(() => {
    if (desktopPortraits || !boardLiveActive) return []
    const out: AttentionItem[] = []
    for (const item of liveEntriesData) {
      for (const att of item.teamView.attention) {
        out.push({
          ...att,
          id: `${item.entry.session.id}:${att.id}`,
          agentId: `${item.entry.session.id}\0${att.agentId}`,
          title: `${item.entry.title} · ${att.title}`,
        })
      }
    }
    return out
  }, [desktopPortraits, boardLiveActive, liveEntriesData])
  const mission = useMemo(() => {
    if (!snapshot) return undefined
    const visible = new Set(snapshot.agents.filter(agent => !hiddenIds.has(agent.id)).map(agent => agent.id))
    // Never fold away the selected agent: its sub-teams stay open.
    const open = new Set(expanded)
    const parents = new Map(snapshot.agents.map(agent => [agent.id, agent.parentId]))
    for (let id = selectedAgentId ? parents.get(selectedAgentId) : null; id && !open.has(id); id = parents.get(id)) open.add(id)
    // The Graph keeps results the lead has not read yet; the desktop Board keeps its own scope rule.
    return (pane === 'graph' ? buildGraphView(snapshot, scope, open) : buildMissionView(snapshot, visible, open)) ?? undefined
  }, [snapshot, hiddenIds, expanded, selectedAgentId, pane, scope])
  const select = (id: string | null) => {
    if (id && mission?.nodes.get(id)?.collapsed) setExpanded(previous => new Set(previous).add(id))
    setSelectedAgentId(id)
    if (selectedSessionId) selections.current.set(selectedSessionId, id)
  }
  const selectInLiveSession = useCallback((sessionId: string, agentId: string | null) => {
    if (agentId) {
      const item = liveEntriesRef.current.find(entry => entry.entry.session.id === sessionId)
      if (item?.mission?.nodes.get(agentId)?.collapsed) {
        setLiveExpanded(previous => new Set(previous).add(`${sessionId}\0${agentId}`))
      }
      if (teamSnapshotsRef.current[sessionId]) selections.current.set(sessionId, agentId)
    }
    setBoardLiveSelection(agentId ? { sessionId, agentId } : null)
  }, [])
  const focusBoardSession = useCallback((sessionId: string) => {
    onSelectSession(sessionId)
    setBoardViewMode('focus')
    setBoardMenuOpen(false)
  }, [onSelectSession, setBoardViewMode])
  const switchToLive = () => {
    if (selectedSessionId && selectedAgentId && teamSnapshots[selectedSessionId] && isSnapshotLiveActive(teamSnapshots[selectedSessionId])) {
      setBoardLiveSelection({ sessionId: selectedSessionId, agentId: selectedAgentId })
    }
    setBoardViewMode('live')
    setBoardMenuOpen(false)
  }
  const switchToFocus = () => {
    if (boardLiveSelection) {
      selections.current.set(boardLiveSelection.sessionId, boardLiveSelection.agentId)
      if (boardLiveSelection.sessionId !== selectedSessionId) onSelectSession(boardLiveSelection.sessionId)
      setSelectedAgentId(boardLiveSelection.agentId)
    }
    setBoardViewMode('focus')
    setBoardMenuOpen(false)
  }
  const jumpLiveAttention = (target: { sessionId: string; node: MissionNode }) => {
    selectInLiveSession(target.sessionId, target.node.id)
    setCollapsedLiveSessions(previous => {
      if (!previous.has(target.sessionId)) return previous
      const next = new Set(previous)
      next.delete(target.sessionId)
      return next
    })
    const scrollTarget = () => {
      const container = liveBoardScrollRef.current
      if (!container) return
      const esc = (v: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : v.replace(/["\\]/g, '\\$&'))
      const el = container.querySelector<HTMLElement>(
        `[data-flow-session="${esc(target.sessionId)}"] [data-flow-node="${esc(target.node.id)}"]`,
      )
      el?.scrollIntoView({ behavior: prefersSmoothScroll(animationMode) ? 'smooth' : 'auto', block: 'center', inline: 'center' })
      el?.focus({ preventScroll: true })
    }
    if (collapsedLiveSessions.has(target.sessionId) && typeof requestAnimationFrame !== 'undefined') {
      requestAnimationFrame(() => requestAnimationFrame(scrollTarget))
    } else {
      scrollTarget()
    }
  }
  // Stable callbacks keep the memoized desktop graph from re-rendering on every clock tick.
  const selectRef = useRef(select)
  selectRef.current = select
  const graphSelect = useCallback((id: string | null) => selectRef.current(id), [])
  const graphSessionId = snapshot?.sessionId
  const graphAppearance = useCallback((id: string) => {
    const slot = graphSessionId === undefined ? undefined : identitySlots.get(officeKey(graphSessionId, id))
    return slot === undefined ? undefined : officeAppearance(slot)
  }, [identitySlots, graphSessionId])
  useLayoutEffect(() => {
    setExpanded(new Set())
    setSelectedAgentId(selectedSessionId ? selections.current.get(selectedSessionId) ?? null : null)
    if (list.current) list.current.scrollTop = selectedSessionId ? scrolls.current.get(selectedSessionId) ?? 0 : 0
  }, [selectedSessionId])
  const detailSnapshot = office
    ? (officeSelection ? teamSnapshots[officeSelection.sessionId] ?? null : null)
    : boardLiveActive
    ? (boardLiveSelection ? teamSnapshots[boardLiveSelection.sessionId] ?? null : null)
    : snapshot
  const detailAgentId = office
    ? officeSelection?.agentId ?? null
    : boardLiveActive
    ? boardLiveSelection?.agentId ?? null
    : selectedAgentId
  const selectedExists = Boolean(detailAgentId && detailSnapshot?.agents.some(agent => agent.id === detailAgentId))
  const dismiss = (id: string) => setDismissed(previous => new Set(previous).add(id))
  const statuses = office
    ? officeSnapshots.flatMap(team => team.agents.map(agent => agent.status))
    : boardLiveActive
    ? boardLive.entries.flatMap(entry => entry.snapshot.agents.map(agent => agent.status))
    : snapshot?.agents.map(agent => agent.status) ?? []
  const focusedBoardEntry = boardLive.allSessions.find(entry => entry.session.id === selectedSessionId) ?? boardLive.allSessions[0] ?? null
  const boardHudDotColor = boardViewMode === 'live'
    ? (boardLive.totalNeedsYou > 0 ? '#ffb338' : !boardLive.isFallbackIdle ? '#4fd1c5' : '#9b9380')
    : (focusedBoardEntry?.needsYou ? '#ffb338' : focusedBoardEntry?.isLive ? '#4fd1c5' : '#9b9380')
  const boardHudTitle = boardViewMode === 'live'
    ? (boardLive.isFallbackIdle ? 'Live · Standby' : `Live · ${boardLive.liveCount} Working`)
    : (focusedBoardEntry?.title ?? 'Select session')
  const boardHud = hasMultipleBoardSessions ? (
    <div className="af-board-hud" ref={boardHudRef}>
      <div className="af-board-head">
        <button
          type="button"
          className="af-board-session-trigger"
          aria-expanded={boardMenuOpen}
          aria-haspopup="listbox"
          title={boardHudTitle}
          onClick={() => setBoardMenuOpen(open => !open)}
        >
          <span className="af-board-dot" style={{ background: boardHudDotColor }} aria-hidden="true" />
          <span className="af-board-trigger-title">{boardHudTitle}</span>
          <span className="af-board-trigger-count">{boardLive.allSessions.length}</span>
          <span className="af-board-caret" aria-hidden="true">{boardMenuOpen ? '▴' : '▾'}</span>
        </button>
        <ul className="af-board-stats" aria-label="Board summary">
          {boardViewMode === 'live' ? (
            <>
              {boardLive.isFallbackIdle
                ? <li style={{ color: '#b5ad98' }}><i style={{ background: '#9b9380' }} /><span>all quiet · standby</span></li>
                : <li style={{ color: '#4fd1c5' }}><i style={{ background: '#4fd1c5' }} /><span>{boardLive.liveCount} {boardLive.liveCount === 1 ? 'team working' : 'teams working'}</span></li>}
              {boardLive.totalWorkingAgents > 0 && (
                <li style={{ color: '#eebd76' }}><i style={{ background: '#eebd76' }} /><span>{boardLive.totalWorkingAgents} active</span></li>
              )}
              {boardLive.totalNeedsYou > 0 && (
                <li style={{ color: '#ffb338' }}><i style={{ background: '#ffb338' }} /><span>{boardLive.totalNeedsYou} needs you</span></li>
              )}
              {!boardLive.isFallbackIdle && boardLive.linkedCount > 0 && (
                <li style={{ color: '#f7dca0' }}><i style={{ background: '#f7dca0' }} /><span>+{boardLive.linkedCount} linked</span></li>
              )}
            </>
          ) : focusedBoardEntry && (
            <>
              {(focusedBoardEntry.working + (focusedBoardEntry.leadActive ? 1 : 0)) > 0
                ? <li style={{ color: '#4fd1c5' }}><i style={{ background: '#4fd1c5' }} /><span>{focusedBoardEntry.working + (focusedBoardEntry.leadActive ? 1 : 0)} active</span></li>
                : <li style={{ color: '#b5ad98' }}><i style={{ background: '#9b9380' }} /><span>{focusedBoardEntry.totalWorkers > 0 ? `${focusedBoardEntry.totalWorkers} settled` : 'idle'}</span></li>}
              {focusedBoardEntry.needsYou > 0 && (
                <li style={{ color: '#ffb338' }}><i style={{ background: '#ffb338' }} /><span>{focusedBoardEntry.needsYou} needs you</span></li>
              )}
            </>
          )}
        </ul>
      </div>
      <div className="af-board-actions">
        <div className="af-board-view-switch" role="group" aria-label="Board view mode">
          <button
            type="button"
            aria-pressed={boardViewMode === 'live'}
            onClick={switchToLive}
            title="Show all currently working sessions in Board"
          >
            Live
          </button>
          <button
            type="button"
            aria-pressed={boardViewMode === 'focus'}
            onClick={switchToFocus}
            title="Focus a single selected session"
          >
            Focus
          </button>
        </div>
      </div>
      {boardMenuOpen && (
        <div className="af-board-dropdown" role="listbox" aria-label="Choose session">
          <button
            type="button"
            role="option"
            className="af-board-option"
            aria-selected={boardViewMode === 'live'}
            data-attention={boardLive.totalNeedsYou > 0 || undefined}
            onClick={switchToLive}
          >
            <span className="af-board-dot" style={{ background: boardLive.isFallbackIdle ? '#9b9380' : '#4fd1c5' }} aria-hidden="true" />
            <span className="af-board-option-title">Live · All Active Sessions</span>
            <span className="af-board-option-meta" style={{ color: !boardLive.isFallbackIdle ? '#4fd1c5' : undefined }}>
              {boardLive.isFallbackIdle
                ? 'standby'
                : `${boardLive.liveCount} working${boardLive.linkedCount > 0 ? ` · +${boardLive.linkedCount} linked` : ''}`}
            </span>
          </button>
          {boardLive.allSessions.map(entry => {
            const activeAgents = entry.working + (entry.leadActive ? 1 : 0)
            const dotCol = entry.needsYou > 0 ? '#ffb338' : entry.isLive ? '#4fd1c5' : '#9b9380'
            const metaText = entry.needsYou > 0
              ? `${entry.needsYou} needs you`
              : activeAgents > 0
              ? `${activeAgents} active`
              : entry.totalWorkers > 0
              ? `${entry.totalWorkers} settled`
              : 'idle'
            return (
              <button
                key={entry.session.id}
                type="button"
                role="option"
                className="af-board-option"
                aria-selected={boardViewMode === 'focus' && entry.session.id === selectedSessionId}
                data-attention={entry.needsYou > 0 || undefined}
                onClick={() => focusBoardSession(entry.session.id)}
              >
                <span className="af-board-dot" style={{ background: dotCol }} aria-hidden="true" />
                <span className="af-board-option-title">{entry.title}</span>
                <span className="af-board-option-meta" style={{ color: entry.needsYou > 0 ? '#ffb338' : entry.isLive ? '#4fd1c5' : undefined }}>
                  {metaText}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  ) : null
  const showGraph = pane === 'graph' && Boolean(snapshot)
  // The desktop graph is a vertical tree in a narrow area and a left-to-right DAG in a wide one.
  const [graphArea, wideGraph] = useWideGraph()
  const DesktopGraph = wideGraph ? DesktopMissionDag : DesktopMissionTree
  const [attentionNotify, setAttentionNotify] = useState(readAttentionNotifyEnabled)
  const toggleAttentionNotify = () => {
    setAttentionNotify(previous => {
      const next = !previous
      writeAttentionNotifyEnabled(next)
      return next
    })
  }
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === ATTENTION_NOTIFY_STORAGE_KEY) {
        setAttentionNotify(readAttentionNotifyEnabled())
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])
  const attentionTracker = useRef(createAttentionTracker())
  const [attentionCueTick, setAttentionCueTick] = useState(0)
  useEffect(() => {
    const alerts = collectAttentionAlerts(attentionTracker.current, officeSnapshots, live, Date.now())
    if (!attentionNotify || !alerts.length) return
    setAttentionCueTick(tick => tick + 1)
    const notice = formatAttentionNotification(alerts)
    if (notice && canNotifyDesktop()) void notifyDesktop(notice)
  }, [officeSnapshots, live, attentionNotify])

  return (
    <div className="jv-root" data-widget={widget} data-motion={animationMode} data-live={live}>
      <div className="jv-backdrop" aria-hidden="true" />
      {desktopPortraits ? (
        <header className="jv-bar af-desktop-workspace-bar">
          <DesktopViews pane={pane} onPane={onPane} />
          {office&&promptBar&&<button className="af-office-compose" type="button" aria-expanded={officeComposerOpen}
            aria-controls="af-office-composer" onClick={()=>setOfficeComposerOpen(previous=>!previous)}>Message</button>}
          <details ref={workspaceOptions} className="af-desktop-workspace-options" onKeyDown={event => {
            if (event.key !== 'Escape' || !event.currentTarget.open) return
            event.currentTarget.open = false
            event.currentTarget.querySelector('summary')?.focus()
          }}>
            <summary aria-label="Workspace tools" title="Team, history, and viewer settings"><FlowIcon name="settings" size={16} /><span>Workspace</span></summary>
            <div className="af-desktop-workspace-popover">
              {office ? <strong>Agent Office · {officeSnapshots.length} teams</strong>
                : <TeamPicker sessions={sessions} selectedSessionId={selectedSessionId} onSelect={onSelectSession} snapshots={teamSnapshots} compact={widget} />}
              {!office && view && <Pipeline view={view} compact={widget} />}
              {!office && <Segmented label="Which agents to show" value={scope} onChange={onScope} options={[
                { value: 'active', label: 'Active team' },
                { value: 'session', label: 'Whole session' },
              ]} />}
              <div className="af-desktop-workspace-actions">
                {canNotifyDesktop() && (
                  <button
                    type="button"
                    className="af-desktop-alert-toggle"
                    aria-pressed={attentionNotify}
                    title={attentionNotify ? 'Desktop & Office waiting alerts on' : 'Waiting alerts off'}
                    onClick={toggleAttentionNotify}
                  >
                    {attentionNotify ? 'Alerts: On' : 'Alerts: Off'}
                  </button>
                )}
                {!office && <Legend />}
                {viewerControls}
              </div>
              {!office && <ConnectionPill connection={connection} health={health} now={now} compact={widget} />}
              {!office && view && <AttentionPanel items={view.attention} onOpen={id => {
                select(id)
                if (snapshot) setBoardLiveSelection({ sessionId: snapshot.sessionId, agentId: id })
                if (workspaceOptions.current) workspaceOptions.current.open = false
              }} onDismiss={dismiss} limit={widget ? 1 : 3} />}
            </div>
          </details>
        </header>
      ) : (
      <header className={office ? "jv-bar of-header" : "jv-bar"}>
        {!office && <span className="jv-header-sweep" aria-hidden="true" />}
        {!office && <TeamReactor statuses={statuses} active={office ? statuses.filter(status => ['running', 'thinking', 'background', 'waiting_approval', 'waiting_input'].includes(status)).length : boardLiveActive ? boardLive.totalWorkingAgents + boardLive.totalNeedsYou : view?.counts.active ?? 0} live={live} size={widget ? 46 : 76} />}
        <div className="jv-bar-main">
          <div className="jv-bar-row">
            {office ? <div className="jv-picker"><span className="jv-picker-title">Agent Office · {officeSnapshots.length} teams</span></div> : <TeamPicker sessions={sessions} selectedSessionId={selectedSessionId} onSelect={onSelectSession} snapshots={teamSnapshots} compact={widget} />}
            {widget && !office && <Legend />}
          </div>
          {!office && view && <Pipeline view={view} compact={widget} />}
          {widget && <Segmented label="View" value={pane} onChange={onPane} options={[{ value: 'board', label: 'Board' }, { value: 'graph', label: 'Graph' }, { value: 'office', label: 'Office' }]} />}
        </div>
        {!widget && (
          <div className="jv-bar-tools">
            <div className="jv-bar-row jv-end">
              {!office && <Segmented label="Which agents to show" value={scope} onChange={onScope} options={[
                { value: 'active', label: office ? 'Current work' : 'Active team', title: 'Current work and results not yet sent' },
                { value: 'session', label: office ? 'All history' : 'Whole session', title: office ? 'Include finished agents across loaded teams' : 'Every agent in this team, including finished work' },
              ]} />}
              <Segmented label="View" value={pane} onChange={onPane} options={[{ value: 'board', label: 'Board' }, { value: 'graph', label: 'Graph' }, { value: 'office', label: 'Office' }]} />
              {!office && <Legend />}
              {viewerControls}
            </div>
            {!office && <ConnectionPill connection={connection} health={health} now={now} compact={false} />}
          </div>
        )}
      </header>
      )}

      {!office && connection.tone !== 'ok' && <div className="jv-banner" data-tone={connection.tone} role="status">
        <strong>{connection.label}</strong> {connection.detail}{snapshot && connection.tone === 'down' ? ' Showing the last known team.' : ''}
      </div>}

      {!desktopPortraits && !office && (boardLiveActive
        ? <AttentionPanel items={browserLiveAttention} onOpen={compound => {
          const splitAt = compound.indexOf('\0')
          if (splitAt > 0) selectInLiveSession(compound.slice(0, splitAt), compound.slice(splitAt + 1))
        }} onDismiss={dismiss} limit={widget ? 1 : 3} />
        : view && <AttentionPanel items={view.attention} onOpen={select} onDismiss={dismiss} limit={widget ? 1 : 3} />)}

      <main className="jv-main" data-detail={selectedExists&&!office} ref={graphArea}>
        {office ? <OfficeView snapshots={officeSnapshots} scope={scope} identitySlots={desktopPortraits?identitySlots:undefined} selectedKey={officeSelection ? officeKey(officeSelection.sessionId, officeSelection.agentId) : null}
          onSelect={(sessionId, agentId) => setOfficeSelection(previous => previous?.sessionId === sessionId && previous.agentId === agentId ? null : { sessionId, agentId })}
          onOpenTeam={(sessionId, agentId) => { selections.current.set(sessionId, agentId); setSelectedAgentId(agentId); setBoardViewMode('focus'); onSelectSession(sessionId); onPane('board') }}
          live={live} connection={connection} visible={visible} animationMode={animationMode} now={now}
          attentionCueTick={attentionCueTick} attentionNotify={attentionNotify} onToggleAttentionNotify={toggleAttentionNotify} focusRevealTick={focusRevealTick} /> : showGraph ? <div className="jv-graph">{renderGraph(selectedAgentId, select, hiddenIds, mission, live)}</div>
          : desktopPortraits && (boardLiveActive || mission) ? (
          // Desktop Board: either all active sessions stacked live, or the focused session's delegation flow.
          <div className="jv-graph af-desktop-board-flow">
            {boardHud}
            {boardLiveActive ? (
              <section
                className={`af-flow-scroll af-board-live-scroll${wideGraph ? ' af-dag af-board-live-dag' : ''}`}
                ref={liveBoardScrollRef}
                aria-label="Team relationships"
                tabIndex={0}
                data-animate={live && animationMode !== 'off'}
                data-paused={!visible || undefined}
              >
                {unifiedAttention && (
                  <div className="af-flow-alert" data-tone={unifiedAttention.node.attention} role="status">
                    <span className="af-flow-alert-msg">
                      <span className="af-flow-alert-badge" aria-hidden="true">!</span>
                      <span className="af-flow-alert-text">
                        <strong>{unifiedAttention.node.name}</strong> · {unifiedAttention.node.attention === 'waiting' ? humanStatus(unifiedAttention.node.statusLine) : 'Failed'}
                        {liveEntriesData.length > 1 && <span className="af-board-alert-team"> ({unifiedAttention.teamTitle})</span>}
                      </span>
                    </span>
                    <button type="button" className="af-flow-jump" onClick={() => jumpLiveAttention(unifiedAttention)}>Jump</button>
                  </div>
                )}
                <div className="af-board-live-stack">
                  {boardLive.isFallbackIdle ? (
                    <BoardStandbyCard
                      idleCount={boardLive.allSessions.length}
                      onOpenLatest={boardLive.allSessions[0] ? () => focusBoardSession(boardLive.allSessions[0].session.id) : undefined}
                    />
                  ) : (
                    liveEntriesData.map(({ entry, mission: itemMission }) => itemMission && (
                      <LiveBoardTeamSection
                        key={entry.session.id}
                        entry={entry}
                        mission={itemMission}
                        selectedAgentId={boardLiveSelection?.sessionId === entry.session.id ? boardLiveSelection.agentId : null}
                        live={live}
                        motion={animationMode}
                        visible={visible}
                        collapsed={collapsedLiveSessions.has(entry.session.id)}
                        teamSnapshots={teamSnapshots}
                        atlas={avatarArt}
                        identitySlots={identitySlots}
                        DesktopGraph={DesktopGraph}
                        onSelectInSession={selectInLiveSession}
                        onFocusSession={focusBoardSession}
                        onToggleCollapse={toggleLiveCollapsed}
                        showHeader={hasMultipleBoardSessions}
                      />
                    ))
                  )}
                </div>
              </section>
            ) : (
              <DesktopGraph mission={mission!} selected={selectedAgentId} live={live} motion={animationMode} visible={visible} atlas={avatarArt} onSelect={graphSelect} appearanceFor={graphAppearance}/>
            )}
          </div>
        ) : (
          <div className="jv-board-shell">
            {boardHud}
            <div className="jv-board" ref={list} onScroll={event => { if (selectedSessionId) scrolls.current.set(selectedSessionId, event.currentTarget.scrollTop) }}>
              {boardLiveActive ? (
                boardLive.isFallbackIdle ? (
                  <BoardStandbyCard
                    idleCount={boardLive.allSessions.length}
                    onOpenLatest={boardLive.allSessions[0] ? () => focusBoardSession(boardLive.allSessions[0].session.id) : undefined}
                  />
                ) : (
                  liveEntriesData.map(({ entry, teamView }) => {
                  const teamGuides = treeGuides(teamView.rows.map(row => rowDepth(row, widget)))
                  const collapsed = collapsedLiveSessions.has(entry.session.id)
                  const relay = describeTeamRelay(entry.snapshot, teamSnapshots)
                  return (
                    <section key={entry.session.id} className="jv-live-team" data-flow-session={entry.session.id}>
                      <header className="jv-live-team-head">
                        <button
                          type="button"
                          className="af-board-team-toggle"
                          aria-expanded={!collapsed}
                          aria-label={collapsed ? `Expand ${entry.title}` : `Collapse ${entry.title}`}
                          onClick={() => toggleLiveCollapsed(entry.session.id)}
                        >
                          {collapsed ? '▸' : '▾'}
                        </button>
                        <span className="jv-dot" data-active={entry.isLive} aria-hidden="true" />
                        <strong>{entry.title}</strong>
                        {entry.project && entry.project.toLowerCase() !== 'no project' && <span className="jv-muted">{entry.project}</span>}
                        {relay && <span className="af-board-relay-badge" title={relay.title}>{relay.label}</span>}
                        <button type="button" className="af-board-team-focus" onClick={() => focusBoardSession(entry.session.id)}>Focus</button>
                      </header>
                      {!collapsed && (
                        <ol className="jv-tree" aria-label={`Team members: ${entry.title}`}>
                          {teamView.rows.map((row, index) => (
                            <AgentRowCard
                              key={row.agent.id}
                              row={row}
                              guides={teamGuides[index]}
                              selected={boardLiveSelection?.sessionId === entry.session.id && row.agent.id === boardLiveSelection.agentId}
                              live={live}
                              now={now}
                              compact={widget}
                              desktop={desktopPortraits}
                              portrait={portraitFor(entry.snapshot.sessionId, row.agent.id)}
                              onSelect={id => selectInLiveSession(entry.session.id, boardLiveSelection?.sessionId === entry.session.id && id === boardLiveSelection.agentId ? null : id)}
                            />
                          ))}
                        </ol>
                      )}
                    </section>
                  )
                })
                )
              ) : view ? (
                <>
                  <ol className="jv-tree" aria-label="Team members">
                    {view.rows.map((row, index) => <AgentRowCard key={row.agent.id} row={row} guides={guides[index]} selected={row.agent.id === selectedAgentId} live={live} now={now} compact={widget} desktop={desktopPortraits} portrait={portraitFor(snapshot!.sessionId,row.agent.id)} onSelect={id => select(id === selectedAgentId ? null : id)} />)}
                  </ol>
                  {scope === 'active' && view.hiddenFinished > 0 && (
                    <button className="jv-more" onClick={() => onScope('session')}>{view.hiddenFinished} finished hidden · Show whole session</button>
                  )}
                  {scope === 'session' && widget && <button className="jv-more" onClick={() => onScope('active')}>Show active team only</button>}
                </>
              ) : <EmptyState connection={connection} hasSessions={sessions.length > 0} />}
            </div>
          </div>
        )}
        {!office && selectedExists && detailSnapshot && <DetailPanel snapshot={detailSnapshot} agentId={detailAgentId!} live={live} now={now} portrait={portraitFor(detailSnapshot.sessionId,detailAgentId!)}
          teamSnapshots={teamSnapshots}
          onSelect={id => boardLiveActive ? selectInLiveSession(detailSnapshot.sessionId, id) : select(id)}
          onJumpRelay={(sid, aid) => {
            if (boardLiveActive && boardLive.entries.some(e => e.session.id === sid)) {
              selectInLiveSession(sid, aid)
              setCollapsedLiveSessions(previous => {
                if (!previous.has(sid)) return previous
                const next = new Set(previous)
                next.delete(sid)
                return next
              })
            } else {
              selections.current.set(sid, aid)
              setSelectedAgentId(aid)
              setBoardViewMode('focus')
              onSelectSession(sid)
            }
          }}
          onClose={() => boardLiveActive ? setBoardLiveSelection(null) : select(null)} />}
      </main>

      {desktopPortraits&&promptBar?<div id="af-office-composer" hidden={office&&!officeComposerOpen}>{promptBar}</div>:promptBar}
      {widget && <footer className="jv-foot"><ConnectionPill connection={connection} health={health} now={now} compact /></footer>}
    </div>
  )
}

function BoardStandbyCard({ idleCount, onOpenLatest }: { idleCount: number; onOpenLatest?: () => void }) {
  return (
    <div className="af-board-standby" role="status">
      <div className="af-board-standby-title">All quiet</div>
      <p className="af-board-standby-sub">
        No active teams ({idleCount} idle). Live teams appear here automatically.
      </p>
      {onOpenLatest && (
        <button type="button" className="af-board-standby-btn" onClick={onOpenLatest}>
          Open latest team
        </button>
      )}
    </div>
  )
}

function EmptyState({ connection, hasSessions }: { connection: ConnectionView; hasSessions: boolean }) {
  return (
    <div className="jv-empty">
      <TeamReactor statuses={[]} active={0} live={false} size={84} label="Teams" />
      {connection.tone === 'down' ? <><h2>T3 data is unavailable</h2><p>{connection.detail}</p></>
        : hasSessions ? <><h2>Loading team</h2><p>Waiting for the next read of T3 data.</p></>
        : <><h2>{allProjectsScope() ? 'No T3 teams yet' : 'No T3 teams in this folder'}</h2><p>{allProjectsScope() ? 'Teams appear here when any T3 project has threads.' : 'Teams appear here when a T3 project in this folder has threads.'} This view only reads T3 and never starts work.</p></>}
    </div>
  )
}

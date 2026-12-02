/**
 * Wording and state rules of the Mission Map "constellation": what each plate, tag and HUD pill says,
 * which agents a selection spotlights, and whether anything on screen needs to move.
 * Pure over MissionView; every statement comes from the T3 facts already in it.
 */
import { STAGE_TAG, type MissionLink, type MissionMoon, type MissionNode, type MissionStage, type MissionView } from './mission-model'
import type { AnimationMode } from './viewer-preferences'

export type Tone = MissionStage | 'idle'

export const TONE_COLORS: Record<Tone, string> = {
  working: '#5fe1ff', queued: '#dce9f7', sent: '#c7a6ff', received: '#3dff9a',
  waiting: '#ffb627', failed: '#ff5c7a', discarded: '#7d90a3', cancelled: '#7d90a3', unknown: '#6f8ca6', idle: '#6f8ca6',
}

export const isWaitingStatus = (status: MissionNode['status']) => status === 'waiting_approval' || status === 'waiting_input'
const isBusyStatus = (status: MissionNode['status']) => status === 'running' || status === 'thinking' || status === 'background'

/** The agent's own delivery stage: its inbound link, or its T3 status for the lead. */
export function nodeStage(node: Pick<MissionNode, 'status'>, inbound: MissionStage | undefined): Tone {
  if (inbound) return inbound
  if (isWaitingStatus(node.status)) return 'waiting'
  if (isBusyStatus(node.status)) return 'working'
  return node.status === 'failed' ? 'failed' : 'idle'
}

/** Core and plate colour. A sub-lead with somebody waiting below wears amber, so the path to the user reads in one colour. */
export function nodeTone(node: Pick<MissionNode, 'status' | 'role' | 'attention' | 'summary'>, stage: Tone): Tone {
  if (node.attention) return node.attention
  if (node.role === 'sublead' && node.summary.waiting) return 'waiting'
  return stage
}

export function linkTone(link: Pick<MissionLink, 'stage' | 'alert'>): MissionStage {
  return link.alert === 'waiting' ? 'waiting' : link.stage
}

export function linkTag(link: Pick<MissionLink, 'stage' | 'alert'>): string {
  const tag = STAGE_TAG[linkTone(link)]
  return tag.word + tag.rest
}

/** Work or a sent result is in flight on this link. A question for the user is a state, not traffic. */
export function linkFlows(link: Pick<MissionLink, 'stage' | 'alert'>): boolean {
  const tone = linkTone(link)
  return tone === 'working' || tone === 'sent'
}

export type TrackCell = 'off' | 'work' | 'need' | 'done' | 'sent' | 'ack' | 'fail' | 'stop'
/** Mini delivery bar: Work, Done, Sent, Acked. */
const TRACKS: Record<Tone, readonly TrackCell[]> = {
  working: ['work', 'off', 'off', 'off'],
  waiting: ['need', 'off', 'off', 'off'],
  queued: ['done', 'done', 'off', 'off'],
  sent: ['done', 'done', 'sent', 'off'],
  received: ['ack', 'ack', 'ack', 'ack'],
  failed: ['fail', 'fail', 'off', 'off'],
  discarded: ['done', 'done', 'stop', 'off'],
  cancelled: ['stop', 'off', 'off', 'off'],
  unknown: ['off', 'off', 'off', 'off'],
  idle: ['off', 'off', 'off', 'off'],
}
export const deliveryTrack = (stage: Tone) => TRACKS[stage]

const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`

/** Status line variants, longest first; the plate draws the first one that fits. */
export function plateStatus(node: MissionNode, stage: Tone, branches = 0): string[] {
  if (node.status === 'waiting_approval') {
    const kind = node.requestKind?.replace(/[_-]+/g, ' ').replace(/\s*(approval|request)$/i, '').trim()
    return kind ? [`! Needs approval · ${kind}`, '! Needs approval', '! Approve'] : ['! Needs approval', '! Approve']
  }
  if (node.status === 'waiting_input') return ['! Needs your answer', '! Needs answer', '! Answer']
  if (node.role === 'sublead' && node.summary.waiting) return [`› ${node.summary.waiting} waiting for you`, `! ${node.summary.waiting} waiting`]
  if (node.collapsed) return [`+${node.hiddenChildren} settled${stage === 'received' ? ' ✓' : ''}`, `+${node.hiddenChildren} settled`]
  if (node.role === 'sublead' && node.summary.failed && !isBusyStatus(node.status)) return [`✕ ${node.summary.failed} failed below`, `✕ ${node.summary.failed} failed`]
  switch (node.activity) {
    case 'compacting': return ['⟳ Compacting context', '⟳ Compacting']
    case 'edit': return ['</> Editing files', '</> Editing']
    case 'search': return ['⌕ Searching the web', '⌕ Searching']
    case 'delegate': return branches
      ? [`⑂ Delegating · ${plural(branches, 'branch', 'branches')}`, '⑂ Delegating']
      : ['⑂ Delegating']
    case 'thinking': return ['› Thinking']
    case 'command': return node.status === 'background'
      ? ['$ Background command', '$ Background']
      : ['$ Running a command', '$ Command']
    case 'tool': {
      const label = node.statusLine.replace(/^\$\s*/, '')
      return [`fn ${label.charAt(0).toUpperCase()}${label.slice(1)}`, 'fn Using a tool', 'fn Tool']
    }
  }
  switch (stage) {
    case 'queued': return ['done // not sent yet', 'done // queued']
    case 'sent': return ['sent // await ack', 'sent ↗']
    case 'received': return ['done // acked', 'ack ✓']
    case 'failed': return ['✕ Failed']
    case 'discarded': return ['done // discarded', 'discarded']
    case 'cancelled': return ['⊘ Cancelled']
    case 'idle': return ['› Idle']
    default: return [node.statusLine]
  }
}

/** `runtime::model · Nt`, then shorter forms. The core already shows the runtime's logo, so it goes first. */
export function plateMeta(node: Pick<MissionNode, 'modelLine' | 'runtime' | 'tools'>): string[] {
  const tools = node.tools ? ` · ${node.tools}t` : ''
  if (!node.modelLine) return [`// model unreported${tools}`, '// no model']
  const separator = node.modelLine.indexOf('::')
  const runtime = separator < 0 ? '' : node.modelLine.slice(0, separator)
  let model = separator < 0 ? node.modelLine : node.modelLine.slice(separator + 2)
  if (runtime && model.startsWith(`${runtime}-`)) model = model.slice(runtime.length + 1)
  const full = runtime ? `${runtime}::${model}` : model
  return [`${full}${tools}`, `${model}${tools}`, model]
}

export function satelliteText(node: Pick<MissionNode, 'status' | 'activity' | 'collapsed'>): string | null {
  if (node.status === 'waiting_approval') return '! approval'
  if (node.status === 'waiting_input') return '! answer'
  if (node.collapsed) return null
  switch (node.activity) {
    case 'command': return '$ command'
    case 'edit': return '</> edit'
    case 'search': return '⌕ search'
    case 'tool': return 'fn tool'
    case 'compacting': return '⟳ compact'
    default: return null
  }
}

/** What a satellite says when pointed at, since it has no plate. */
export function moonStatus(moon: Pick<MissionMoon, 'stage'>): string {
  switch (moon.stage) {
    case 'queued': return 'done // not sent yet'
    case 'sent': return 'sent // await ack'
    case 'received': return 'done // acked'
    case 'discarded': return 'done // discarded'
    case 'cancelled': return '⊘ cancelled'
    default: return '// no delivery record'
  }
}

/** Small state mark on a core's rim; null while the ring and status line already say it. */
export function coreBadge(stage: Tone, tone: Tone): string | null {
  if (tone === 'waiting') return '!'
  if (tone === 'failed') return '✕'
  return stage === 'received' ? '✓' : stage === 'sent' ? '↗' : stage === 'queued' ? '…' : null
}

/** Agents on the old map that the new one no longer has; none when it is another team altogether. */
export function departedAgents(before: Pick<MissionView, 'nodes'>, after: Pick<MissionView, 'nodes'>): Set<string> {
  const gone = new Set<string>()
  const lead = before.nodes.keys().next().value
  if (lead === undefined || !after.nodes.has(lead) || before.nodes.get(lead)!.name !== after.nodes.get(lead)!.name) return gone
  for (const id of before.nodes.keys()) if (!after.nodes.has(id)) gone.add(id)
  return gone
}

export interface HudPill { key: string; label: string; tone: Tone }
export interface MissionHud { title: string; pills: HudPill[]; needsYou: { id: string; name: string }[] }

export function missionHud(mission: MissionView): MissionHud {
  const needsYou: MissionHud['needsYou'] = []
  let lead: MissionNode | undefined
  for (const node of mission.nodes.values()) {
    if (node.role === 'lead') lead = node
    if (isWaitingStatus(node.status)) needsYou.push({ id: node.id, name: node.name })
  }
  const solo = mission.nodes.size === 1 && !mission.moons?.length
  const working = (mission.counts.working ?? 0) + (solo && lead && isBusyStatus(lead.status) ? 1 : 0)
  const pills: HudPill[] = []
  const add = (key: string, count: number, label: string, tone: Tone) => { if (count) pills.push({ key, label: `${count} ${label}`, tone }) }
  add('working', working, 'Working', 'working')
  add('waiting', needsYou.length, needsYou.length === 1 ? 'Needs you' : 'Need you', 'waiting')
  add('failed', mission.counts.failed ?? 0, 'Failed', 'failed')
  add('queued', mission.counts.queued ?? 0, 'Queued', 'queued')
  add('sent', mission.counts.sent ?? 0, 'Sent ↗', 'sent')
  add('received', mission.counts.received ?? 0, 'Acked ✓', 'received')
  if (mission.finishedHidden) pills.push({ key: 'finished', label: `${mission.finishedHidden} finished in orbit`, tone: 'idle' })
  else if (solo && !mission.moons?.length) pills.push({ key: 'solo', label: 'Solo lead · no subagents', tone: 'idle' })
  return { title: mission.title, pills, needsYou }
}

/** The selection's whole chain: every ancestor up to the lead and every descendant. Cycle-safe. */
export function spotlightSet(links: readonly Pick<MissionLink, 'from' | 'to'>[], selected: string | null): Set<string> {
  const chain = new Set<string>()
  if (!selected) return chain
  const parents = new Map(links.map(link => [link.to, link.from]))
  for (let id: string | undefined = selected; id && !chain.has(id); id = parents.get(id)) chain.add(id)
  const children = new Map<string, string[]>()
  for (const link of links) {
    const list = children.get(link.from)
    if (list) list.push(link.to)
    else children.set(link.from, [link.to])
  }
  const queue = [selected], seen = new Set(queue)
  while (queue.length) {
    for (const child of children.get(queue.pop()!) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      chain.add(child)
      queue.push(child)
    }
  }
  return chain
}

const CROWDED = 24

/**
 * Milliseconds between frames while a comet is travelling somewhere, or null when the render loop must
 * stop: hidden, disconnected, effects off, or nothing in flight. Full motion also sends a slow comet up
 * the path to somebody waiting, at half the frame rate; low motion draws a waiting-only team once.
 */
export function motionInterval(mission: Pick<MissionView, 'nodes' | 'links'>, options: { visible: boolean; live: boolean; mode: AnimationMode }): number | null {
  if (!options.visible || !options.live || options.mode === 'off') return null
  if (mission.links.some(linkFlows)) return options.mode === 'low' || mission.nodes.size > CROWDED ? 33 : 16
  return options.mode === 'full' && mission.links.some(link => linkTone(link) === 'waiting') ? 33 : null
}

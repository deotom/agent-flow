'use client'
/**
 * Orb mode: a transparent, floating graph of the workspace.
 * Desktop hooks (drag, click-through, open full view, menu) come from the orb preload when present.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTeamFeed, type TeamReply } from '@/hooks/use-team-feed'
import { buildOrbGraph, orbOverview, type OrbOverview } from '@/lib/orb-model'
import { isWorking, statusText } from '@/lib/team-model'
import type { TeamAgentStatus, TeamSnapshot } from '@/lib/team-types'
import {
  BRAND_META,
  EMERGE_DURATION_SEC,
  LEAD_COMPLETE_DURATION_SEC,
  LEAD_FAIL_DURATION_SEC,
  LEAD_IGNITE_DURATION_SEC,
  MERGE_DURATION_SEC,
  NEURAL_PALETTE,
  TAU,
  hash01,
  resolveBrand,
  statusColor,
  type LeadTransition,
  type NeuralStatus,
} from '../agent-visualizer/canvas/neural-shell/types'
import {
  ORB_RADIUS,
  drawOrbConstellation,
  hitOrbConstellation,
  layoutOrbConstellation,
  type OrbConstellationScene,
  type OrbLeadBurst,
  type OrbWorkerBurst,
} from './orb-constellation'
import { startOrbAudioCapture, type OrbAudioController, type OrbAudioStatus } from './orb-audio'
import { drawOrbPedestal, isPointInOrbPedestal } from './orb-pedestal'
import { drawWithOrbKeyline } from './orb-keyline'
import { deferSoftBlits, replayDeferredBlits, type DeferredBlit } from '@/components/agent-visualizer/canvas/neural-shell/sprites'
import { PromptBar } from '@/components/prompt/prompt-bar'
import { canNotifyDesktop, canSendPrompts, notifyDesktop } from '@/lib/desktop-actions'
import { collectAttentionAlerts, createAttentionTracker, formatAttentionNotification, readAttentionNotifyEnabled } from '@/lib/attention-notify'
import { modelChoices } from '@/lib/prompt-model'

interface OrbDesktop {
  setInteractive(value: boolean): void
  moveTo(position: { x: number; y: number; done?: boolean }): void
  openFull(target?: { sessionId: string; agentId: string }): void
  menu(): void
  notify?(payload: unknown): Promise<unknown>
  setExpanded?(value: boolean): void
  onLayout?(callback: (layout: OrbLayout) => void): () => void
}
interface OrbLayout {
  expanded: boolean
  left: number
  top: number
  panel: 'below' | 'above'
  scale?: number
  dockedBottom?: boolean
  audioReactive?: boolean
  darkBackdrop?: boolean
}
declare global { interface Window { agentFlowOrb?: OrbDesktop } }

export const ORB_SIZE = { width: 260, height: 330 }
/** The top 60px hold the lead's latest reply; the neural sphere sits below it. */
const REPLY_SPACE = 60
const CENTER = { x: 130, y: 108 + REPLY_SPACE }
/** A reply stays readable for 10 minutes, then fades out so the orb does not show stale news. */
const REPLY_MAX_AGE = 10 * 60_000
export const ORB_REPLY_MAX_AGE = REPLY_MAX_AGE
export const ORB_REPLY_REST_ALPHA = 0.78

/** Whether a reply card is still visible and should capture pointer hits instead of passing clicks through. */
export function isOrbReplyInteractive(reply: { at?: number | null } | null | undefined, nowMs = Date.now()): boolean {
  return Boolean(reply) && (!reply!.at || nowMs - reply!.at <= ORB_REPLY_MAX_AGE)
}

export interface OrbReplyStep {
  alpha: number
  nextDelayMs: number | null
}

/** Advance reply opacity one step and return null when the canvas can rest idle. */
export function stepOrbReplyFade(
  currentAlpha: number,
  hasReply: boolean,
  replyAgeMs: number,
  hovered: boolean,
  health: 'ok' | 'stale' | 'offline',
  hasTimestamp = true,
): OrbReplyStep {
  if (!hasReply) return { alpha: 0, nextDelayMs: null }
  const expired = hasTimestamp && replyAgeMs > ORB_REPLY_MAX_AGE
  const target = expired ? 0 : hovered ? 0.96 : ORB_REPLY_REST_ALPHA
  const delta = target - currentAlpha
  if (Math.abs(delta) > 0.005) {
    const nextAlpha = currentAlpha + delta * 0.18
    if (Math.abs(target - nextAlpha) <= 0.005) {
      return {
        alpha: target,
        nextDelayMs: !expired && hasTimestamp ? Math.max(50, ORB_REPLY_MAX_AGE - replyAgeMs + 50) : null,
      }
    }
    return { alpha: nextAlpha, nextDelayMs: health === 'ok' ? 66 : 125 }
  }
  return {
    alpha: target,
    nextDelayMs: !expired && hasTimestamp ? Math.max(50, ORB_REPLY_MAX_AGE - replyAgeMs + 50) : null,
  }
}

/**
 * Next animation delay for the floating 3D Orb, or null when offline/stale/hidden.
 * Like Office and Neural Shell Graph, Orb motion does not let the OS reduced-motion flag
 * (e.g. Windows "Animation effects: Off") freeze the live 3D sphere.
 */
/** Delay that means "next display frame" (requestAnimationFrame) rather than a timer. */
export const ORB_SMOOTH_FRAME_MS = 16

export function orbAnimationDelay(
  health: 'ok' | 'stale' | 'offline',
  hidden: boolean,
  hasWorking: boolean,
  hasBursts: boolean,
  pointCount: number,
  standby = false,
  hovered = false,
  hasAudio = false,
): number | null {
  if (health !== 'ok' || hidden) return null
  // Audio motes travel ~150 px/s; anything slower than the display refresh makes them visibly step.
  if (hasAudio) return ORB_SMOOTH_FRAME_MS
  if (standby && !hasWorking && !hasBursts) return hovered ? 45 : 110
  const dense = pointCount > 250
  return hasWorking || hasBursts ? (dense ? 45 : 33) : (dense ? 90 : 66)
}

/** Hit-test an orb constellation and extract the scoped sessionId + raw agentId. */
export function resolveOrbHitTarget(
  scene: OrbConstellationScene | null,
  x: number,
  y: number,
): { id: string; sessionId: string; agentId: string } | null {
  if (!scene) return null
  const hit = hitOrbConstellation(scene, x, y)
  if (!hit) return null
  const prefix = `${hit.sessionId}\0`
  const agentId = hit.id.startsWith(prefix) ? hit.id.slice(prefix.length) : hit.id
  return { id: hit.id, sessionId: hit.sessionId, agentId }
}

export interface OrbAgentLifecycleMeta {
  status: TeamAgentStatus
  parentId: string | null
  runtime: TeamSnapshot['agents'][number]['runtime']
  model: string | null
}

export interface OrbTimedLeadBurst {
  leadId: string
  kind: LeadTransition['kind']
  startedAt: number
  color: string
  accent: string
  seed: number
  x?: number
  y?: number
}

export type OrbTimedWorkerBurst = OrbWorkerBurst & { startedAt: number }

const toOrbNeuralStatus = (st: TeamAgentStatus): NeuralStatus => (st === 'done' ? 'received' : st)

const fallbackOrbitPos = (id: string) => {
  const a = hash01(`${id}:ang`) * TAU
  return { x: Math.cos(a) * 78, y: Math.sin(a) * 56 }
}

const fallbackShellPos = (id: string) => {
  const a = hash01(`${id}:sh`) * TAU
  return { x: Math.cos(a) * 52, y: Math.sin(a) * 44 }
}

/** Detect new-Lead ignite, Lead complete/fail, sub-agent spawn, and sub-agent settle/fail bursts for the Orb. */
export function collectOrbLifecycleBursts(
  prevLeads: ReadonlyMap<string, OrbAgentLifecycleMeta> | null,
  prevWorkers: ReadonlyMap<string, OrbAgentLifecycleMeta> | null,
  teams: readonly TeamSnapshot[],
  lastPositions: ReadonlyMap<string, { x: number; y: number }>,
  hydrated: boolean,
  now: number,
): {
  nextLeads: Map<string, OrbAgentLifecycleMeta>
  nextWorkers: Map<string, OrbAgentLifecycleMeta>
  leadBursts: OrbTimedLeadBurst[]
  workerBursts: OrbTimedWorkerBurst[]
} {
  const nextLeads = new Map<string, OrbAgentLifecycleMeta>()
  const nextWorkers = new Map<string, OrbAgentLifecycleMeta>()

  for (const snap of teams) {
    const lead = snap.agents.find(a => a.role === 'lead') ?? snap.agents.find(a => !a.parentId) ?? snap.agents[0]
    if (!lead) continue
    const scopedLeadId = `${snap.sessionId}\0${lead.id}`
    nextLeads.set(scopedLeadId, { status: lead.status, parentId: null, runtime: lead.runtime, model: lead.model })
    for (const agent of snap.agents) {
      if (agent.id === lead.id || agent.role === 'lead') continue
      const scopedWorkerId = `${snap.sessionId}\0${agent.id}`
      const parentRaw = agent.parentId && agent.parentId !== agent.id ? agent.parentId : lead.id
      nextWorkers.set(scopedWorkerId, {
        status: agent.status,
        parentId: `${snap.sessionId}\0${parentRaw}`,
        runtime: agent.runtime,
        model: agent.model,
      })
    }
  }

  if (!hydrated || !prevLeads || !prevWorkers) {
    return { nextLeads, nextWorkers, leadBursts: [], workerBursts: [] }
  }

  const leadBursts: OrbTimedLeadBurst[] = []
  const workerBursts: OrbTimedWorkerBurst[] = []

  const pushLead = (
    leadId: string,
    kind: LeadTransition['kind'],
    color: string,
    accent: string,
    pos?: { x: number; y: number },
  ) => {
    leadBursts.push({
      leadId,
      kind,
      startedAt: now,
      color,
      accent,
      seed: hash01(`${leadId}:${kind}:${Math.floor(now)}`),
      ...(pos ? { x: pos.x, y: pos.y } : {}),
    })
  }

  for (const [leadId, cur] of nextLeads) {
    const prev = prevLeads.get(leadId)
    const brandCol = BRAND_META[resolveBrand(cur.runtime, cur.model)].primary
    const pos = lastPositions.get(leadId)
    if ((!prev && isWorking(cur.status)) || (prev && !isWorking(prev.status) && isWorking(cur.status))) {
      pushLead(leadId, 'ignite', brandCol, statusColor(toOrbNeuralStatus(cur.status)), pos)
    } else if (prev && isWorking(prev.status) && !isWorking(cur.status) && cur.status !== 'failed') {
      pushLead(leadId, 'complete', NEURAL_PALETTE.call, brandCol, pos)
    } else if (prev && prev.status !== 'failed' && cur.status === 'failed') {
      pushLead(leadId, 'fail', NEURAL_PALETTE.fail, NEURAL_PALETTE.ask, pos)
    }
  }

  for (const [leadId, prev] of prevLeads) {
    if (nextLeads.has(leadId) || !isWorking(prev.status)) continue
    const brandCol = BRAND_META[resolveBrand(prev.runtime, prev.model)].primary
    const pos = lastPositions.get(leadId) ?? { x: 0, y: 0 }
    pushLead(leadId, 'complete', NEURAL_PALETTE.call, brandCol, pos)
  }

  for (const [workerId, cur] of nextWorkers) {
    const prev = prevWorkers.get(workerId)
    const isWaiting = cur.status === 'waiting_approval' || cur.status === 'waiting_input'
    const wasWorking = prev ? isWorking(prev.status) : false
    const nowWorking = isWorking(cur.status)
    const brand = resolveBrand(cur.runtime, cur.model)
    const brandCol = BRAND_META[brand].primary
    if ((!prev && (nowWorking || isWaiting)) || (prev && !wasWorking && nowWorking)) {
      const fromPos = (cur.parentId ? lastPositions.get(cur.parentId) : undefined) ?? { x: 0, y: 0 }
      const toPos = lastPositions.get(workerId) ?? fallbackOrbitPos(workerId)
      workerBursts.push({
        workerId,
        parentId: cur.parentId,
        kind: 'spawn',
        p: 0,
        startedAt: now,
        color: brandCol,
        accent: statusColor(toOrbNeuralStatus(cur.status)),
        fromX: fromPos.x,
        fromY: fromPos.y,
        toX: toPos.x,
        toY: toPos.y,
      })
    } else if (prev && wasWorking && !nowWorking) {
      const fromPos = lastPositions.get(workerId) ?? fallbackOrbitPos(workerId)
      const toPos = (cur.parentId ? lastPositions.get(cur.parentId) : undefined) ?? fallbackShellPos(workerId)
      const isFail = cur.status === 'failed'
      const rtCol = isFail ? NEURAL_PALETTE.fail : brand !== 'generic' ? brandCol : NEURAL_PALETTE.settle
      workerBursts.push({
        workerId,
        parentId: cur.parentId,
        kind: isFail ? 'fail' : 'settle',
        p: 0,
        startedAt: now,
        color: rtCol,
        accent: statusColor(toOrbNeuralStatus(prev.status)),
        fromX: fromPos.x,
        fromY: fromPos.y,
        toX: toPos.x,
        toY: toPos.y,
      })
    }
  }

  for (const [workerId, prev] of prevWorkers) {
    if (nextWorkers.has(workerId) || !isWorking(prev.status)) continue
    const fromPos = lastPositions.get(workerId) ?? fallbackOrbitPos(workerId)
    const toPos = (prev.parentId ? lastPositions.get(prev.parentId) : undefined) ?? fallbackShellPos(workerId)
    const brand = resolveBrand(prev.runtime, prev.model)
    const rtCol = brand !== 'generic' ? BRAND_META[brand].primary : NEURAL_PALETTE.settle
    workerBursts.push({
      workerId,
      parentId: prev.parentId,
      kind: 'settle',
      p: 0,
      startedAt: now,
      color: rtCol,
      accent: statusColor(toOrbNeuralStatus(prev.status)),
      fromX: fromPos.x,
      fromY: fromPos.y,
      toX: toPos.x,
      toY: toPos.y,
    })
  }

  return { nextLeads, nextWorkers, leadBursts, workerBursts }
}

function orbAccent(overview: OrbOverview): string {
  if (overview.standby) return '#9cb4a8'
  if (overview.alert === 'waiting') return NEURAL_PALETTE.ask
  if (overview.alert === 'failed') return NEURAL_PALETTE.fail
  return overview.busy ? NEURAL_PALETTE.run : NEURAL_PALETTE.settle
}

function contextRemaining(context: { used: number; max: number } | null | undefined) {
  if (!context || !Number.isFinite(context.used) || !Number.isFinite(context.max) || context.max <= 0) return null
  return Math.round(Math.max(0, Math.min(1, 1 - context.used / context.max)) * 100)
}

/** Wrap text into at most `lines` lines of `width` px, ending with … when cut. */
function wrapText(ctx: CanvasRenderingContext2D, text: string, width: number, lines: number): string[] {
  const out: string[] = []
  let rest = text.trim()
  while (rest && out.length < lines) {
    if (ctx.measureText(rest).width <= width) { out.push(rest); rest = ''; break }
    let cut = rest.length
    while (cut > 1 && ctx.measureText(rest.slice(0, cut)).width > width) cut--
    const space = rest.lastIndexOf(' ', cut)
    if (space > cut * 0.5) cut = space
    out.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest && out.length) {
    let last = out[out.length - 1]
    while (last.length > 1 && ctx.measureText(`${last}…`).width > width) last = last.slice(0, -1)
    out[out.length - 1] = `${last.trimEnd()}…`
  }
  return out
}

/** The lead's latest reply, crisp smoked glass above the sphere; `alpha` rises on hover. */
function drawReply(ctx: CanvasRenderingContext2D, reply: TeamReply, alpha: number) {
  if (alpha <= 0.01) return
  ctx.save()
  ctx.font = '11px "Segoe UI", system-ui, sans-serif'
  const lines = wrapText(ctx, reply.text, 228, 3)
  const height = lines.length * 14 + 12, top = -CENTER.y + Math.max(2, REPLY_SPACE + 1 - height), width = 244
  ctx.globalAlpha = alpha
  ctx.fillStyle = 'rgba(14, 17, 22, 0.94)'
  ctx.beginPath(); ctx.roundRect(-width / 2, top, width, height, 9); ctx.fill()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)'; ctx.lineWidth = 1; ctx.stroke()
  ctx.strokeStyle = 'rgba(242, 198, 128, 0.62)'; ctx.lineWidth = 1.4; ctx.lineCap = 'round'
  ctx.beginPath(); ctx.moveTo(-34, top + 0.75); ctx.lineTo(34, top + 0.75); ctx.stroke()
  ctx.globalAlpha = Math.min(1, alpha * 1.2)
  ctx.fillStyle = '#f6efe2'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'
  lines.forEach((line, index) => ctx.fillText(line, -width / 2 + 9, top + 13 + index * 14))
  ctx.restore()
}

function drawHealthTag(ctx: CanvasRenderingContext2D, health: 'stale' | 'offline') {
  const text = health === 'offline' ? 'OFFLINE · last known' : 'T3 UNREADABLE · last known'
  ctx.save()
  ctx.font = '700 9px "Cascadia Mono", Consolas, monospace'
  const width = ctx.measureText(text).width + 14
  ctx.fillStyle = 'rgba(30, 10, 14, 0.9)'; ctx.strokeStyle = health === 'offline' ? NEURAL_PALETTE.fail : NEURAL_PALETTE.ask
  ctx.beginPath(); ctx.roundRect(-width / 2, -CENTER.y + 4, width, 16, 8); ctx.fill(); ctx.stroke()
  ctx.fillStyle = ctx.strokeStyle; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  ctx.fillText(text, 0, -CENTER.y + 12.5)
  ctx.restore()
}

export function OrbView() {
  const feed = useTeamFeed()
  const canvas = useRef<HTMLCanvasElement>(null)
  const [focusTeam, setFocusTeam] = useState<string | null>(null)
  const focusTeamRef = useRef<string | null>(null)
  focusTeamRef.current = focusTeam
  const [expanded, setExpanded] = useState(false)
  const expandedRef = useRef(false)
  const baseTitle = useRef('Agent Flow')
  const hoverTitle = useRef<string | null>(null)
  const [layout, setLayout] = useState<OrbLayout | null>(null)
  const interactiveRef = useRef(false)
  const [scale, setScale] = useState(1)
  const scaleRef = useRef(1)
  const [dockedBottom, setDockedBottom] = useState(true)
  const dockedBottomRef = useRef(true)
  const [audioReactive, setAudioReactive] = useState(false)
  const [darkBackdrop, setDarkBackdrop] = useState(false)
  const darkBackdropRef = useRef(false)
  const [audioState, setAudioState] = useState<OrbAudioStatus>('off')
  const audioControllerRef = useRef<OrbAudioController | null>(null)
  useEffect(() => window.agentFlowOrb?.onLayout?.(next => {
    if (!next.expanded) interactiveRef.current = false
    if (typeof next.scale === 'number' && next.scale > 0) { scaleRef.current = next.scale; setScale(next.scale) }
    if (typeof next.dockedBottom === 'boolean') {
      dockedBottomRef.current = next.dockedBottom
      setDockedBottom(next.dockedBottom)
    }
    if (typeof next.audioReactive === 'boolean') {
      setAudioReactive(next.audioReactive)
    }
    if (typeof next.darkBackdrop === 'boolean') {
      darkBackdropRef.current = next.darkBackdrop
      setDarkBackdrop(next.darkBackdrop)
    }
    setLayout(next)
  }), [])

  const preferredId = feed.locked ?? focusTeam
  const overview = useMemo(() => orbOverview(feed.snapshots, preferredId), [feed.snapshots, preferredId])
  const scene = useMemo(() => {
    const graph = buildOrbGraph(feed.snapshots)
    return graph ? layoutOrbConstellation(graph.agents, graph.crossLinks) : null
  }, [feed.snapshots])
  const activePrimary = !overview.standby && overview.teams[0]
    ? feed.snapshots[overview.teams[0].sessionId] ?? overview.primary
    : null
  const snapshot = activePrimary ?? overview.primary
  const teams = useMemo(() => Object.values(feed.snapshots), [feed.snapshots])
  const leadAgent = activePrimary?.agents.find(agent => agent.role === 'lead')
  const reply = activePrimary ? feed.replies[activePrimary.sessionId] ?? null : null
  const latest = useRef({ overview, scene, health: feed.health, reply })
  latest.current = { overview, scene, health: feed.health, reply }
  const replyHover = useRef(false)
  const sphereHoverRef = useRef(false)
  const hoverGlowRef = useRef(0)
  const hoverNodeRef = useRef<string | null>(null)
  const tiltRef = useRef({ x: 0, y: 0, targetX: 0, targetY: 0 })
  const prevLeadStateRef = useRef<Map<string, OrbAgentLifecycleMeta> | null>(null)
  const prevWorkerStateRef = useRef<Map<string, OrbAgentLifecycleMeta> | null>(null)
  const hydratedRef = useRef(false)
  const lastPositionsRef = useRef<Map<string, { x: number; y: number }>>(new Map())
  const leadBurstsRef = useRef<OrbTimedLeadBurst[]>([])
  const workerBurstsRef = useRef<OrbTimedWorkerBurst[]>([])
  const scheduleRenderRef = useRef<(() => void) | null>(null)
  const attentionTracker = useRef(createAttentionTracker())

  useEffect(() => {
    const now = performance.now()
    const { nextLeads, nextWorkers, leadBursts, workerBursts } = collectOrbLifecycleBursts(
      prevLeadStateRef.current,
      prevWorkerStateRef.current,
      teams,
      lastPositionsRef.current,
      hydratedRef.current,
      now,
    )
    for (const lb of leadBursts) {
      if (leadBurstsRef.current.length >= 6) leadBurstsRef.current.shift()
      leadBurstsRef.current.push(lb)
    }
    for (const wb of workerBursts) {
      if (workerBurstsRef.current.length >= 12) workerBurstsRef.current.shift()
      workerBurstsRef.current.push(wb)
    }
    for (const key of lastPositionsRef.current.keys()) {
      if (!nextLeads.has(key) && !nextWorkers.has(key)) lastPositionsRef.current.delete(key)
    }
    if (teams.length || prevLeadStateRef.current || feed.hydrated) {
      hydratedRef.current = true
      prevLeadStateRef.current = nextLeads
      prevWorkerStateRef.current = nextWorkers
    }
    if (leadBurstsRef.current.length || workerBurstsRef.current.length) scheduleRenderRef.current?.()
  }, [teams, feed.hydrated])

  useEffect(() => {
    const alerts = collectAttentionAlerts(attentionTracker.current, teams, feed.health === 'ok', Date.now())
    if (!readAttentionNotifyEnabled() || !alerts.length) return
    const notice = formatAttentionNotification(alerts)
    if (notice && canNotifyDesktop()) void notifyDesktop(notice)
  }, [teams, feed.health])

  useEffect(() => {
    if (!audioReactive || feed.health !== 'ok') {
      audioControllerRef.current?.stop()
      audioControllerRef.current = null
      setAudioState('off')
      return
    }
    const controller = startOrbAudioCapture(status => {
      setAudioState(status)
      scheduleRenderRef.current?.()
    })
    controller.setPaused(document.hidden)
    audioControllerRef.current = controller
    setAudioState(controller.status())
    const onVis = () => {
      controller.setPaused(document.hidden)
      if (!document.hidden) controller.resume()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      controller.stop()
      if (audioControllerRef.current === controller) audioControllerRef.current = null
    }
  }, [audioReactive, feed.health])

  useEffect(() => {
    const previous = [document.documentElement, document.body].map(({ style }) => {
      const { background, overflow } = style
      style.background = 'transparent'
      style.overflow = 'hidden'
      return () => { style.background = background; style.overflow = overflow }
    })
    return () => previous.forEach(restore => restore())
  }, [])

  useEffect(() => {
    const element = canvas.current
    if (!element) return
    const context = element.getContext('2d')
    if (!context) return
    const ctx: CanvasRenderingContext2D = context

    let dpr = 0, timer = 0, frame = 0, stopped = false, replyAlpha = 0, replyKey = ''
    let dprMedia: MediaQueryList | null = null
    const startMs = performance.now()

    function render() {
      if (stopped) return
      window.clearTimeout(timer)
      window.cancelAnimationFrame(frame)
      timer = 0
      frame = 0
      const { overview: current, scene: graph, health, reply: answer } = latest.current
      const ratio = Math.min(2, (window.devicePixelRatio || 1) * scaleRef.current)
      if (ratio !== dpr) {
        dpr = ratio
        element!.width = Math.round(ORB_SIZE.width * dpr)
        element!.height = Math.round(ORB_SIZE.height * dpr)
      }
      ctx.globalCompositeOperation = 'source-over'
      ctx.globalAlpha = 1
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, ORB_SIZE.width, ORB_SIZE.height)
      ctx.translate(CENTER.x, CENTER.y)

      let animDelayMs: number | null = null
      let replyDelayMs: number | null = null
      if (!current.primary || !graph) {
        replyKey = ''; replyAlpha = 0
        const text = health === 'offline' ? 'Agent Flow offline' : 'No T3 team'
        ctx.fillStyle = '#151815'
        ctx.strokeStyle = '#554b37'
        ctx.lineWidth = 1.5
        ctx.beginPath(); ctx.roundRect(-81, -22, 162, 44, 10); ctx.fill(); ctx.stroke()
        ctx.fillStyle = '#e6d8bd'; ctx.font = '600 13px Segoe UI, system-ui, sans-serif'
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, 0, 0)
      } else {
        const animate = health === 'ok' && !document.hidden
        const color = orbAccent(current)
        if (!animate) {
          tiltRef.current.x = 0
          tiltRef.current.y = 0
          hoverGlowRef.current = 0
        } else {
          tiltRef.current.x += (tiltRef.current.targetX - tiltRef.current.x) * 0.22
          tiltRef.current.y += (tiltRef.current.targetY - tiltRef.current.y) * 0.22
          hoverGlowRef.current += ((sphereHoverRef.current ? 1 : 0) - hoverGlowRef.current) * 0.18
        }
        ctx.globalAlpha = health === 'ok' ? 1 : 0.55
        const nowMs = performance.now()
        const activeBursts: OrbLeadBurst[] = []
        if (animate && leadBurstsRef.current.length) {
          for (let i = leadBurstsRef.current.length - 1; i >= 0; i--) {
            const b = leadBurstsRef.current[i]
            const durSec =
              b.kind === 'complete'
                ? LEAD_COMPLETE_DURATION_SEC
                : b.kind === 'fail'
                ? LEAD_FAIL_DURATION_SEC
                : LEAD_IGNITE_DURATION_SEC
            const p = (nowMs - b.startedAt) / (durSec * 1000)
            if (p >= 1) {
              leadBurstsRef.current.splice(i, 1)
            } else {
              activeBursts.push({
                leadId: b.leadId,
                effect: { kind: b.kind, p, color: b.color, accent: b.accent, seed: b.seed },
                x: b.x,
                y: b.y,
              })
            }
          }
        } else if (!animate) {
          leadBurstsRef.current = []
        }

        const activeWorkerBursts: OrbWorkerBurst[] = []
        if (animate && workerBurstsRef.current.length) {
          for (let i = workerBurstsRef.current.length - 1; i >= 0; i--) {
            const b = workerBurstsRef.current[i]
            const durSec = b.kind === 'spawn' ? EMERGE_DURATION_SEC : b.kind === 'settle' ? MERGE_DURATION_SEC : 0.95
            const p = (nowMs - b.startedAt) / (durSec * 1000)
            if (p >= 1) {
              workerBurstsRef.current.splice(i, 1)
            } else {
              activeWorkerBursts.push({ ...b, p })
            }
          }
        } else if (!animate) {
          workerBurstsRef.current = []
        }

        const audioFrame = animate && audioControllerRef.current ? audioControllerRef.current.sample(nowMs) : null
        const timeSec = animate ? (nowMs - startMs) / 1000 : null
        const audioBass = audioFrame?.active ? audioFrame.bass : 0
        const audioBands = audioFrame?.active ? audioFrame.bands : null
        const paintConstellation = (target: CanvasRenderingContext2D, backdrop: 'dark' | 'none') => drawOrbConstellation(
          target,
          graph,
          timeSec,
          hoverNodeRef.current,
          dpr,
          tiltRef.current.x,
          tiltRef.current.y,
          activeBursts,
          hoverGlowRef.current,
          activeWorkerBursts,
          audioBass,
          audioBands,
          backdrop,
        )
        if (darkBackdropRef.current) {
          // Opt-in dark glass (right-click > Dark backdrop): the only mode that paints a dark disc.
          paintConstellation(ctx, 'dark')
        } else {
          // Default: no disc behind the Orb. A one-pixel keyline keeps lines readable on white wallpapers,
          // and soft glows are painted after it so they never leave a grey smudge.
          const glows: DeferredBlit[] = []
          deferSoftBlits(glows)
          try {
            drawWithOrbKeyline(ctx, ORB_SIZE, dpr, CENTER, layer => paintConstellation(layer, 'none'))
          } finally {
            deferSoftBlits(null)
          }
          replayDeferredBlits(ctx, glows)
        }
        drawOrbPedestal(ctx, current, color, dpr, dockedBottomRef.current, audioFrame, timeSec ?? 0, true)
        for (const pt of graph.points) {
          const existing = lastPositionsRef.current.get(pt.agent.id)
          if (existing) {
            existing.x = pt.x
            existing.y = pt.y
          } else {
            lastPositionsRef.current.set(pt.agent.id, { x: pt.x, y: pt.y })
          }
        }

        if (answer) {
          if (answer.text !== replyKey) { replyKey = answer.text; replyAlpha = 0 }
          const age = answer.at ? Date.now() - answer.at : 0
          const step = stepOrbReplyFade(replyAlpha, true, age, replyHover.current, health, Boolean(answer.at))
          replyAlpha = step.alpha
          replyDelayMs = step.nextDelayMs
          drawReply(ctx, answer, replyAlpha)
        } else {
          replyKey = ''; replyAlpha = 0
        }
        ctx.globalAlpha = 1
        if (health !== 'ok') drawHealthTag(ctx, health)
        animDelayMs = orbAnimationDelay(
          health,
          document.hidden,
          graph.hasWorking,
          activeBursts.length > 0 || activeWorkerBursts.length > 0,
          graph.points.length,
          graph.standby,
          sphereHoverRef.current,
          Boolean(audioFrame?.active),
        )
      }
      const nextDelayMs = animDelayMs !== null && replyDelayMs !== null
        ? Math.min(animDelayMs, replyDelayMs)
        : (animDelayMs ?? replyDelayMs)
      if (nextDelayMs !== null && !document.hidden) {
        // Display-synced frames for moving sparks; a timer would land between refreshes and judder.
        if (nextDelayMs <= ORB_SMOOTH_FRAME_MS) frame = window.requestAnimationFrame(render)
        else timer = window.setTimeout(render, nextDelayMs)
      }
    }
    const scheduleRender = () => render()
    const onDprChange = () => {
      observeDpr()
      scheduleRender()
    }
    const observeDpr = () => {
      dprMedia?.removeEventListener?.('change', onDprChange)
      dprMedia = typeof window.matchMedia === 'function'
        ? window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
        : null
      dprMedia?.addEventListener?.('change', onDprChange)
    }
    scheduleRenderRef.current = scheduleRender
    observeDpr()
    window.addEventListener('resize', scheduleRender)
    document.addEventListener('visibilitychange', scheduleRender)
    render()
    return () => {
      stopped = true
      scheduleRenderRef.current = null
      window.clearTimeout(timer)
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', scheduleRender)
      document.removeEventListener('visibilitychange', scheduleRender)
      dprMedia?.removeEventListener?.('change', onDprChange)
    }
  }, [])
  useEffect(() => { scheduleRenderRef.current?.() }, [overview, scene, feed.health, reply, scale, dockedBottom, darkBackdrop])

  useEffect(() => {
    const desktop = window.agentFlowOrb
    if (!desktop) return
    const api: OrbDesktop = desktop
    let clickTimer = 0
    let drag: { x: number; y: number; left: number; top: number; moved: boolean } | null = null
    const over = (event: MouseEvent) => {
      const rect = canvas.current?.getBoundingClientRect()
      if (!rect) return false
      const x = (event.clientX - rect.left) / scaleRef.current, y = (event.clientY - rect.top) / scaleRef.current
      const dx = x - CENTER.x, dy = y - CENTER.y
      const onLabel = isPointInOrbPedestal(dx, dy, dockedBottomRef.current)
      const onReply = isOrbReplyInteractive(latest.current.reply) && y < REPLY_SPACE + 4 && Math.abs(dx) < 124
      const wasHovered = replyHover.current
      replyHover.current = onReply
      if (onReply !== wasHovered) scheduleRenderRef.current?.()
      return Math.hypot(dx, dy) <= ORB_RADIUS || onLabel || onReply
    }
    const hitEvent = (event: MouseEvent) => {
      const rect = canvas.current?.getBoundingClientRect()
      if (!rect) return null
      const px = (event.clientX - rect.left) / scaleRef.current - CENTER.x
      const py = (event.clientY - rect.top) / scaleRef.current - CENTER.y
      return Math.hypot(px, py) <= ORB_RADIUS ? resolveOrbHitTarget(latest.current.scene, px, py) : null
    }
    const move = (event: PointerEvent) => {
      if (drag) {
        const dx = event.screenX - drag.x, dy = event.screenY - drag.y
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true
        if (drag.moved) api.moveTo({ x: drag.left + dx, y: drag.top + dy })
        return
      }
      const rect = canvas.current?.getBoundingClientRect()
      const graph = latest.current.scene
      if (rect && canvas.current && graph) {
        const px = (event.clientX - rect.left) / scaleRef.current - CENTER.x
        const py = (event.clientY - rect.top) / scaleRef.current - CENTER.y
        const inSphere = Math.hypot(px, py) <= ORB_RADIUS
        const prevSphereHover = sphereHoverRef.current
        sphereHoverRef.current = inSphere
        if (inSphere !== prevSphereHover) scheduleRenderRef.current?.()
        if (inSphere) {
          tiltRef.current.targetY = Math.max(-0.24, Math.min(0.24, (px / ORB_RADIUS) * 0.24))
          tiltRef.current.targetX = Math.max(-0.24, Math.min(0.24, (-py / ORB_RADIUS) * 0.24))
        } else {
          tiltRef.current.targetX = 0
          tiltRef.current.targetY = 0
        }
        const agent = inSphere ? hitOrbConstellation(graph, px, py) : null
        const nextHover = agent?.id ?? null
        if (nextHover !== hoverNodeRef.current) {
          hoverNodeRef.current = nextHover
          scheduleRenderRef.current?.()
        }
        const parent = agent?.parentId ? graph.byId.get(agent.parentId)?.agent.name : null
        hoverTitle.current = agent
          ? `${agent.name} · ${agent.role === 'lead' ? 'Lead' : 'Sub-agent'}\n${agent.teamTitle}${parent ? ` · Parent: ${parent}` : ''}\n${statusText(agent)}`
          : null
        canvas.current.title = hoverTitle.current ?? baseTitle.current
      }
      if (expandedRef.current) return
      const hit = over(event)
      if (hit !== interactiveRef.current) { interactiveRef.current = hit; api.setInteractive(hit) }
    }
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || !over(event)) return
      audioControllerRef.current?.resume()
      drag = { x: event.screenX, y: event.screenY, left: window.screenX, top: window.screenY, moved: false }
      ;(event.target as Element).setPointerCapture?.(event.pointerId)
    }
    const up = (event: PointerEvent) => {
      const current = drag
      drag = null
      if (!current) return
      if (current.moved) { api.moveTo({ x: current.left + event.screenX - current.x, y: current.top + event.screenY - current.y, done: true }); return }
      const hit = hitEvent(event)
      window.clearTimeout(clickTimer)
      clickTimer = window.setTimeout(() => {
        if (hit) {
          if (expandedRef.current && focusTeamRef.current !== hit.sessionId) {
            setFocusTeam(hit.sessionId)
          } else {
            setFocusTeam(hit.sessionId)
            setExpanded(value => !value)
          }
        } else {
          setExpanded(value => !value)
        }
      }, 260)
    }
    const leave = () => {
      sphereHoverRef.current = false
      tiltRef.current.targetX = 0
      tiltRef.current.targetY = 0
      if (hoverNodeRef.current !== null) {
        hoverNodeRef.current = null
        hoverTitle.current = null
        if (canvas.current) canvas.current.title = baseTitle.current
        scheduleRenderRef.current?.()
      }
      if (replyHover.current) {
        replyHover.current = false
        scheduleRenderRef.current?.()
      }
      if (!drag && interactiveRef.current && !expandedRef.current) { interactiveRef.current = false; api.setInteractive(false) }
    }
    const cancel = (event: PointerEvent) => {
      const current = drag
      drag = null
      if (current?.moved) {
        api.moveTo({ x: current.left + event.screenX - current.x, y: current.top + event.screenY - current.y, done: true })
      }
    }
    const open = (event: MouseEvent) => {
      if (!over(event)) return
      window.clearTimeout(clickTimer)
      const hit = hitEvent(event)
      if (hit) api.openFull({ sessionId: hit.sessionId, agentId: hit.agentId })
      else api.openFull()
    }
    const menu = (event: MouseEvent) => { if (!over(event)) return; event.preventDefault(); api.menu() }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerdown', down)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    document.addEventListener('mouseleave', leave)
    window.addEventListener('dblclick', open)
    window.addEventListener('contextmenu', menu)
    return () => {
      window.clearTimeout(clickTimer)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerdown', down)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      document.removeEventListener('mouseleave', leave)
      window.removeEventListener('dblclick', open)
      window.removeEventListener('contextmenu', menu)
    }
  }, [])

  useEffect(() => {
    expandedRef.current = expanded
    window.agentFlowOrb?.setExpanded?.(expanded)
  }, [expanded])

  const threads = useMemo(() => Object.values(feed.snapshots)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .map(team => ({ id: team.sessionId, label: team.title })), [feed.snapshots])

  const models = useMemo(() => modelChoices(Object.values(feed.snapshots)), [feed.snapshots])
  const remaining = contextRemaining(leadAgent?.context ?? null)
  const leadDetail = leadAgent ? [leadAgent.runtime && leadAgent.model ? `${leadAgent.runtime}::${leadAgent.model}` : leadAgent.model,
    remaining === null ? null : `ctx ${remaining}% left`].filter(Boolean).join(' · ') : ''
  const title = !overview.primary
    ? 'Agent Flow'
    : overview.standby
    ? `All quiet${overview.totalTeams > 0 ? ` · ${overview.totalTeams} idle` : ''}\nClick to prompt · double-click to open Agent Flow · right-click for options`
    : overview.teams.length > 1
    ? `${overview.teams.length} active teams · ${overview.line.replace(/^›\s*/, '')}\nClick to prompt · double-click to open Agent Flow · right-click for options`
    : activePrimary
    ? `${activePrimary.title}${leadDetail ? `\n${leadDetail}` : ''}\nClick to prompt · double-click to open Agent Flow · right-click for options`
    : 'Agent Flow'
  const ariaLabel = !overview.primary
    ? 'No T3 team'
    : overview.standby
    ? 'Agent Flow: All quiet · Click to prompt'
    : overview.teams.length > 1
    ? `${overview.teams.length} active teams: ${overview.line}`
    : `${overview.teams[0].title}: ${overview.line}`
  baseTitle.current = title
  useEffect(() => { if (canvas.current && !hoverTitle.current) canvas.current.title = title }, [title])
  const open = expanded && canSendPrompts()
  const place = open && layout?.expanded ? layout : null
  const panelWidth = Math.min(360, window.innerWidth - 8)
  const panelLeft = place ? Math.max(4, Math.min(place.left + (ORB_SIZE.width * scale) / 2 - panelWidth / 2, window.innerWidth - panelWidth - 4)) : 0
  const panelStyle: React.CSSProperties = place
    ? place.panel === 'below'
      ? { position: 'absolute', left: panelLeft, top: place.top + ORB_SIZE.height * scale - 6, width: panelWidth }
      : { position: 'absolute', left: panelLeft, bottom: `calc(100% - ${place.top + 18}px)`, width: panelWidth }
    : { width: panelWidth, marginTop: -6 }
  const focusedSnap = focusTeam ? feed.snapshots[focusTeam] ?? null : null
  const promptThreadId = focusedSnap?.sessionId ?? snapshot?.sessionId ?? null
  return (
    <div style={{ position: 'relative', width: '100%', height: '100vh', background: 'transparent' }}>
      <canvas ref={canvas} aria-label={ariaLabel}
        data-docked-bottom={String(dockedBottom)}
        data-audio-reactive={String(audioReactive)}
        data-dark-backdrop={String(darkBackdrop)}
        data-audio-state={audioState}
        style={{ position: place ? 'absolute' : 'relative', left: place?.left ?? 0, top: place?.top ?? 0,
          width: ORB_SIZE.width * scale, height: ORB_SIZE.height * scale, display: 'block', cursor: 'grab', background: 'transparent' }} />
      {open && (
        <div style={panelStyle}>
          <PromptBar compact autoFocus projects={feed.projects} threads={threads} models={models} selectedThreadId={promptThreadId}
            onClose={() => setExpanded(false)}
            onSent={sessionId => { setFocusTeam(sessionId); window.setTimeout(() => setExpanded(false), 1400) }} />
        </div>
      )}
    </div>
  )
}

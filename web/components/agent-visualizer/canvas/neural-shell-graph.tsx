'use client'

/**
 * Graph tab component: interactive 3D Geodesic "Neural Shell" with orbiting sub-agents,
 * hover-only labels (permanent beacon only for Needs-You), live settle-into-shell merges,
 * and Focus / Multi-Session Overview switching.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { SessionInfo } from '@/lib/bridge-types'
import { createDemandLoop } from '@/lib/frame-loop'
import { teamTitle } from '@/lib/team-model'
import type { TeamSnapshot } from '@/lib/team-types'
import { formatModelName } from '@/lib/utils'
import type { AnimationMode, LiveViewMode } from '@/lib/viewer-preferences'
import {
  BRAND_META,
  NEURAL_PALETTE,
  RUNTIME_COLORS,
  buildLiveCosmos,
  buildNeuralModel,
  buildOverviewCards,
  clearNeuralSpriteCaches,
  detectSettledTransitions,
  hitLiveCosmos,
  hitNeuralNode,
  hitOverviewSession,
  isAskStatus,
  layoutNeuralScene,
  neuralMotionInterval,
  neuralStatusText,
  paintLiveCosmosBackdrop,
  paintNeuralBackdrop,
  renderLiveCosmosFrame,
  renderLiveStandbyFrame,
  renderNeuralFrame,
  renderOverviewFrame,
  statusColor,
  stepLiveCosmos,
  stepNeuralSimulation,
  type LiveCosmosState,
  type LiveTarget,
  type NeuralCamera,
  type NeuralModel,
  type NeuralMotion,
  type NeuralNode,
  type NeuralRenderState,
  type OverviewSessionEntry,
  type PlacedPill,
} from './neural-shell-engine'
import './neural-shell-graph.css'

export interface NeuralShellGraphProps {
  sessions: SessionInfo[]
  selectedSessionId: string | null
  onSelectSession: (id: string) => void
  teamSnapshots: Record<string, TeamSnapshot>
  live: boolean
  visible: boolean
  animationMode: AnimationMode
  animationSpeed?: number
  selectedAgentId: string | null
  onSelect: (id: string | null) => void
  fitTrigger?: number
  preferredLiveMode?: LiveViewMode
  onPreferredLiveModeChange?: (mode: LiveViewMode) => void
  onOpenInBoard?: (sessionId: string, agentId: string | null) => void
}

const MIN_ZOOM = 0.55
const MAX_ZOOM = 2.4
const DRAG_SLOP = 5
const RESIZE_SETTLE_MS = 120
const DEFAULT_CAMERA: NeuralCamera = { x: 0, y: 0, scale: 1 }

interface Engine {
  canvas: HTMLCanvasElement | null
  width: number
  height: number
  dpr: number
  snapshotRef: TeamSnapshot | null
  renderState: NeuralRenderState | null
  backdrop: HTMLCanvasElement | null
  backdropKey: string
  pills: PlacedPill[]
  overviewCards: OverviewSessionEntry[]
  overviewKey: string
  liveStates: Map<string, NeuralRenderState>
  liveSlotOrder: string[]
  liveCosmos: LiveCosmosState | null
  liveSnapshotsRef: Record<string, TeamSnapshot> | null
  liveSessionsRef: SessionInfo[] | null
  liveViewportKey: string
  livePills: { sessionId: string; pill: PlacedPill }[]
  hoverLive: LiveTarget | null
  camera: NeuralCamera
  hoverNodeId: string | null
  hoverSessionId: string | null
  tiltX: number
  tiltY: number
  targetTiltX: number
  targetTiltY: number
  baseTiltX: number
  baseTiltY: number
  clock: number
  lastTs: number
  resizeUntil: number
}

const createEngine = (): Engine => ({
  canvas: null,
  width: 0,
  height: 0,
  dpr: 1,
  snapshotRef: null,
  renderState: null,
  backdrop: null,
  backdropKey: '',
  pills: [],
  overviewCards: [],
  overviewKey: '',
  liveStates: new Map(),
  liveSlotOrder: [],
  liveCosmos: null,
  liveSnapshotsRef: null,
  liveSessionsRef: null,
  liveViewportKey: '',
  livePills: [],
  hoverLive: null,
  camera: { ...DEFAULT_CAMERA },
  hoverNodeId: null,
  hoverSessionId: null,
  tiltX: 0,
  tiltY: 0,
  targetTiltX: 0,
  targetTiltY: 0,
  baseTiltX: 0,
  baseTiltY: 0,
  clock: 2.4,
  lastTs: 0,
  resizeUntil: 0,
})

function sizeCanvas(canvas: HTMLCanvasElement | null, width: number, height: number): HTMLCanvasElement {
  const target = canvas ?? document.createElement('canvas')
  if (target.width !== width || target.height !== height) {
    target.width = width
    target.height = height
  }
  return target
}

function clampVal(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

export function NeuralShellGraph(props: NeuralShellGraphProps) {
  const {
    sessions,
    selectedSessionId,
    onSelectSession,
    teamSnapshots,
    live,
    visible,
    animationMode,
    selectedAgentId,
    fitTrigger,
  } = props

  const [viewMode, setViewMode] = useState<'live' | 'focus' | 'all'>(() => props.preferredLiveMode ?? 'live')
  const [menuOpen, setMenuOpen] = useState(false)
  const [hoveredTipNode, setHoveredTipNode] = useState<{
    node: NeuralNode
    parentName: string | null
    sessionId: string
    sessionTitle?: string | null
    screenX: number
    screenY: number
  } | null>(null)
  const applyViewMode = useCallback((next: 'live' | 'focus' | 'all') => {
    setViewMode(next)
    if (next !== 'all') props.onPreferredLiveModeChange?.(next)
  }, [props.onPreferredLiveModeChange])
  useEffect(() => {
    if (props.preferredLiveMode && viewMode !== 'all' && props.preferredLiveMode !== viewMode) {
      setViewMode(props.preferredLiveMode)
    }
    // Sync only when external Board preference changes while not viewing All overview
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.preferredLiveMode])

  const hudRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<Engine | null>(null)
  engineRef.current ??= createEngine()
  const loopRef = useRef<ReturnType<typeof createDemandLoop> | null>(null)

  const activeSnapshot = useMemo(() => {
    if (selectedSessionId && teamSnapshots[selectedSessionId]) return teamSnapshots[selectedSessionId]
    for (const s of sessions) {
      if (teamSnapshots[s.id]) return teamSnapshots[s.id]
    }
    const keys = Object.keys(teamSnapshots)
    return keys.length ? teamSnapshots[keys[0]] : null
  }, [selectedSessionId, sessions, teamSnapshots])

  const hudModel: NeuralModel | null = useMemo(
    () => (activeSnapshot ? buildNeuralModel(activeSnapshot) : null),
    [activeSnapshot],
  )

  const sessionChips = useMemo(() => {
    const entries = sessions
      .map(s => {
        const snap = teamSnapshots[s.id]
        if (!snap) return null
        const m = buildNeuralModel(snap)
        return {
          id: s.id,
          title: snap.title || teamTitle(s.label),
          needsYou: m.counts.needsYou,
          working: m.counts.working + m.counts.returning,
          total: m.counts.total,
          counts: m.counts,
          leadActive: m.leadActive,
          leadStatus: m.lead.status,
          leadBrand: m.leadBrand,
          project: m.project,
          hasMotion: m.hasMotion,
          updatedAt: snap.updatedAt ?? s.lastActivityTime ?? 0,
        }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)

    entries.sort((a, b) => {
      const waitDiff = Number(b.needsYou > 0) - Number(a.needsYou > 0)
      if (waitDiff !== 0) return waitDiff
      const actDiff = Number(b.hasMotion) - Number(a.hasMotion)
      if (actDiff !== 0) return actDiff
      return b.updatedAt - a.updatedAt
    })
    return entries
  }, [sessions, teamSnapshots])

  const globalWaiting = useMemo(() => {
    if (hudModel?.needsYouNodes.length) {
      return { sessionId: hudModel.sessionId, nodes: hudModel.needsYouNodes }
    }
    for (const chip of sessionChips) {
      if (chip.needsYou > 0 && teamSnapshots[chip.id]) {
        const m = buildNeuralModel(teamSnapshots[chip.id])
        if (m.needsYouNodes.length) return { sessionId: chip.id, nodes: m.needsYouNodes }
      }
    }
    return null
  }, [hudModel, sessionChips, teamSnapshots])

  const latestRef = useRef({
    props,
    viewMode,
    activeSnapshot,
    sessionCount: sessionChips.length,
  })
  latestRef.current = { props, viewMode, activeSnapshot, sessionCount: sessionChips.length }

  const invalidate = useCallback(() => loopRef.current?.invalidate(), [])

  const frame = useCallback((time: number): number | null => {
    const engine = engineRef.current!
    const { props: curProps, viewMode: curMode, activeSnapshot: curSnap, sessionCount } = latestRef.current
    const canvas = engine.canvas
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || engine.width < 2 || engine.height < 2) return null

    const dpr = Math.min(2, window.devicePixelRatio || 1)
    if (engine.dpr !== dpr) {
      engine.dpr = dpr
      clearNeuralSpriteCaches()
    }
    const pxW = Math.round(engine.width * dpr)
    const pxH = Math.round(engine.height * dpr)
    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW
      canvas.height = pxH
    }

    const viewport = { width: engine.width, height: engine.height }
    const isVisible = curProps.visible && !document.hidden
    const animated = isVisible && curProps.live && curProps.animationMode !== 'off'
    const dt = engine.lastTs ? Math.min(0.05, Math.max(0, (time - engine.lastTs) / 1000)) : 0.016
    engine.lastTs = time

    const goalTiltX = clampVal(engine.baseTiltX + engine.targetTiltX, -0.95, 0.95)
    const goalTiltY = engine.baseTiltY + engine.targetTiltY
    if (!animated) {
      engine.tiltX = goalTiltX
      engine.tiltY = goalTiltY
    } else {
      const tiltLerp = Math.min(1, dt * 8.5)
      engine.tiltX += (goalTiltX - engine.tiltX) * tiltLerp
      engine.tiltY += (goalTiltY - engine.tiltY) * tiltLerp
    }
    const tiltingCamera = animated && (Math.abs(goalTiltX - engine.tiltX) > 0.002 || Math.abs(goalTiltY - engine.tiltY) > 0.002)

    let hasMotion = false
    let hasMerges = false
    let pulsingCore = false

    if (curMode === 'all' && sessionCount > 1) {
      const overviewKey = `${viewport.width}x${viewport.height}|${curProps.sessions.map(s => `${s.id}:${curProps.teamSnapshots[s.id]?.updatedAt ?? 0}:${curProps.teamSnapshots[s.id]?.agents.length ?? 0}`).join(',')}`
      if (engine.overviewKey !== overviewKey) {
        engine.overviewCards = buildOverviewCards(curProps.sessions, curProps.teamSnapshots, viewport)
        engine.overviewKey = overviewKey
      }
      hasMotion = engine.overviewCards.some(c => c.model.hasMotion)
      const interval = neuralMotionInterval(hasMotion, { visible: isVisible, live: curProps.live, mode: curProps.animationMode })
      const motion: NeuralMotion = interval === null ? 'still' : curProps.animationMode === 'low' ? 'low' : 'full'
      if (interval !== null) engine.clock += dt * (curProps.animationSpeed ?? 1)

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      renderOverviewFrame(
        ctx,
        engine.overviewCards,
        viewport,
        engine.clock,
        motion,
        engine.hoverSessionId,
        curProps.selectedSessionId,
        dpr,
      )
      const next = time < engine.resizeUntil ? 16 : interval
      const stateTag = next === null ? 'idle' : 'running'
      if (canvas.dataset.loop !== stateTag) canvas.dataset.loop = stateTag
      if (next === null) engine.lastTs = 0
      return next
    }

    if (curMode === 'live' && sessionCount > 1) {
      const vpKey = `${viewport.width}x${viewport.height}`
      const needBuild =
        !engine.liveCosmos ||
        engine.liveViewportKey !== vpKey ||
        engine.liveSessionsRef !== curProps.sessions ||
        engine.liveSnapshotsRef !== curProps.teamSnapshots
      if (needBuild) {
        engine.liveCosmos = buildLiveCosmos(
          curProps.sessions,
          curProps.teamSnapshots,
          viewport,
          engine.liveStates,
          engine.clock,
          animated,
          engine.liveSlotOrder,
          engine.liveCosmos?.departing ?? [],
          Boolean(engine.liveCosmos),
        )
        engine.liveSlotOrder = engine.liveCosmos.slotOrder
        engine.liveViewportKey = vpKey
        engine.liveSessionsRef = curProps.sessions
        engine.liveSnapshotsRef = curProps.teamSnapshots
        engine.backdropKey = ''
      }

      const cosmos = engine.liveCosmos!
      if (!cosmos.systems.length && !cosmos.departing.length) {
        renderLiveStandbyFrame(ctx, viewport, dpr)
        if (canvas.dataset.loop !== 'idle') canvas.dataset.loop = 'idle'
        engine.lastTs = 0
        return null
      }

      hasMotion = cosmos.hasMotion
      hasMerges =
        cosmos.departing.length > 0 ||
        cosmos.systems.some(
          s => s.state.merges.length > 0 || s.state.emerges.length > 0 || s.state.leadEffects.length > 0,
        )
      pulsingCore = cosmos.systems.some(s => s.state.corePulse > 0.005)
      const hasGlide = cosmos.systems.some(s => Math.hypot(s.state.cx - s.targetCx, s.state.cy - s.targetCy) > 0.5)
      const interval = neuralMotionInterval(hasMotion, {
        visible: isVisible,
        live: curProps.live,
        mode: curProps.animationMode,
        hasMerges,
        animatingCamera: hasGlide || tiltingCamera,
        pulsingCore,
      })
      const motion: NeuralMotion = interval === null ? 'still' : curProps.animationMode === 'low' ? 'low' : 'full'
      if (interval !== null) engine.clock += dt * (curProps.animationSpeed ?? 1)

      const selTarget: LiveTarget | null =
        curProps.selectedSessionId && curProps.selectedAgentId
          ? { sessionId: curProps.selectedSessionId, nodeId: curProps.selectedAgentId }
          : null
      for (const sys of cosmos.systems) {
        sys.state.viewTiltX = engine.tiltX
        sys.state.viewTiltY = engine.tiltY
      }
      stepLiveCosmos(cosmos, dt * (curProps.animationSpeed ?? 1), motion, engine.hoverLive, selTarget)

      const sysSig = cosmos.systems
        .map(s => `${s.sessionId}:${Math.round(s.state.cx)},${Math.round(s.state.cy)},${Math.round(s.state.model.shell.r)}`)
        .join(';')
      const liveBackdropKey = `live|${pxW}x${pxH}|${sysSig}`
      if (engine.backdropKey !== liveBackdropKey) {
        engine.backdrop = sizeCanvas(engine.backdrop, pxW, pxH)
        const bgCtx = engine.backdrop.getContext('2d')!
        bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0)
        paintLiveCosmosBackdrop(bgCtx, cosmos)
        engine.backdropKey = liveBackdropKey
      }

      ctx.globalCompositeOperation = 'source-over'
      ctx.globalAlpha = 1
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.drawImage(engine.backdrop!, 0, 0)

      const { camera } = engine
      ctx.setTransform(dpr * camera.scale, 0, 0, dpr * camera.scale, camera.x * dpr, camera.y * dpr)
      engine.livePills = renderLiveCosmosFrame(ctx, cosmos, engine.clock, motion, engine.hoverLive, selTarget, dpr)

      const next = time < engine.resizeUntil ? 16 : interval
      const loopState = next === null ? 'idle' : 'running'
      if (canvas.dataset.loop !== loopState) canvas.dataset.loop = loopState
      if (next === null) engine.lastTs = 0
      return next
    }

    // Focus Mode (1 Neural Shell)
    if (!curSnap) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.fillStyle = NEURAL_PALETTE.bgMid
      ctx.fillRect(0, 0, engine.width, engine.height)
      if (canvas.dataset.loop !== 'idle') canvas.dataset.loop = 'idle'
      engine.lastTs = 0
      return null
    }

    const sizeChanged = !engine.renderState || engine.renderState.viewport.width !== viewport.width || engine.renderState.viewport.height !== viewport.height
    if (engine.snapshotRef !== curSnap || sizeChanged) {
      const prevState = engine.renderState
      const model = engine.snapshotRef === curSnap && prevState ? prevState.model : buildNeuralModel(curSnap)
      const nextState = layoutNeuralScene(model, viewport, prevState)
      if (engine.snapshotRef !== curSnap) {
        detectSettledTransitions(prevState, nextState, engine.clock, Boolean(prevState), animated)
      }
      engine.renderState = nextState
      engine.snapshotRef = curSnap
      engine.backdropKey = ''
    }

    const state = engine.renderState!
    state.viewTiltX = engine.tiltX
    state.viewTiltY = engine.tiltY
    hasMotion = state.model.hasMotion
    hasMerges = state.merges.length > 0 || state.emerges.length > 0 || state.leadEffects.length > 0
    pulsingCore = state.corePulse > 0.005

    const interval = neuralMotionInterval(hasMotion, {
      visible: isVisible,
      live: curProps.live,
      mode: curProps.animationMode,
      hasMerges,
      animatingCamera: tiltingCamera,
      pulsingCore,
    })
    const motion: NeuralMotion = interval === null ? 'still' : curProps.animationMode === 'low' ? 'low' : 'full'
    if (interval !== null) engine.clock += dt * (curProps.animationSpeed ?? 1)

    stepNeuralSimulation(state, dt * (curProps.animationSpeed ?? 1), motion, engine.hoverNodeId, curProps.selectedAgentId)

    const backdropKey = `${pxW}x${pxH}|${state.cx.toFixed(1)},${state.cy.toFixed(1)}|${state.model.shell.r}|${state.model.solo}|${state.model.hasSubLeads}|${state.model.leadBrand}`
    if (engine.backdropKey !== backdropKey) {
      engine.backdrop = sizeCanvas(engine.backdrop, pxW, pxH)
      const bgCtx = engine.backdrop.getContext('2d')!
      bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0)
      paintNeuralBackdrop(
        bgCtx,
        engine.width,
        engine.height,
        state.cx,
        state.cy,
        state.model.shell.r,
        state.rx,
        state.ry,
        state.model.solo,
        state.model.hasSubLeads,
        state.narrow,
        BRAND_META[state.model.leadBrand].primary,
      )
      engine.backdropKey = backdropKey
    }

    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.drawImage(engine.backdrop!, 0, 0)

    const { camera } = engine
    ctx.setTransform(dpr * camera.scale, 0, 0, dpr * camera.scale, camera.x * dpr, camera.y * dpr)
    engine.pills = renderNeuralFrame(ctx, state, engine.clock, motion, engine.hoverNodeId, curProps.selectedAgentId, dpr)

    const next = time < engine.resizeUntil ? 16 : interval
    const loopState = next === null ? 'idle' : 'running'
    if (canvas.dataset.loop !== loopState) canvas.dataset.loop = loopState
    if (next === null) engine.lastTs = 0
    return next
  }, [])

  useEffect(() => {
    const loop = createDemandLoop({
      request: cb => window.requestAnimationFrame(cb),
      cancel: id => window.cancelAnimationFrame(id),
      delay: (cb, ms) => window.setTimeout(cb, ms),
      clear: id => window.clearTimeout(id),
    }, frame)
    loopRef.current = loop
    const engine = engineRef.current!
    engine.canvas = canvasRef.current

    const handleVisible = () => {
      const shown = latestRef.current.props.visible && !document.hidden
      loop.setVisible(shown)
      if (shown) {
        engine.lastTs = 0
        loop.invalidate()
      } else if (engine.canvas) {
        engine.canvas.dataset.loop = 'idle'
      }
    }
    const handleRedraw = () => {
      engine.backdropKey = ''
      loop.invalidate()
    }
    const observer = new ResizeObserver(entries => {
      const rect = entries[entries.length - 1].contentRect
      if (rect.width === engine.width && rect.height === engine.height) return
      engine.width = rect.width
      engine.height = rect.height
      engine.resizeUntil = performance.now() + RESIZE_SETTLE_MS
      loop.invalidate()
    })
    if (stageRef.current) {
      engine.width = stageRef.current.clientWidth
      engine.height = stageRef.current.clientHeight
      observer.observe(stageRef.current)
    }
    window.addEventListener('resize', handleRedraw)
    document.addEventListener('visibilitychange', handleVisible)
    const canvas = engine.canvas
    canvas?.addEventListener('contextrestored', handleRedraw)
    handleVisible()

    return () => {
      observer.disconnect()
      window.removeEventListener('resize', handleRedraw)
      document.removeEventListener('visibilitychange', handleVisible)
      canvas?.removeEventListener('contextrestored', handleRedraw)
      loop.dispose()
      loopRef.current = null
    }
  }, [frame])

  useEffect(() => {
    const shown = visible && !document.hidden
    loopRef.current?.setVisible(shown)
    if (shown) invalidate()
    else if (engineRef.current?.canvas) engineRef.current.canvas.dataset.loop = 'idle'
  }, [activeSnapshot, live, visible, animationMode, selectedAgentId, selectedSessionId, viewMode, sessions, teamSnapshots, invalidate])

  const resetCamera = useCallback(() => {
    const engine = engineRef.current!
    engine.camera = { ...DEFAULT_CAMERA }
    engine.baseTiltX = 0
    engine.baseTiltY = 0
    invalidate()
  }, [invalidate])

  useEffect(() => {
    if (fitTrigger) resetCamera()
  }, [fitTrigger, resetCamera])

  useEffect(() => {
    setHoveredTipNode(null)
    if (engineRef.current) {
      engineRef.current.hoverLive = null
      engineRef.current.hoverNodeId = null
      engineRef.current.hoverSessionId = null
    }
    if (viewMode === 'all') setMenuOpen(false)
  }, [viewMode])

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDownOutside = (event: PointerEvent) => {
      if (!hudRef.current?.contains(event.target as Node)) setMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDownOutside)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDownOutside)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const onWheel = (event: WheelEvent) => {
      if (latestRef.current.viewMode === 'all') return
      event.preventDefault()
      const engine = engineRef.current!
      const rect = canvas.getBoundingClientRect()
      const cx = event.clientX - rect.left
      const cy = event.clientY - rect.top
      const { camera } = engine
      if (event.ctrlKey || event.metaKey || Math.abs(event.deltaY) >= Math.abs(event.deltaX)) {
        const factor = event.deltaY > 0 ? 0.92 : 1.09
        const nextScale = clampVal(camera.scale * factor, MIN_ZOOM, MAX_ZOOM)
        engine.camera = {
          scale: nextScale,
          x: cx - ((cx - camera.x) * nextScale) / camera.scale,
          y: cy - ((cy - camera.y) * nextScale) / camera.scale,
        }
      } else {
        engine.camera = { ...camera, x: camera.x - event.deltaX, y: camera.y - event.deltaY }
      }
      invalidate()
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [invalidate])

  /* ------------------------------------------------------------ pointer interactions */

  const dragRef = useRef<{
    x: number
    y: number
    camX: number
    camY: number
    baseTiltX: number
    baseTiltY: number
    orbit: boolean
    moved: boolean
  } | null>(null)

  const syncHoverTipFromState = useCallback((state: NeuralRenderState | null, nodeId: string | null, sessionTitle: string | null = null) => {
    const engine = engineRef.current!
    if (!nodeId || !state) {
      setHoveredTipNode(null)
      return
    }
    const node = state.model.byId.get(nodeId)
    if (!node || node.decorative) {
      setHoveredTipNode(null)
      return
    }
    const parentName = node.parentId ? (state.model.byId.get(node.parentId)?.name ?? null) : null
    const sx = node.x * engine.camera.scale + engine.camera.x
    const sy = node.y * engine.camera.scale + engine.camera.y
    setHoveredTipNode({ node, parentName, sessionId: state.model.sessionId, sessionTitle, screenX: sx, screenY: sy })
  }, [])

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const engine = engineRef.current!
    dragRef.current = {
      x: event.clientX,
      y: event.clientY,
      camX: engine.camera.x,
      camY: engine.camera.y,
      baseTiltX: engine.baseTiltX,
      baseTiltY: engine.baseTiltY,
      orbit: event.shiftKey,
      moved: false,
    }
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const engine = engineRef.current!
    const rect = event.currentTarget.getBoundingClientRect()
    const px = event.clientX - rect.left
    const py = event.clientY - rect.top
    const drag = dragRef.current

    if (drag) {
      const dx = event.clientX - drag.x
      const dy = event.clientY - drag.y
      if (!drag.moved && Math.hypot(dx, dy) >= DRAG_SLOP && viewMode !== 'all') drag.moved = true
      if (drag.moved) {
        event.currentTarget.style.cursor = 'grabbing'
        if (drag.orbit) {
          engine.baseTiltY = drag.baseTiltY + dx * 0.008
          engine.baseTiltX = clampVal(drag.baseTiltX + dy * 0.008, -0.85, 0.85)
        } else {
          engine.camera = { ...engine.camera, x: drag.camX + dx, y: drag.camY + dy }
        }
        setHoveredTipNode(null)
        invalidate()
        return
      }
    }

    if (viewMode === 'all' && sessionChips.length > 1) {
      const sid = hitOverviewSession(engine.overviewCards, px, py)
      event.currentTarget.style.cursor = sid ? 'pointer' : 'default'
      if (engine.hoverSessionId !== sid) {
        engine.hoverSessionId = sid
        invalidate()
      }
      return
    }

    if (engine.width > 1 && engine.height > 1) {
      const nextTY = clampVal(((px / engine.width) - 0.5) * 0.52, -0.28, 0.28)
      const nextTX = clampVal(-((py / engine.height) - 0.5) * 0.44, -0.28, 0.28)
      if (Math.abs(nextTX - engine.targetTiltX) > 0.005 || Math.abs(nextTY - engine.targetTiltY) > 0.005) {
        engine.targetTiltX = nextTX
        engine.targetTiltY = nextTY
        invalidate()
      }
    }

    const wx = (px - engine.camera.x) / engine.camera.scale
    const wy = (py - engine.camera.y) / engine.camera.scale

    if (viewMode === 'live' && sessionChips.length > 1) {
      const cosmos = engine.liveCosmos
      if (!cosmos) return
      const hit = hitLiveCosmos(cosmos, wx, wy, engine.livePills)
      event.currentTarget.style.cursor = hit ? 'pointer' : 'grab'
      const prevHit = engine.hoverLive
      const changed = prevHit?.sessionId !== hit?.sessionId || prevHit?.nodeId !== hit?.nodeId
      engine.hoverLive = hit
      if (hit?.nodeId) {
        const sys = cosmos.systems.find(s => s.sessionId === hit.sessionId)
        syncHoverTipFromState(sys?.state ?? null, hit.nodeId, cosmos.systems.length > 1 ? (sys?.title ?? null) : null)
      } else {
        setHoveredTipNode(null)
      }
      if (changed) invalidate()
      return
    }

    const state = engine.renderState
    if (!state) return
    const hitId = hitNeuralNode(state, wx, wy, engine.pills)
    event.currentTarget.style.cursor = hitId ? 'pointer' : 'grab'
    if (engine.hoverNodeId !== hitId) {
      engine.hoverNodeId = hitId
      syncHoverTipFromState(state, hitId)
      invalidate()
    } else if (hitId) {
      syncHoverTipFromState(state, hitId)
    }
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current
    dragRef.current = null
    if (!drag || drag.moved || event.type !== 'pointerup') return

    const engine = engineRef.current!
    const rect = event.currentTarget.getBoundingClientRect()
    const px = event.clientX - rect.left
    const py = event.clientY - rect.top

    if (viewMode === 'all' && sessionChips.length > 1) {
      const sid = hitOverviewSession(engine.overviewCards, px, py)
      if (sid) {
        engine.hoverSessionId = null
        props.onSelectSession(sid)
        props.onSelect(null)
        applyViewMode('focus')
        resetCamera()
      }
      return
    }

    const wx = (px - engine.camera.x) / engine.camera.scale
    const wy = (py - engine.camera.y) / engine.camera.scale

    if (viewMode === 'live' && sessionChips.length > 1) {
      const cosmos = engine.liveCosmos
      if (!cosmos) return
      const hit = hitLiveCosmos(cosmos, wx, wy, engine.livePills)
      if (hit?.nodeId) {
        if (hit.sessionId !== selectedSessionId) onSelectSession(hit.sessionId)
        props.onSelect(hit.nodeId === selectedAgentId && hit.sessionId === selectedSessionId ? null : hit.nodeId)
      } else if (hit) {
        if (hit.sessionId !== selectedSessionId) onSelectSession(hit.sessionId)
        props.onSelect(null)
      } else {
        props.onSelect(null)
      }
      return
    }

    const state = engine.renderState
    if (!state) return
    const hitId = hitNeuralNode(state, wx, wy, engine.pills)
    props.onSelect(hitId && hitId !== selectedAgentId ? hitId : null)
  }

  const onPointerLeave = () => {
    dragRef.current = null
    const engine = engineRef.current!
    const hadTilt = engine.targetTiltX !== 0 || engine.targetTiltY !== 0
    engine.targetTiltX = 0
    engine.targetTiltY = 0
    if (hadTilt || engine.hoverNodeId !== null || engine.hoverSessionId !== null || engine.hoverLive !== null) {
      engine.hoverNodeId = null
      engine.hoverSessionId = null
      engine.hoverLive = null
      setHoveredTipNode(null)
      invalidate()
    }
  }

  const handleJump = () => {
    if (!globalWaiting) return
    setMenuOpen(false)
    if (globalWaiting.sessionId !== selectedSessionId) {
      onSelectSession(globalWaiting.sessionId)
      props.onSelect(globalWaiting.nodes[0].id)
      applyViewMode('focus')
      resetCamera()
      return
    }
    const list = globalWaiting.nodes
    const curIdx = list.findIndex(n => n.id === selectedAgentId)
    const next = list[(curIdx + 1) % list.length]
    props.onSelect(next.id)
    applyViewMode('focus')
    invalidate()
  }

  const workingChips = useMemo(() => sessionChips.filter(ch => ch.hasMotion), [sessionChips])
  const liveLinkedIds = useMemo(() => {
    const linked = new Set<string>()
    if (!workingChips.length) return linked
    const activeIds = new Set(workingChips.map(ch => ch.id))
    const knownIds = new Set(sessionChips.map(ch => ch.id))
    for (const ch of workingChips) {
      const snap = teamSnapshots[ch.id]
      for (const link of snap?.crossLinks ?? []) {
        if (link.fromSessionId === link.toSessionId) continue
        if (link.fromSessionId === ch.id && !activeIds.has(link.toSessionId) && knownIds.has(link.toSessionId)) {
          linked.add(link.toSessionId)
        }
        if (link.toSessionId === ch.id && link.kind !== 'read' && !activeIds.has(link.fromSessionId) && knownIds.has(link.fromSessionId)) {
          linked.add(link.fromSessionId)
        }
      }
    }
    return linked
  }, [workingChips, sessionChips, teamSnapshots])

  const statItems = useMemo(() => {
    const items: { key: string; label: string; color: string }[] = []
    if (viewMode === 'live' && sessionChips.length > 1) {
      if (!workingChips.length) {
        items.push({ key: 'live-idle', label: 'all quiet · standby', color: NEURAL_PALETTE.muted })
        return items
      }
      let working = 0, needsYou = 0, returning = 0, failed = 0, settled = 0
      for (const ch of workingChips) {
        working += ch.counts.working
        needsYou += ch.counts.needsYou
        returning += ch.counts.returning
        failed += ch.counts.failed
        settled += ch.counts.settled
      }
      const activeLeads = workingChips.filter(ch => ch.leadActive).length
      if (working) items.push({ key: 'working', label: `${working} working`, color: NEURAL_PALETTE.run })
      else if (activeLeads > 0) items.push({
        key: 'live-lead',
        label: activeLeads === 1 ? 'lead working' : `${activeLeads} leads working`,
        color: NEURAL_PALETTE.run,
      })
      if (needsYou) items.push({ key: 'needsYou', label: `${needsYou} needs you`, color: NEURAL_PALETTE.ask })
      if (returning) items.push({ key: 'returning', label: `${returning} returning`, color: NEURAL_PALETTE.sent })
      if (failed) items.push({ key: 'failed', label: `${failed} failed`, color: NEURAL_PALETTE.fail })
      if (settled) items.push({ key: 'settled', label: `${settled} settled`, color: NEURAL_PALETTE.settle })
      if (liveLinkedIds.size > 0) items.push({
        key: 'live-linked',
        label: `+${liveLinkedIds.size} linked`,
        color: NEURAL_PALETTE.call,
      })
      if (!items.length) items.push({ key: 'live-fallback', label: `${workingChips.length} active`, color: NEURAL_PALETTE.run })
      return items
    }
    if (viewMode === 'all' && sessionChips.length > 1) {
      let working = 0, needsYou = 0, returning = 0, failed = 0, settled = 0, activeLeads = 0
      for (const ch of sessionChips) {
        working += ch.counts.working
        needsYou += ch.counts.needsYou
        returning += ch.counts.returning
        failed += ch.counts.failed
        settled += ch.counts.settled
        if (ch.leadActive) activeLeads++
      }
      if (working) items.push({ key: 'working', label: `${working} working`, color: NEURAL_PALETTE.run })
      else if (activeLeads > 0) items.push({
        key: 'all-lead',
        label: activeLeads === 1 ? '1 lead working' : `${activeLeads} leads working`,
        color: NEURAL_PALETTE.run,
      })
      if (needsYou) items.push({ key: 'needsYou', label: `${needsYou} needs you`, color: NEURAL_PALETTE.ask })
      if (returning) items.push({ key: 'returning', label: `${returning} returning`, color: NEURAL_PALETTE.sent })
      if (failed) items.push({ key: 'failed', label: `${failed} failed`, color: NEURAL_PALETTE.fail })
      if (settled) items.push({ key: 'settled', label: `${settled} settled`, color: NEURAL_PALETTE.settle })
      if (!items.length) {
        const anyActive = sessionChips.some(ch => ch.hasMotion)
        items.push({
          key: 'all-idle',
          label: anyActive ? 'active leads' : 'all idle',
          color: anyActive ? NEURAL_PALETTE.run : NEURAL_PALETTE.muted,
        })
      }
      return items
    }
    if (!hudModel) return []
    const c = hudModel.counts
    if (c.working) items.push({ key: 'working', label: `${c.working} working`, color: NEURAL_PALETTE.run })
    else if (hudModel.leadActive && !c.needsYou && !c.returning) items.push({
      key: 'lead-working',
      label: hudModel.lead.status === 'thinking' ? 'lead thinking' : 'lead working',
      color: NEURAL_PALETTE.run,
    })
    if (c.needsYou) items.push({ key: 'needsYou', label: `${c.needsYou} needs you`, color: NEURAL_PALETTE.ask })
    if (c.returning) items.push({ key: 'returning', label: `${c.returning} returning`, color: NEURAL_PALETTE.sent })
    if (c.failed) items.push({ key: 'failed', label: `${c.failed} failed`, color: NEURAL_PALETTE.fail })
    if (c.settled) items.push({ key: 'settled', label: `${c.settled} settled`, color: NEURAL_PALETTE.settle })
    if (!items.length) {
      items.push({
        key: 'solo',
        label: hudModel.hasMotion ? 'solo lead active' : 'solo lead · idle',
        color: hudModel.hasMotion ? NEURAL_PALETTE.run : NEURAL_PALETTE.muted,
      })
    }
    return items
  }, [hudModel, sessionChips, viewMode, workingChips, liveLinkedIds])

  const tipStyle = useMemo(() => {
    if (!hoveredTipNode || viewMode === 'all') return { display: 'none' } as const
    const w = engineRef.current?.width || 380
    const h = engineRef.current?.height || 400
    const tw = tipRef.current?.offsetWidth || 230
    const th = tipRef.current?.offsetHeight || 110
    let left = hoveredTipNode.screenX + 16
    if (left + tw > w - 8) left = hoveredTipNode.screenX - 16 - tw
    if (left < 8) left = clampVal(hoveredTipNode.screenX - tw / 2, 8, Math.max(8, w - tw - 8))
    let top = hoveredTipNode.screenY + 16
    if (top + th > h - 8) top = hoveredTipNode.screenY - 16 - th
    top = clampVal(top, 8, Math.max(8, h - th - 8))
    const n = hoveredTipNode.node
    const accent =
      n.kind === 'dust'
        ? n.status === 'failed'
          ? NEURAL_PALETTE.fail
          : n.brand !== 'generic'
          ? BRAND_META[n.brand].primary
          : n.runtime
          ? RUNTIME_COLORS[n.runtime]
          : NEURAL_PALETTE.settle
        : n.kind === 'lead'
        ? BRAND_META[n.brand].primary
        : statusColor(n.status)
    return { display: 'block' as const, left: `${Math.round(left)}px`, top: `${Math.round(top)}px`, borderColor: `${accent}88` }
  }, [hoveredTipNode, viewMode])

  const waitingButton = globalWaiting?.nodes[0]
  const liveHasWait = workingChips.some(ch => ch.needsYou > 0)
  const activeDotColor =
    viewMode === 'live' && sessionChips.length > 1
      ? liveHasWait
        ? NEURAL_PALETTE.ask
        : workingChips.length > 0
        ? NEURAL_PALETTE.run
        : NEURAL_PALETTE.muted
      : hudModel?.counts.needsYou
      ? NEURAL_PALETTE.ask
      : hudModel?.hasMotion
      ? NEURAL_PALETTE.run
      : NEURAL_PALETTE.muted
  const selectedChipId = hudModel?.sessionId ?? selectedSessionId
  const triggerLabel =
    viewMode === 'live' && sessionChips.length > 1
      ? workingChips.length > 0
        ? `Live · ${workingChips.length} Working`
        : 'Live · Standby'
      : hudModel?.title ?? 'Waiting for team'

  return (
    <div className="af-ns" data-view-mode={viewMode}>
      <div className="af-ns-hud" ref={hudRef}>
        <div className="af-ns-head">
          {viewMode !== 'all' && sessionChips.length > 1 ? (
            <button
              type="button"
              className="af-ns-session-trigger"
              aria-haspopup="listbox"
              aria-expanded={menuOpen}
              title={triggerLabel}
              onClick={() => setMenuOpen(open => !open)}
            >
              <span className="af-ns-chip-dot" style={{ background: activeDotColor }} aria-hidden="true" />
              <span className="af-ns-session-trigger-title">{triggerLabel}</span>
              <span className="af-ns-session-trigger-count">{sessionChips.length}</span>
              <span className="af-ns-caret" aria-hidden="true">{menuOpen ? '▴' : '▾'}</span>
            </button>
          ) : (
            <div className="af-ns-title" title={hudModel?.title ?? 'T3 Teams'}>
              {viewMode === 'all' && sessionChips.length > 1
                ? `All Teams · ${sessionChips.length} Neural Shells`
                : hudModel?.title ?? 'Waiting for team'}
            </div>
          )}
          <ul className="af-ns-stats" aria-label="Team status summary">
            {statItems.map(item => (
              <li key={item.key} style={{ color: item.color }}>
                <i style={{ background: item.color }} aria-hidden="true" />
                <span>{item.label}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="af-ns-actions">
          {waitingButton && (
            <button type="button" className="af-ns-jump" onClick={handleJump} aria-label={`${waitingButton.name} needs you. Jump`}>
              <span aria-hidden="true">▲</span>
              <span className="af-ns-jump-name">{waitingButton.name}</span>
              <span>· Jump{globalWaiting.nodes.length > 1 ? ` (+${globalWaiting.nodes.length - 1})` : ''}</span>
            </button>
          )}
          {props.onOpenInBoard && (selectedChipId || activeSnapshot) && (
            <button
              type="button"
              className="af-ns-board-btn"
              title="Open selected session in Board"
              onClick={() => props.onOpenInBoard!(selectedChipId ?? activeSnapshot!.sessionId, selectedAgentId)}
            >
              Board ↗
            </button>
          )}
          {sessionChips.length > 1 && (
            <div className="af-ns-view-switch" role="group" aria-label="Session view">
              <button type="button" aria-pressed={viewMode === 'live'} onClick={() => { applyViewMode('live'); setMenuOpen(false); resetCamera() }}>Live</button>
              <button type="button" aria-pressed={viewMode === 'focus'} onClick={() => { applyViewMode('focus'); setMenuOpen(false); resetCamera() }}>Focus</button>
              <button type="button" aria-pressed={viewMode === 'all'} onClick={() => { applyViewMode('all'); setMenuOpen(false) }}>All</button>
            </div>
          )}
        </div>

        {menuOpen && viewMode !== 'all' && sessionChips.length > 1 && (
          <div className="af-ns-dropdown" role="listbox" aria-label="T3 sessions">
            <button
              type="button"
              role="option"
              aria-selected={viewMode === 'live'}
              className="af-ns-option"
              onClick={() => {
                setMenuOpen(false)
                applyViewMode('live')
                resetCamera()
              }}
            >
              <span className="af-ns-chip-dot" style={{ background: workingChips.length ? NEURAL_PALETTE.run : NEURAL_PALETTE.muted }} aria-hidden="true" />
              <span className="af-ns-option-title">Live · Combined Working Leads</span>
              <span className="af-ns-option-meta" style={{ color: workingChips.length ? NEURAL_PALETTE.run : NEURAL_PALETTE.muted }}>
                {workingChips.length > 0
                  ? `${workingChips.length} working${liveLinkedIds.size > 0 ? ` · +${liveLinkedIds.size} linked` : ''}`
                  : 'standby'}
              </span>
            </button>
            {sessionChips.map(chip => {
              const dotColor = chip.needsYou > 0 ? NEURAL_PALETTE.ask : chip.hasMotion ? NEURAL_PALETTE.run : NEURAL_PALETTE.muted
              const meta = chip.needsYou > 0
                ? `▲ ${chip.needsYou}`
                : chip.counts.working > 0
                ? `${chip.counts.working} working`
                : chip.leadActive
                ? (chip.leadStatus === 'thinking' ? 'lead thinking' : 'lead working')
                : chip.counts.returning > 0
                ? `${chip.counts.returning} returning`
                : chip.counts.failed > 0 && !chip.counts.settled
                ? `${chip.counts.failed} failed`
                : chip.counts.settled > 0
                ? `${chip.counts.settled} settled`
                : 'idle'
              const metaColor = chip.needsYou > 0
                ? NEURAL_PALETTE.ask
                : chip.counts.working > 0 || chip.leadActive
                ? NEURAL_PALETTE.run
                : chip.counts.failed > 0 && !chip.counts.settled
                ? NEURAL_PALETTE.fail
                : NEURAL_PALETTE.muted
              return (
                <button
                  key={chip.id}
                  type="button"
                  role="option"
                  aria-selected={viewMode === 'focus' && chip.id === selectedChipId}
                  className="af-ns-option"
                  data-attention={chip.needsYou > 0 ? 'true' : undefined}
                  title={chip.title}
                  onClick={() => {
                    setMenuOpen(false)
                    applyViewMode('focus')
                    if (chip.id !== selectedChipId) {
                      onSelectSession(chip.id)
                      props.onSelect(null)
                    }
                    resetCamera()
                  }}
                >
                  <span className="af-ns-chip-dot" style={{ background: dotColor }} aria-hidden="true" />
                  <span className="af-ns-option-title">{chip.title}</span>
                  <span className="af-ns-option-meta" style={{ color: metaColor }}>{meta}</span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      <div className="af-ns-stage" ref={stageRef}>
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={`Neural Shell constellation of ${hudModel?.title ?? 'T3 team'}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onPointerLeave={onPointerLeave}
          onDoubleClick={event => {
            const engine = engineRef.current!
            const rect = event.currentTarget.getBoundingClientRect()
            const { camera } = engine
            const wx = (event.clientX - rect.left - camera.x) / camera.scale
            const wy = (event.clientY - rect.top - camera.y) / camera.scale
            if (viewMode === 'live' && sessionChips.length > 1) {
              const cosmos = engine.liveCosmos
              if (!cosmos) return
              const hit = hitLiveCosmos(cosmos, wx, wy, engine.livePills)
              if (hit) {
                const sys = cosmos.systems.find(s => s.sessionId === hit.sessionId)
                if (!hit.nodeId || hit.nodeId === sys?.state.model.lead.id) {
                  props.onSelectSession(hit.sessionId)
                  props.onSelect(null)
                  applyViewMode('focus')
                  resetCamera()
                }
              } else {
                resetCamera()
              }
              return
            }
            const state = engine.renderState
            if (!state) return
            if (!hitNeuralNode(state, wx, wy, engine.pills)) resetCamera()
          }}
        />
        {viewMode === 'live' && sessionChips.length > 1 && workingChips.length === 0 && (
          <div className="af-ns-standby" role="status">
            <div className="af-ns-standby-card">
              <div className="af-ns-standby-title">All quiet</div>
              <div className="af-ns-standby-sub">{sessionChips.length} idle teams · live teams appear automatically</div>
              <div className="af-ns-standby-actions">
                <button
                  type="button"
                  onClick={() => {
                    const latest = [...sessionChips].sort((a, b) => b.updatedAt - a.updatedAt)[0]
                    if (latest) onSelectSession(latest.id)
                    applyViewMode('focus')
                    resetCamera()
                  }}
                >
                  Latest (Focus)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    applyViewMode('all')
                    resetCamera()
                  }}
                >
                  All ({sessionChips.length})
                </button>
              </div>
            </div>
          </div>
        )}
        <div className="af-ns-tip" ref={tipRef} style={tipStyle} role="tooltip">
          {hoveredTipNode && (() => {
            const n = hoveredTipNode.node
            const accent =
              n.kind === 'dust'
                ? n.status === 'failed'
                  ? NEURAL_PALETTE.fail
                  : n.brand !== 'generic'
                  ? BRAND_META[n.brand].primary
                  : n.runtime
                  ? RUNTIME_COLORS[n.runtime]
                  : NEURAL_PALETTE.settle
                : n.kind === 'lead'
                ? BRAND_META[n.brand].primary
                : statusColor(n.status)
            const relays = (teamSnapshots[hoveredTipNode.sessionId]?.crossLinks ?? []).filter(
              link => (link.fromSessionId === hoveredTipNode.sessionId && link.fromAgentId === n.id)
                || (link.toSessionId === hoveredTipNode.sessionId && link.toAgentId === n.id),
            )
            return (
              <>
                <div className="af-ns-tip-name">{n.name}</div>
                <div className="af-ns-tip-status" style={{ color: accent }}>
                  <i style={{ background: accent }} aria-hidden="true" />
                  <span>{(n.kind === 'lead' ? 'Lead · ' : '') + neuralStatusText(n)}</span>
                </div>
                {hoveredTipNode.sessionTitle && (
                  <div className="af-ns-tip-row">Team <span>{hoveredTipNode.sessionTitle}</span></div>
                )}
                {hoveredTipNode.parentName && (
                  <div className="af-ns-tip-row">Reports to <span>{hoveredTipNode.parentName}</span></div>
                )}
                {relays.slice(0, 2).map((relay, idx) => {
                  const outgoing = relay.fromSessionId === hoveredTipNode.sessionId && relay.fromAgentId === n.id
                  const otherSession = outgoing ? relay.toSessionId : relay.fromSessionId
                  const otherAgentId = outgoing ? relay.toAgentId : relay.fromAgentId
                  const otherSnap = teamSnapshots[otherSession]
                  const otherTeam = otherSnap?.title || teamTitle(otherSession)
                  const otherAgent = otherSnap?.agents.find(a => a.id === otherAgentId)?.name
                  const label = outgoing
                    ? `${relay.kind} → ${otherAgent ? `${otherAgent} (${otherTeam})` : otherTeam}`
                    : `${relay.kind} ← ${otherTeam}`
                  return (
                    <div key={`${otherSession}-${otherAgentId}-${idx}`} className="af-ns-tip-row">
                      Relay <span style={{ color: '#f7dca0' }}>{label}</span>
                    </div>
                  )
                })}
                <div className="af-ns-tip-row">
                  Runtime <span>{n.brand !== 'generic' ? BRAND_META[n.brand].label : (n.runtime ?? 'unknown')}</span>
                  {n.model ? <> · Model <span>{formatModelName(n.model)}</span></> : null}
                </div>
                <div className="af-ns-tip-row">Tool calls <span>{n.tools}</span></div>
                {n.status === 'received' && (
                  <div className="af-ns-tip-row">Result <span>received by {hoveredTipNode.parentName ?? 'parent'}</span></div>
                )}
                {isAskStatus(n.status) && (
                  <div className="af-ns-tip-row">Request <span>{n.status === 'waiting_input' ? 'answer' : (n.requestKind || 'approval')}</span> — open in T3</div>
                )}
                {n.kids.length > 0 && (
                  <div className="af-ns-tip-row">Delegates <span>{n.kids.length}</span></div>
                )}
                {n.task && (
                  <div className="af-ns-tip-task">“{n.task.length > 140 ? `${n.task.slice(0, 139)}…` : n.task}”</div>
                )}
              </>
            )
          })()}
        </div>
      </div>
    </div>
  )
}

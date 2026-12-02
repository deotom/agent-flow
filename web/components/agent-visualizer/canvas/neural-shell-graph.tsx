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
import type { AnimationMode } from '@/lib/viewer-preferences'
import {
  NEURAL_PALETTE,
  RUNTIME_COLORS,
  buildNeuralModel,
  buildOverviewCards,
  clearNeuralSpriteCaches,
  detectSettledTransitions,
  hitNeuralNode,
  hitOverviewSession,
  isAskStatus,
  layoutNeuralScene,
  neuralMotionInterval,
  neuralStatusText,
  paintNeuralBackdrop,
  renderNeuralFrame,
  renderOverviewFrame,
  statusColor,
  stepNeuralSimulation,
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
  camera: NeuralCamera
  hoverNodeId: string | null
  hoverSessionId: string | null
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
  camera: { ...DEFAULT_CAMERA },
  hoverNodeId: null,
  hoverSessionId: null,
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

  const [viewMode, setViewMode] = useState<'focus' | 'all'>('focus')
  const [menuOpen, setMenuOpen] = useState(false)
  const [hoveredTipNode, setHoveredTipNode] = useState<{
    node: NeuralNode
    parentName: string | null
    screenX: number
    screenY: number
  } | null>(null)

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
    hasMotion = state.model.hasMotion
    hasMerges = state.merges.length > 0
    pulsingCore = state.corePulse > 0.005

    const interval = neuralMotionInterval(hasMotion, {
      visible: isVisible,
      live: curProps.live,
      mode: curProps.animationMode,
      hasMerges,
      pulsingCore,
    })
    const motion: NeuralMotion = interval === null ? 'still' : curProps.animationMode === 'low' ? 'low' : 'full'
    if (interval !== null) engine.clock += dt * (curProps.animationSpeed ?? 1)

    stepNeuralSimulation(state, dt * (curProps.animationSpeed ?? 1), motion, engine.hoverNodeId, curProps.selectedAgentId)

    const backdropKey = `${pxW}x${pxH}|${state.cx.toFixed(1)},${state.cy.toFixed(1)}|${state.model.shell.r}|${state.model.solo}|${state.model.hasSubLeads}`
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
      )
      engine.backdropKey = backdropKey
    }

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
    engineRef.current!.camera = { ...DEFAULT_CAMERA }
    invalidate()
  }, [invalidate])

  useEffect(() => {
    if (fitTrigger) resetCamera()
  }, [fitTrigger, resetCamera])

  useEffect(() => {
    if (viewMode === 'all') {
      setHoveredTipNode(null)
      setMenuOpen(false)
    }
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
      if (latestRef.current.viewMode !== 'focus') return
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

  const dragRef = useRef<{ x: number; y: number; camX: number; camY: number; moved: boolean } | null>(null)

  const syncHoverTip = useCallback((nodeId: string | null) => {
    const engine = engineRef.current!
    const state = engine.renderState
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
    setHoveredTipNode({ node, parentName, screenX: sx, screenY: sy })
  }, [])

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const { camera } = engineRef.current!
    dragRef.current = { x: event.clientX, y: event.clientY, camX: camera.x, camY: camera.y, moved: false }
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
      if (!drag.moved && Math.hypot(dx, dy) >= DRAG_SLOP && viewMode === 'focus') drag.moved = true
      if (drag.moved) {
        event.currentTarget.style.cursor = 'grabbing'
        engine.camera = { ...engine.camera, x: drag.camX + dx, y: drag.camY + dy }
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

    const state = engine.renderState
    if (!state) return
    const wx = (px - engine.camera.x) / engine.camera.scale
    const wy = (py - engine.camera.y) / engine.camera.scale
    const hitId = hitNeuralNode(state, wx, wy, engine.pills)
    event.currentTarget.style.cursor = hitId ? 'pointer' : 'grab'
    if (engine.hoverNodeId !== hitId) {
      engine.hoverNodeId = hitId
      syncHoverTip(hitId)
      invalidate()
    } else if (hitId) {
      syncHoverTip(hitId)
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
        setViewMode('focus')
        resetCamera()
      }
      return
    }

    const state = engine.renderState
    if (!state) return
    const wx = (px - engine.camera.x) / engine.camera.scale
    const wy = (py - engine.camera.y) / engine.camera.scale
    const hitId = hitNeuralNode(state, wx, wy, engine.pills)
    props.onSelect(hitId && hitId !== selectedAgentId ? hitId : null)
  }

  const onPointerLeave = () => {
    dragRef.current = null
    const engine = engineRef.current!
    if (engine.hoverNodeId !== null || engine.hoverSessionId !== null) {
      engine.hoverNodeId = null
      engine.hoverSessionId = null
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
      setViewMode('focus')
      resetCamera()
      return
    }
    const list = globalWaiting.nodes
    const curIdx = list.findIndex(n => n.id === selectedAgentId)
    const next = list[(curIdx + 1) % list.length]
    props.onSelect(next.id)
    setViewMode('focus')
    invalidate()
  }

  const statItems = useMemo(() => {
    const items: { key: string; label: string; color: string }[] = []
    if (viewMode === 'all' && sessionChips.length > 1) {
      let working = 0, needsYou = 0, returning = 0, failed = 0, settled = 0
      for (const ch of sessionChips) {
        working += ch.counts.working
        needsYou += ch.counts.needsYou
        returning += ch.counts.returning
        failed += ch.counts.failed
        settled += ch.counts.settled
      }
      if (working) items.push({ key: 'working', label: `${working} working`, color: NEURAL_PALETTE.run })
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
  }, [hudModel, sessionChips, viewMode])

  const tipStyle = useMemo(() => {
    if (!hoveredTipNode || viewMode !== 'focus') return { display: 'none' } as const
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
    const accent = n.kind === 'dust' ? (n.runtime ? RUNTIME_COLORS[n.runtime] : NEURAL_PALETTE.settle) : n.kind === 'lead' ? NEURAL_PALETTE.lead : statusColor(n.status)
    return { display: 'block' as const, left: `${Math.round(left)}px`, top: `${Math.round(top)}px`, borderColor: `${accent}88` }
  }, [hoveredTipNode, viewMode])

  const waitingButton = globalWaiting?.nodes[0]
  const activeDotColor = hudModel?.counts.needsYou
    ? NEURAL_PALETTE.ask
    : hudModel?.hasMotion
    ? NEURAL_PALETTE.run
    : NEURAL_PALETTE.muted
  const selectedChipId = hudModel?.sessionId ?? selectedSessionId

  return (
    <div className="af-ns" data-view-mode={viewMode}>
      <div className="af-ns-hud" ref={hudRef}>
        <div className="af-ns-head">
          {viewMode === 'focus' && sessionChips.length > 1 ? (
            <button
              type="button"
              className="af-ns-session-trigger"
              aria-haspopup="listbox"
              aria-expanded={menuOpen}
              title={hudModel?.title ?? 'Switch T3 session'}
              onClick={() => setMenuOpen(open => !open)}
            >
              <span className="af-ns-chip-dot" style={{ background: activeDotColor }} aria-hidden="true" />
              <span className="af-ns-session-trigger-title">{hudModel?.title ?? 'Waiting for team'}</span>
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
          {sessionChips.length > 1 && (
            <div className="af-ns-view-switch" role="group" aria-label="Session view">
              <button type="button" aria-pressed={viewMode === 'focus'} onClick={() => setViewMode('focus')}>Focus</button>
              <button type="button" aria-pressed={viewMode === 'all'} onClick={() => { setViewMode('all'); setMenuOpen(false) }}>All</button>
            </div>
          )}
        </div>

        {menuOpen && viewMode === 'focus' && sessionChips.length > 1 && (
          <div className="af-ns-dropdown" role="listbox" aria-label="T3 sessions">
            {sessionChips.map(chip => {
              const dotColor = chip.needsYou > 0 ? NEURAL_PALETTE.ask : chip.hasMotion ? NEURAL_PALETTE.run : NEURAL_PALETTE.muted
              const meta = chip.needsYou > 0
                ? `▲ ${chip.needsYou}`
                : chip.counts.working > 0
                ? `${chip.counts.working} working`
                : chip.counts.returning > 0
                ? `${chip.counts.returning} returning`
                : chip.counts.settled > 0
                ? `${chip.counts.settled} settled`
                : 'idle'
              const metaColor = chip.needsYou > 0 ? NEURAL_PALETTE.ask : chip.counts.working > 0 ? NEURAL_PALETTE.run : NEURAL_PALETTE.muted
              return (
                <button
                  key={chip.id}
                  type="button"
                  role="option"
                  aria-selected={chip.id === selectedChipId}
                  className="af-ns-option"
                  data-attention={chip.needsYou > 0 ? 'true' : undefined}
                  title={chip.title}
                  onClick={() => {
                    setMenuOpen(false)
                    if (chip.id !== selectedChipId) {
                      onSelectSession(chip.id)
                      props.onSelect(null)
                      resetCamera()
                    }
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
            const state = engineRef.current?.renderState
            if (!state) return
            const rect = event.currentTarget.getBoundingClientRect()
            const { camera } = engineRef.current!
            const wx = (event.clientX - rect.left - camera.x) / camera.scale
            const wy = (event.clientY - rect.top - camera.y) / camera.scale
            if (!hitNeuralNode(state, wx, wy, engineRef.current!.pills)) resetCamera()
          }}
        />
        <div className="af-ns-tip" ref={tipRef} style={tipStyle} role="tooltip">
          {hoveredTipNode && (() => {
            const n = hoveredTipNode.node
            const accent = n.kind === 'dust' ? (n.runtime ? RUNTIME_COLORS[n.runtime] : NEURAL_PALETTE.settle) : n.kind === 'lead' ? NEURAL_PALETTE.lead : statusColor(n.status)
            return (
              <>
                <div className="af-ns-tip-name">{n.name}</div>
                <div className="af-ns-tip-status" style={{ color: accent }}>
                  <i style={{ background: accent }} aria-hidden="true" />
                  <span>{(n.kind === 'lead' ? 'Lead · ' : '') + neuralStatusText(n)}</span>
                </div>
                {hoveredTipNode.parentName && (
                  <div className="af-ns-tip-row">Reports to <span>{hoveredTipNode.parentName}</span></div>
                )}
                <div className="af-ns-tip-row">
                  Runtime <span>{n.runtime ?? 'unknown'}</span>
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

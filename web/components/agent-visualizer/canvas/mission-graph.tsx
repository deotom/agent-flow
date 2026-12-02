'use client'

/**
 * The Graph tab of a T3 team: the orbital constellation with its header strip.
 * It renders on demand: while nothing moves, no animation frame is scheduled at all.
 */
import { useCallback, useEffect, useMemo, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import type { MissionView } from '@/lib/mission-model'
import type { AnimationMode } from '@/lib/viewer-preferences'
import { TONE_COLORS, departedAgents, missionHud, moonStatus, motionInterval, plateMeta, plateStatus, nodeStage } from '@/lib/constellation-model'
import { constellationFit, hitConstellation, layoutConstellation, revealCamera, type Camera, type ConstellationLayout } from '@/lib/constellation-layout'
import { createDemandLoop } from '@/lib/frame-loop'
import { drawMissionDynamic, drawMissionStatic, paintStarfield, prepareMissionScene, setFocus, setLeaving, type MissionScene } from './draw-mission'
import './mission-graph.css'

interface MissionGraphProps {
  mission: MissionView
  /** False when T3 data is stale or disconnected: the map then holds still. */
  live: boolean
  /** False while the window or the viewer is hidden. */
  visible: boolean
  animationMode: AnimationMode
  animationSpeed?: number
  selectedAgentId: string | null
  onSelect: (id: string | null) => void
  /** Increments to return the camera to the automatic fit. */
  fitTrigger?: number
}

const MIN_ZOOM = 0.3, MAX_ZOOM = 2.5
const DRAG_SLOP = 5
const RESIZE_SETTLE = 140
const FADE_MS = 600

interface Engine {
  canvas: HTMLCanvasElement | null
  width: number
  height: number
  layout: ConstellationLayout | null
  layoutMission: MissionView | null
  layoutSize: string
  scene: MissionScene | null
  sceneKey: string
  staticLayer: HTMLCanvasElement | null
  staticKey: string
  background: HTMLCanvasElement | null
  backgroundKey: string
  camera: Camera
  target: Camera | null
  fitted: boolean
  userCamera: boolean
  reveal: string | null
  hover: string | null
  /** Timestamp until which a pane resize is considered still in progress. */
  resizeUntil: number
  /** The team on screen while agents that left it fade out. */
  fade: { from: MissionView; ids: ReadonlySet<string>; start: number } | null
  clock: number
  last: number
  version: number
}

const createEngine = (): Engine => ({
  canvas: null, width: 0, height: 0, layout: null, layoutMission: null, layoutSize: '', scene: null, sceneKey: '',
  staticLayer: null, staticKey: '', background: null, backgroundKey: '', camera: { x: 0, y: 0, scale: 1 }, target: null,
  fitted: false, userCamera: false, reveal: null, hover: null, resizeUntil: 0, fade: null, clock: 2.4, last: 0, version: 0,
})

function sizeLayer(layer: HTMLCanvasElement | null, width: number, height: number): HTMLCanvasElement {
  const next = layer ?? document.createElement('canvas')
  if (next.width !== width || next.height !== height) { next.width = width; next.height = height }
  return next
}

export function MissionGraph(props: MissionGraphProps) {
  const { mission, live, visible, animationMode, selectedAgentId, fitTrigger } = props
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const propsRef = useRef(props)
  propsRef.current = props
  const engineRef = useRef<Engine>(null)
  engineRef.current ??= createEngine()
  const loopRef = useRef<ReturnType<typeof createDemandLoop> | null>(null)
  const invalidate = useCallback(() => loopRef.current?.invalidate(), [])

  /** One frame. Returns the wait until the next one, or null when the picture is final. */
  const frame = useCallback((time: number): number | null => {
    const engine = engineRef.current!
    const { mission: latest, live, visible, animationMode, animationSpeed = 1, selectedAgentId } = propsRef.current
    const canvas = engine.canvas
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || engine.width < 2 || engine.height < 2) return null
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const pixelWidth = Math.round(engine.width * dpr), pixelHeight = Math.round(engine.height * dpr)
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) { canvas.width = pixelWidth; canvas.height = pixelHeight }
    const viewport = { width: engine.width, height: engine.height }
    // Agents that leave the view fade out where they stood before the map closes up. Effects off: at once.
    const animated = animationMode !== 'off' && visible && !document.hidden
    if (engine.fade && (!animated || time - engine.fade.start >= FADE_MS)) {
      engine.fade = null
      engine.layoutMission = null
    } else if (!engine.fade && animated && engine.layoutMission && engine.layoutMission !== latest) {
      const ids = departedAgents(engine.layoutMission, latest)
      if (ids.size) engine.fade = { from: engine.layoutMission, ids, start: time }
    }
    const mission = engine.fade?.from ?? latest
    const size = `${engine.width}x${engine.height}`
    // A new team shape is solved at once; while the pane is still being resized the last solve is only refitted.
    const resizing = engine.layoutMission === mission && engine.layoutSize !== size && time < engine.resizeUntil
    if (resizing && engine.layout && !engine.userCamera) engine.camera = constellationFit(engine.layout, viewport)
    if (!resizing && (engine.layoutMission !== mission || engine.layoutSize !== size)) {
      engine.layout = layoutConstellation(mission, viewport, engine.layout)
      engine.layoutMission = mission
      engine.layoutSize = size
      engine.version++
      if (engine.layout && !engine.userCamera) engine.target = constellationFit(engine.layout, viewport)
    }
    const layout = engine.layout
    if (!layout) return null
    const sceneKey = `${engine.version}|${selectedAgentId}`
    if (engine.sceneKey !== sceneKey) {
      engine.scene = prepareMissionScene(mission, layout, selectedAgentId)
      engine.sceneKey = sceneKey
    }
    const scene = engine.scene!
    const remaining = engine.fade ? Math.max(0, Math.min(1, 1 - (time - engine.fade.start) / FADE_MS)) : 1
    setLeaving(scene, engine.fade ? { ids: engine.fade.ids, alpha: remaining } : null)
    if (engine.reveal) {
      const box = layout.nodes.get(engine.reveal)
      if (box) engine.target = revealCamera(engine.target ?? engine.camera, box, viewport)
      engine.reveal = null
    }

    const delta = engine.last ? Math.min(0.1, Math.max(0, (time - engine.last) / 1000)) : 0.016
    engine.last = time
    // The camera glides only when effects are on; with effects off it jumps.
    if (engine.target) {
      const { target, camera } = engine
      const ease = !engine.fitted || animationMode === 'off' ? 1 : 1 - Math.pow(0.001, delta * 1.6)
      const x = camera.x + (target.x - camera.x) * ease, y = camera.y + (target.y - camera.y) * ease
      const scale = camera.scale + (target.scale - camera.scale) * ease
      const settled = Math.abs(target.x - x) < 0.5 && Math.abs(target.y - y) < 0.5 && Math.abs(target.scale - scale) < 0.002
      engine.camera = settled ? { ...target } : { x, y, scale }
      if (settled) engine.target = null
      engine.fitted = true
    }
    const { camera } = engine

    const interval = motionInterval(mission, { visible: visible && !document.hidden, live, mode: animationMode })
    if (interval !== null) engine.clock += delta * animationSpeed
    const motion = interval === null ? 'still' : animationMode === 'low' ? 'low' : 'full'
    const pixel = camera.scale * dpr

    setFocus(scene, engine.hover)
    // Hover repaints the resting links once; it never starts the loop.
    const staticKey = `${sceneKey}|${engine.hover ?? ''}|${remaining.toFixed(3)}|${pixelWidth}x${pixelHeight}|${camera.x.toFixed(2)},${camera.y.toFixed(2)},${camera.scale.toFixed(4)}`
    if (engine.staticKey !== staticKey) {
      const backgroundKey = `${pixelWidth}x${pixelHeight}`
      if (engine.backgroundKey !== backgroundKey) {
        engine.background = sizeLayer(engine.background, pixelWidth, pixelHeight)
        const background = engine.background.getContext('2d')!
        background.setTransform(dpr, 0, 0, dpr, 0, 0)
        paintStarfield(background, engine.width, engine.height)
        engine.backgroundKey = backgroundKey
      }
      engine.staticLayer = sizeLayer(engine.staticLayer, pixelWidth, pixelHeight)
      const layer = engine.staticLayer.getContext('2d')!
      layer.setTransform(1, 0, 0, 1, 0, 0)
      layer.drawImage(engine.background!, 0, 0)
      layer.setTransform(pixel, 0, 0, pixel, camera.x * dpr, camera.y * dpr)
      drawMissionStatic(layer, scene, pixel, camera.scale)
      engine.staticKey = staticKey
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.drawImage(engine.staticLayer!, 0, 0)
    ctx.setTransform(pixel, 0, 0, pixel, camera.x * dpr, camera.y * dpr)
    const view = { x: -camera.x / camera.scale, y: -camera.y / camera.scale, w: engine.width / camera.scale, h: engine.height / camera.scale }
    drawMissionDynamic(ctx, scene, engine.clock, motion, pixel, camera.scale, engine.hover, view)

    const next = engine.fade ? (animationMode === 'low' ? 33 : 16) : engine.target ? 16 : resizing ? Math.max(16, engine.resizeUntil - time) : interval
    // Visible to tooling: whether this map currently schedules frames.
    const state = next === null ? 'idle' : 'running'
    if (canvas.dataset.loop !== state) canvas.dataset.loop = state
    if (next === null) engine.last = 0
    return next
  }, [])

  useEffect(() => {
    const loop = createDemandLoop({
      request: callback => window.requestAnimationFrame(callback), cancel: id => window.cancelAnimationFrame(id),
      delay: (callback, ms) => window.setTimeout(callback, ms), clear: id => window.clearTimeout(id),
    }, frame)
    loopRef.current = loop
    const engine = engineRef.current!
    engine.canvas = canvasRef.current
    const show = () => {
      const shown = propsRef.current.visible && !document.hidden
      loop.setVisible(shown)
      if (shown) { engine.last = 0; loop.invalidate() }
    }
    const redraw = () => { engine.staticKey = ''; loop.invalidate() }
    const resize = new ResizeObserver(entries => {
      const rect = entries[entries.length - 1].contentRect
      if (rect.width === engine.width && rect.height === engine.height) return
      engine.width = rect.width
      engine.height = rect.height
      engine.resizeUntil = performance.now() + RESIZE_SETTLE
      loop.invalidate()
    })
    if (stageRef.current) {
      engine.width = stageRef.current.clientWidth
      engine.height = stageRef.current.clientHeight
      resize.observe(stageRef.current)
    }
    // A move to another monitor changes the pixel ratio; a reclaimed canvas needs repainting.
    window.addEventListener('resize', redraw)
    document.addEventListener('visibilitychange', show)
    const canvas = engine.canvas
    canvas?.addEventListener('contextrestored', redraw)
    show()
    return () => {
      resize.disconnect()
      window.removeEventListener('resize', redraw)
      document.removeEventListener('visibilitychange', show)
      canvas?.removeEventListener('contextrestored', redraw)
      loop.dispose()
      loopRef.current = null
    }
  }, [frame])

  useEffect(() => {
    loopRef.current?.setVisible(visible && !document.hidden)
    invalidate()
  }, [mission, live, visible, animationMode, selectedAgentId, invalidate])

  const refit = useCallback(() => {
    const engine = engineRef.current!
    engine.userCamera = false
    if (engine.layout) engine.target = constellationFit(engine.layout, { width: engine.width, height: engine.height })
    invalidate()
  }, [invalidate])
  useEffect(() => { if (fitTrigger) refit() }, [fitTrigger, refit])

  // ─── Pan, zoom and selection ─────────────────────────────────────────────
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<{ x: number; y: number; moved: boolean } | null>(null)

  const hitAt = (clientX: number, clientY: number) => {
    const engine = engineRef.current!
    const rect = engine.canvas?.getBoundingClientRect()
    if (!rect || !engine.layout) return null
    const { camera } = engine
    return hitConstellation(engine.layout, (clientX - rect.left - camera.x) / camera.scale, (clientY - rect.top - camera.y) / camera.scale)
  }

  const moveCamera = (next: Camera) => {
    const engine = engineRef.current!
    engine.camera = next
    engine.target = null
    engine.userCamera = true
    invalidate()
  }

  const zoomAt = (camera: Camera, x: number, y: number, factor: number): Camera => {
    const scale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, camera.scale * factor))
    return { scale, x: x - (x - camera.x) * scale / camera.scale, y: y - (y - camera.y) * scale / camera.scale }
  }

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const { camera } = engineRef.current!
      if (event.ctrlKey || event.metaKey) {
        const rect = canvas.getBoundingClientRect()
        moveCamera(zoomAt(camera, event.clientX - rect.left, event.clientY - rect.top, event.deltaY > 0 ? 0.9 : 1.1))
      } else moveCamera({ ...camera, x: camera.x - event.deltaX, y: camera.y - event.deltaY })
    }
    // Native listener: the page must not scroll while the map pans.
    canvas.addEventListener('wheel', wheel, { passive: false })
    return () => canvas.removeEventListener('wheel', wheel)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reads only refs
  }, [])

  /** The pointer reveals a chain's tags (and a compact plate's model line); one frame shows it. */
  const setHover = (id: string | null) => {
    const engine = engineRef.current!
    if (engine.hover === id) return
    engine.hover = id
    invalidate()
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    gesture.current = { x: event.clientX, y: event.clientY, moved: pointers.current.size > 1 }
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget
    const before = pointers.current.get(event.pointerId)
    if (!before) {
      const id = hitAt(event.clientX, event.clientY)
      canvas.style.cursor = id ? 'pointer' : 'grab'
      setHover(id)
      const node = id ? propsRef.current.mission.nodes.get(id) : undefined
      // A native tooltip carries what a plate had to shorten, without waking the render loop.
      const inbound = node ? propsRef.current.mission.links.find(link => link.to === node.id)?.stage : undefined
      const branches = node ? propsRef.current.mission.links.filter(link => link.from === node.id).length : 0
      const moon = id && !node ? propsRef.current.mission.moons?.find(item => item.id === id) : undefined
      const title = node ? `${node.name}\n${plateMeta(node)[0]}\n${plateStatus(node, nodeStage(node, inbound), branches)[0]}`
        : moon ? `${moon.name}\n${moonStatus(moon)}` : ''
      if (canvas.title !== title) canvas.title = title
      return
    }
    const here = { x: event.clientX, y: event.clientY }
    const others = [...pointers.current].filter(([id]) => id !== event.pointerId)
    pointers.current.set(event.pointerId, here)
    const drag = gesture.current
    if (!drag) return
    if (!drag.moved && Math.hypot(here.x - drag.x, here.y - drag.y) < DRAG_SLOP) { pointers.current.set(event.pointerId, before); return }
    drag.moved = true
    canvas.style.cursor = 'grabbing'
    let camera = engineRef.current!.camera
    if (others.length) {
      const other = others[0][1]
      const rect = canvas.getBoundingClientRect()
      const was = Math.hypot(before.x - other.x, before.y - other.y), now = Math.hypot(here.x - other.x, here.y - other.y)
      if (was > 0) camera = zoomAt(camera, (here.x + other.x) / 2 - rect.left, (here.y + other.y) / 2 - rect.top, now / was)
      moveCamera({ ...camera, x: camera.x + (here.x - before.x) / 2, y: camera.y + (here.y - before.y) / 2 })
    } else moveCamera({ ...camera, x: camera.x + here.x - before.x, y: camera.y + here.y - before.y })
  }
  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!pointers.current.delete(event.pointerId) || pointers.current.size) return
    const drag = gesture.current
    gesture.current = null
    if (!drag || drag.moved || event.type !== 'pointerup') return
    const id = hitAt(event.clientX, event.clientY)
    // A second click on the spotlighted agent lets the whole map back.
    propsRef.current.onSelect(id && id !== propsRef.current.selectedAgentId ? id : null)
  }

  const hud = useMemo(() => missionHud(mission), [mission])
  const waiting = hud.needsYou[0]
  const jumpTarget = () => {
    const list = hud.needsYou
    // Repeated jumps walk through everyone who is waiting.
    const index = list.findIndex(item => item.id === propsRef.current.selectedAgentId)
    return list[(index + 1) % list.length]
  }
  const jump = () => {
    const next = jumpTarget()
    engineRef.current!.reveal = next.id
    propsRef.current.onSelect(next.id)
    invalidate()
    // The selection may open the detail panel and re-lay the map; reveal again once that settled.
    window.setTimeout(() => { engineRef.current!.reveal = next.id; invalidate() }, 120)
  }

  return (
    <div className="af-mg">
      <div className="af-mg-hud">
        <div className="af-mg-head">
          <div className="af-mg-title" title={hud.title}>{hud.title}</div>
          <ul className="af-mg-pills" aria-label="Team stages">
            {hud.pills.map(pill => <li key={pill.key} data-key={pill.key} style={{ color: TONE_COLORS[pill.tone], borderColor: `${TONE_COLORS[pill.tone]}66` }}>{pill.label}</li>)}
          </ul>
        </div>
        {waiting && (
          <button type="button" className="af-mg-jump" onClick={jump} aria-label={`${waiting.name} needs you. Jump to it`}>
            <span aria-hidden="true">!</span><span className="af-mg-jump-name">{waiting.name}</span><span>· Jump{hud.needsYou.length > 1 ? ` (+${hud.needsYou.length - 1})` : ''}</span>
          </button>
        )}
      </div>
      <div className="af-mg-stage" ref={stageRef}>
        <canvas ref={canvasRef} role="img" aria-label={`Delegation map of ${hud.title}`}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onPointerLeave={() => setHover(null)}
          onDoubleClick={event => { if (!hitAt(event.clientX, event.clientY)) refit() }} />
      </div>
    </div>
  )
}

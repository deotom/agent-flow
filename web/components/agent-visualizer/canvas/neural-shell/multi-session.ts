import type { SessionInfo } from '@/lib/bridge-types'
import type { TeamCrossLink, TeamSnapshot } from '@/lib/team-types'
import {
  buildNeuralModel,
  detectSettledTransitions,
  layoutNeuralScene,
  scaleShellGeometry,
  stepNeuralSimulation,
  updateNeuralOrbits,
} from './model'
import { computeVisibleLabels, drawBrandLeadMark, drawBrandNodeGlyph, drawLatticeShard, drawPinLockReticle, drawPlacedPills, hitNeuralNode, renderNeuralFrame } from './renderer'
import { blit, fitText, glowS, measure, paintNeuralBackdrop, pinS, rayS, roundRectPath } from './sprites'
import {
  BRAND_META,
  LEAD_COMPLETE_DURATION_SEC,
  LEAD_FAIL_DURATION_SEC,
  MERGE_DURATION_SEC,
  MONO,
  NEURAL_PALETTE,
  SANS,
  STILL_T,
  TAU,
  clamp,
  easeIO,
  hash01,
  isAskStatus,
  isMovingStatus,
  mixHex,
  rgba,
  statusColor,
  type LiveCosmosState,
  type LiveCosmosSystem,
  type LiveCrossTether,
  type LiveDepartingSystem,
  type LiveTarget,
  type NeuralMotion,
  type NeuralNode,
  type NeuralRenderState,
  type NeuralViewport,
  type OverviewSessionEntry,
  type PlacedPill,
} from './types'

export function buildOverviewCards(
  sessions: readonly SessionInfo[],
  teamSnapshots: Record<string, TeamSnapshot>,
  viewport: NeuralViewport,
): OverviewSessionEntry[] {
  const withTeams = sessions
    .map(s => ({ session: s, snapshot: teamSnapshots[s.id] }))
    .filter((entry): entry is { session: SessionInfo; snapshot: TeamSnapshot } => Boolean(entry.snapshot))

  const models = withTeams.map(({ session, snapshot }) => ({
    session,
    snapshot,
    model: buildNeuralModel(snapshot),
    updatedAt: snapshot.updatedAt ?? session.lastActivityTime ?? 0,
  }))

  models.sort((a, b) => {
    const waitDiff = Number(b.model.counts.needsYou > 0) - Number(a.model.counts.needsYou > 0)
    if (waitDiff !== 0) return waitDiff
    const activeDiff = Number(b.model.hasMotion) - Number(a.model.hasMotion)
    if (activeDiff !== 0) return activeDiff
    return b.updatedAt - a.updatedAt
  })

  const maxCards = viewport.width < 520 ? 6 : 9
  const slice = models.slice(0, maxCards)
  if (!slice.length) return []

  const cols = viewport.width < 520 ? (slice.length <= 2 ? 1 : 2) : slice.length <= 2 ? slice.length : slice.length <= 4 ? 2 : 3
  const rows = Math.ceil(slice.length / cols)
  const pad = 12, gap = 10
  const cellW = Math.max(120, (viewport.width - pad * 2 - gap * (cols - 1)) / cols)
  const cellH = Math.max(120, (viewport.height - pad * 2 - gap * (rows - 1)) / rows)

  return slice.map((item, idx) => {
    const col = idx % cols, row = Math.floor(idx / cols)
    const cellX = pad + col * (cellW + gap)
    const cellY = pad + row * (cellH + gap)
    const footerH = 34
    const innerH = Math.max(70, cellH - footerH)
    const cx = cellX + cellW / 2
    const cy = cellY + innerH * 0.5 + 4
    const maxR = Math.min(cellW * 0.42, innerH * 0.44)
    const shellR = clamp(maxR * 0.48, 22, 48)
    const rx = Math.max(shellR + 18, maxR * 0.9)
    const ry = Math.max(shellR + 18, Math.min(maxR * 0.9, innerH * 0.42))
    scaleShellGeometry(item.model.shell, shellR)

    return {
      sessionId: item.session.id,
      title: item.model.title,
      project: item.model.project,
      active: item.session.status === 'active' || item.model.hasMotion,
      updatedAt: item.updatedAt,
      model: item.model,
      cx,
      cy,
      cellW,
      cellH,
      cellX,
      cellY,
      shellR,
      rx,
      ry,
    }
  })
}

export function renderOverviewFrame(
  ctx: CanvasRenderingContext2D,
  cards: readonly OverviewSessionEntry[],
  viewport: NeuralViewport,
  time: number,
  motion: NeuralMotion,
  hoveredSessionId: string | null,
  selectedSessionId: string | null,
  dpr: number,
): void {
  const live = motion !== 'still'
  const T = live ? time : STILL_T

  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = 1
  ctx.fillStyle = NEURAL_PALETTE.bgMid
  ctx.fillRect(0, 0, viewport.width, viewport.height)

  for (const card of cards) {
    const hovered = hoveredSessionId === card.sessionId
    const selected = selectedSessionId === card.sessionId
    const hasWait = card.model.counts.needsYou > 0
    const borderCol = hasWait ? NEURAL_PALETTE.ask : hovered ? NEURAL_PALETTE.lead : selected ? NEURAL_PALETTE.run : '#ebe0c6'
    const borderAlpha = hasWait ? (hovered ? 0.85 : 0.55) : hovered ? 0.52 : selected ? 0.42 : 0.11

    ctx.globalCompositeOperation = 'source-over'
    ctx.fillStyle = hovered ? 'rgba(28, 30, 25, 0.88)' : 'rgba(17, 19, 16, 0.82)'
    roundRectPath(ctx, card.cellX + 0.5, card.cellY + 0.5, card.cellW - 1, card.cellH - 1, 8)
    ctx.fill()
    ctx.strokeStyle = rgba(borderCol, borderAlpha)
    ctx.lineWidth = hovered || hasWait ? 1.2 : 1
    ctx.stroke()

    const shell = card.model.shell
    const ryRot = -(live && card.model.hasMotion ? T * 0.08 : STILL_T * 0.08)
    const rxRot = 0.28
    const cyR = Math.cos(ryRot), syR = Math.sin(ryRot)
    const cxR = Math.cos(rxRot), sxR = Math.sin(rxRot)
    for (const v of shell.verts) {
      const x1 = v.vx * cyR + v.vz * syR
      const z1 = -v.vx * syR + v.vz * cyR
      const y2 = v.vy * cxR - z1 * sxR
      const z2 = v.vy * sxR + z1 * cxR
      const persp = 1 + z2 / Math.max(1, card.shellR * 5)
      v.x = card.cx + x1 * persp
      v.y = card.cy + y2 * persp
      v.z = z2 / Math.max(1, card.shellR)
    }

    ctx.globalCompositeOperation = 'lighter'
    for (const e of shell.edges) {
      const az = (e.a.z + e.b.z) * 0.5
      ctx.strokeStyle = e.a.color
      ctx.lineWidth = 0.55
      ctx.globalAlpha = az < 0 ? 0.08 : 0.22
      ctx.beginPath()
      ctx.moveTo(e.a.x, e.a.y)
      ctx.lineTo(e.b.x, e.b.y)
      ctx.stroke()
    }

    const scaleK = clamp(card.shellR / 78, 0.45, 0.8)
    const leadPrimary = BRAND_META[card.model.leadBrand].primary
    blit(ctx, glowS(hasWait ? NEURAL_PALETTE.ask : leadPrimary, dpr), card.cx, card.cy, 76 * scaleK, 0.5)
    blit(ctx, rayS(leadPrimary, dpr), card.cx, card.cy, 58 * scaleK, 0.62)
    blit(ctx, pinS(leadPrimary, dpr), card.cx, card.cy, 12 * scaleK, 0.95)
    drawBrandLeadMark(ctx, card.cx, card.cy, scaleK * 0.92, card.model.leadBrand, hasWait ? NEURAL_PALETTE.ask : leadPrimary, T, live, 0.9, false)

    for (const v of shell.verts) {
      const dAlpha = 0.28 + ((v.z + 1) * 0.5) * 0.55
      blit(ctx, pinS(v.color, dpr), v.x, v.y, 7 * scaleK, dAlpha)
    }

    const outer = card.model.live.filter(n => n.kind !== 'lead')
    const orbitRot = live && card.model.hasMotion ? T * 0.085 : 0
    outer.forEach((n, idx) => {
      const ang = (idx / Math.max(1, outer.length)) * TAU - Math.PI * 0.5 + orbitRot
      const ox = card.cx + card.rx * Math.cos(ang)
      const oy = card.cy + card.ry * Math.sin(ang)
      const col = statusColor(n.status)
      const pinCol = n.brand !== 'generic' ? BRAND_META[n.brand].primary : col
      ctx.strokeStyle = col
      ctx.lineWidth = 0.7
      ctx.globalAlpha = 0.24
      ctx.beginPath()
      ctx.moveTo(card.cx, card.cy)
      ctx.lineTo(ox, oy)
      ctx.stroke()

      blit(ctx, pinS(pinCol, dpr), ox, oy, 11 * scaleK, 0.92)
      if (isAskStatus(n.status)) {
        const q = ((T / 2.6) + idx * 0.3) % 1
        ctx.strokeStyle = NEURAL_PALETTE.ask
        ctx.lineWidth = 0.85
        ctx.globalAlpha = 0.65 * (1 - q)
        ctx.beginPath()
        ctx.arc(ox, oy, 4 + q * 11, 0, TAU)
        ctx.stroke()
      }
    })

    ctx.globalCompositeOperation = 'source-over'
    if (hasWait) {
      const badge = `▲ ${card.model.counts.needsYou} NEEDS YOU`
      ctx.font = `700 8px ${MONO}`
      const bw = Math.ceil(measure(badge, ctx.font)) + 10
      const bx = card.cellX + card.cellW - bw - 8, by = card.cellY + 8
      ctx.fillStyle = NEURAL_PALETTE.ask
      roundRectPath(ctx, bx, by, bw, 15, 3)
      ctx.fill()
      ctx.fillStyle = '#171105'
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'center'
      ctx.fillText(badge, bx + bw / 2, by + 8)
    }

    const fTitle = `600 11px ${SANS}`
    const titleStr = fitText(card.title, fTitle, card.cellW - 20)
    ctx.font = fTitle
    ctx.fillStyle = NEURAL_PALETTE.ivory
    ctx.globalAlpha = 0.95
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    ctx.fillText(titleStr, card.cx, card.cellY + card.cellH - 18)

    const c = card.model.counts
    const fullParts: string[] = []
    if (c.working) fullParts.push(`${c.working} working`)
    else if (card.model.leadActive) fullParts.push(card.model.lead.status === 'thinking' ? 'lead thinking' : 'lead working')
    if (c.returning) fullParts.push(`${c.returning} returning`)
    if (c.failed) fullParts.push(`${c.failed} failed`)
    if (c.settled) fullParts.push(`${c.settled} settled`)
    const fullSub = fullParts.length ? fullParts.join(' · ') : 'idle'
    const subFont = `600 9px ${MONO}`
    let sub = fullSub
    if (fullParts.length && measure(fullSub, subFont) > card.cellW - 14) {
      const compactParts: string[] = []
      if (c.working) compactParts.push(`${c.working} work`)
      else if (card.model.leadActive) compactParts.push('lead work')
      if (c.returning) compactParts.push(`${c.returning} ret`)
      if (c.failed) compactParts.push(`${c.failed} fail`)
      if (c.settled) compactParts.push(`${c.settled} done`)
      sub = compactParts.join(' · ')
    }
    ctx.font = subFont
    ctx.fillStyle = hasWait ? NEURAL_PALETTE.ask : c.working || card.model.leadActive ? NEURAL_PALETTE.run : NEURAL_PALETTE.muted
    ctx.globalAlpha = 0.82
    ctx.fillText(fitText(sub, ctx.font, card.cellW - 14), card.cx, card.cellY + card.cellH - 6)
  }

  ctx.globalAlpha = 1
  ctx.textAlign = 'left'
}

export function hitOverviewSession(cards: readonly OverviewSessionEntry[], x: number, y: number): string | null {
  for (const card of cards) {
    if (x >= card.cellX && x <= card.cellX + card.cellW && y >= card.cellY && y <= card.cellY + card.cellH) {
      return card.sessionId
    }
  }
  return null
}

/** True only when two sessions explicitly share a named workspace/project (never empty or "No project"). */
export function sameRealProject(a: string | null | undefined, b: string | null | undefined): boolean {
  const pa = a?.trim() ?? ''
  const pb = b?.trim() ?? ''
  if (!pa || !pb) return false
  if (pa.toLowerCase() === 'no project' || pb.toLowerCase() === 'no project') return false
  return pa === pb
}

/** Pairs of adjacent Live systems that belong to the same real project and earn a subtle constellation bridge. */
export function liveCosmosBridges(cosmos: LiveCosmosState): [number, number][] {
  const pairs: [number, number][] = []
  for (let i = 0; i < cosmos.systems.length - 1; i++) {
    if (sameRealProject(cosmos.systems[i].state.model.project, cosmos.systems[i + 1].state.model.project)) {
      pairs.push([i, i + 1])
    }
  }
  return pairs
}

const CROSS_KIND_RANK: Record<TeamCrossLink['kind'], number> = { send: 3, wait: 2, read: 1 }

/** Resolved cross-session links directly connecting nodes across visible Live cosmos systems. */
export function liveCosmosCrossTethers(cosmos: LiveCosmosState): LiveCrossTether[] {
  const sysMap = new Map(cosmos.systems.map(s => [s.sessionId, s]))
  const dedup = new Map<string, LiveCrossTether>()
  for (const sys of cosmos.systems) {
    for (const link of sys.state.model.crossLinks) {
      const fromSys = sysMap.get(link.fromSessionId)
      const toSys = sysMap.get(link.toSessionId)
      if (!fromSys || !toSys || fromSys === toSys) continue
      const fromNode = fromSys.state.model.byId.get(link.fromAgentId) ?? fromSys.state.model.lead
      const toNode = toSys.state.model.byId.get(link.toAgentId) ?? toSys.state.model.lead
      const key = `${link.fromSessionId}|${fromNode.id}|${link.toSessionId}|${toNode.id}`
      const prev = dedup.get(key)
      if (!prev || CROSS_KIND_RANK[link.kind] > CROSS_KIND_RANK[prev.kind] || (link.kind === prev.kind && link.updatedAt > prev.updatedAt)) {
        dedup.set(key, {
          fromSessionId: link.fromSessionId,
          toSessionId: link.toSessionId,
          fromNode,
          toNode,
          kind: prev && CROSS_KIND_RANK[prev.kind] > CROSS_KIND_RANK[link.kind] ? prev.kind : link.kind,
          updatedAt: prev ? Math.max(prev.updatedAt, link.updatedAt) : link.updatedAt,
        })
      }
    }
  }
  return [...dedup.values()].sort((a, b) => b.updatedAt - a.updatedAt)
}

function cosmosAnchors(count: number, width: number, height: number): [number, number][] {
  const padX = 16
  const padTop = 18
  const padBot = 40
  const usableW = Math.max(80, width - padX * 2)
  const usableH = Math.max(80, height - padTop - padBot)
  const portrait = height > width * 1.12

  if (count <= 1) return [[width / 2, height / 2]]
  if (count === 2) {
    return portrait
      ? [[width * 0.45, padTop + usableH * 0.24], [width * 0.55, padTop + usableH * 0.72]]
      : [[padX + usableW * 0.27, padTop + usableH * 0.47], [padX + usableW * 0.73, padTop + usableH * 0.51]]
  }
  if (count === 3) {
    return portrait
      ? [[width * 0.44, padTop + usableH * 0.16], [width * 0.56, padTop + usableH * 0.48], [width * 0.44, padTop + usableH * 0.80]]
      : [[width * 0.5, padTop + usableH * 0.27], [padX + usableW * 0.24, padTop + usableH * 0.70], [padX + usableW * 0.76, padTop + usableH * 0.70]]
  }
  if (count === 4) {
    return portrait && width < 500
      ? [
          [width * 0.43, padTop + usableH * 0.12],
          [width * 0.57, padTop + usableH * 0.37],
          [width * 0.43, padTop + usableH * 0.62],
          [width * 0.57, padTop + usableH * 0.87],
        ]
      : [
          [padX + usableW * 0.26, padTop + usableH * 0.25],
          [padX + usableW * 0.74, padTop + usableH * 0.29],
          [padX + usableW * 0.26, padTop + usableH * 0.72],
          [padX + usableW * 0.74, padTop + usableH * 0.76],
        ]
  }

  const cols = width < 520 ? 2 : count <= 6 ? 3 : 4
  const rows = Math.ceil(count / cols)
  const cellW = usableW / cols
  const cellH = usableH / rows
  const out: [number, number][] = []
  for (let i = 0; i < count; i++) {
    const col = i % cols
    const row = Math.floor(i / cols)
    const rowCount = row === rows - 1 ? count - row * cols : cols
    const rowStartX = padX + ((cols - rowCount) * cellW) / 2
    const cx = rowStartX + (col + 0.5) * cellW
    const stagger = (col % 2 === 1 ? 0.045 : -0.045) * cellH
    const cy = padTop + (row + 0.47) * cellH + stagger
    out.push([cx, cy])
  }
  return out
}

function collectDeparting(
  prevSlotOrder: readonly string[],
  prevDeparting: readonly LiveDepartingSystem[],
  activeIds: ReadonlySet<string>,
  entriesById: ReadonlyMap<string, { model: ReturnType<typeof buildNeuralModel> }>,
  prevStatesMap: Map<string, NeuralRenderState>,
  viewport: NeuralViewport,
  clock: number,
  animated: boolean,
): LiveDepartingSystem[] {
  if (!animated) return []
  const departing: LiveDepartingSystem[] = []
  const seen = new Set<string>()

  for (const dep of prevDeparting) {
    if (activeIds.has(dep.sessionId)) continue
    if (dep.elapsed >= dep.duration && dep.state.leadEffects.length === 0 && dep.state.merges.length === 0) continue
    departing.push(dep)
    seen.add(dep.sessionId)
  }

  for (const sid of prevSlotOrder) {
    if (activeIds.has(sid) || seen.has(sid)) continue
    const prev = prevStatesMap.get(sid)
    if (!prev) continue
    const entry = entriesById.get(sid)
    if (entry) {
      const depState = layoutNeuralScene(entry.model, viewport, prev, {
        cx: prev.cx,
        cy: prev.cy,
        rx: prev.rx,
        ry: prev.ry,
        shellR: prev.model.shell.r,
        k: prev.k,
      })
      detectSettledTransitions(prev, depState, clock, false, true)
      prevStatesMap.set(sid, depState)
      if (depState.leadEffects.length > 0 || depState.merges.length > 0) {
        const duration = Math.max(
          depState.leadEffects.some(e => e.kind === 'complete') ? LEAD_COMPLETE_DURATION_SEC : 0,
          depState.leadEffects.some(e => e.kind === 'fail') ? LEAD_FAIL_DURATION_SEC : 0,
          depState.merges.length > 0 ? MERGE_DURATION_SEC : 0,
          0.7,
        )
        departing.push({ sessionId: sid, state: depState, elapsed: 0, duration })
        seen.add(sid)
      }
    } else if (prev.model.hasMotion) {
      const isFail = prev.model.lead.status === 'failed'
      const brandCol = BRAND_META[prev.model.leadBrand].primary
      if (prev.leadEffects.length >= 3) prev.leadEffects.shift()
      prev.leadEffects.push(
        isFail
          ? { kind: 'fail', p: 0, color: NEURAL_PALETTE.fail, accent: NEURAL_PALETTE.ask, seed: hash01(`${prev.model.lead.id}:fl:${Math.floor(clock * 10)}`) }
          : { kind: 'complete', p: 0, color: NEURAL_PALETTE.call, accent: brandCol, seed: hash01(`${prev.model.lead.id}:cp:${Math.floor(clock * 10)}`) },
      )
      departing.push({
        sessionId: sid,
        state: prev,
        elapsed: 0,
        duration: isFail ? LEAD_FAIL_DURATION_SEC : LEAD_COMPLETE_DURATION_SEC,
      })
      seen.add(sid)
    }
  }

  return departing
}

export function buildLiveCosmos(
  sessions: readonly SessionInfo[],
  teamSnapshots: Record<string, TeamSnapshot>,
  viewport: NeuralViewport,
  prevStatesMap: Map<string, NeuralRenderState>,
  clock: number,
  animated: boolean,
  prevSlotOrder: readonly string[] = [],
  prevDeparting: readonly LiveDepartingSystem[] = [],
  allowNewSpawns = prevStatesMap.size > 0,
): LiveCosmosState {
  const entries = sessions
    .map(s => {
      const snap = teamSnapshots[s.id]
      if (!snap) return null
      const model = buildNeuralModel(snap)
      return {
        session: s,
        snapshot: snap,
        model,
        updatedAt: snap.updatedAt ?? s.lastActivityTime ?? 0,
      }
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
  const entriesById = new Map(entries.map(e => [e.session.id, e]))

  const activeDirect = entries.filter(e => e.model.hasMotion)
  const linkedPartnerIds = new Set<string>()
  for (const act of activeDirect) {
    for (const link of act.snapshot.crossLinks ?? []) {
      if (link.fromSessionId === act.session.id) linkedPartnerIds.add(link.toSessionId)
      if (link.toSessionId === act.session.id && link.kind !== 'read') linkedPartnerIds.add(link.fromSessionId)
    }
  }
  const working = entries.filter(e => e.model.hasMotion || linkedPartnerIds.has(e.session.id))

  let ordered: typeof working
  if (prevSlotOrder.length > 0 && working.length > 0) {
    const workingById = new Map(working.map(w => [w.session.id, w]))
    ordered = []
    for (const id of prevSlotOrder) {
      const w = workingById.get(id)
      if (w) {
        ordered.push(w)
        workingById.delete(id)
      }
    }
    const additions = [...workingById.values()].sort((a, b) =>
      (a.model.project ?? '').localeCompare(b.model.project ?? '') ||
      a.session.startTime - b.session.startTime ||
      a.session.id.localeCompare(b.session.id),
    )
    for (const add of additions) {
      let insertAt = -1
      for (let i = ordered.length - 1; i >= 0; i--) {
        if (sameRealProject(ordered[i].model.project, add.model.project)) {
          insertAt = i + 1
          break
        }
      }
      if (insertAt >= 0) ordered.splice(insertAt, 0, add)
      else ordered.push(add)
    }
  } else {
    const groupKey = (e: (typeof working)[number]) => {
      const p = e.model.project?.trim() ?? ''
      return p && p.toLowerCase() !== 'no project' ? `proj:${p}` : `solo:${e.session.id}`
    }
    const groups = new Map<string, typeof working>()
    for (const w of working) {
      const k = groupKey(w)
      const list = groups.get(k)
      if (list) list.push(w)
      else groups.set(k, [w])
    }
    const sortedGroups = [...groups.values()].map(list =>
      list.sort((a, b) => a.session.startTime - b.session.startTime || a.session.id.localeCompare(b.session.id)),
    )
    sortedGroups.sort((a, b) => a[0].session.startTime - b[0].session.startTime || a[0].session.id.localeCompare(b[0].session.id))
    ordered = sortedGroups.flat()
  }

  const isFallbackIdle = activeDirect.length === 0 && ordered.length === 0
  const chosen = ordered

  const maxSystems = viewport.width < 520 ? 6 : 8
  const slice = chosen.slice(0, maxSystems)
  const activeIds = new Set(slice.map(s => s.session.id))
  const departing = collectDeparting(prevSlotOrder, prevDeparting, activeIds, entriesById, prevStatesMap, viewport, clock, animated)
  if (!slice.length) {
    return { systems: [], departing, slotOrder: [], viewport, hasMotion: false, isFallbackIdle, totalWorking: 0, totalNeedsYou: 0 }
  }

  if (slice.length === 1) {
    const item = slice[0]
    const prev = prevStatesMap.get(item.session.id) ?? null
    const state = layoutNeuralScene(item.model, viewport, prev)
    const targetCx = state.cx
    const targetCy = state.cy
    if (prev && animated && prev.viewport.width === viewport.width && prev.viewport.height === viewport.height) {
      state.cx = prev.cx
      state.cy = prev.cy
      updateNeuralOrbits(state, clock, animated)
    }
    detectSettledTransitions(prev, state, clock, state.model.hasMotion, animated, {
      spawnAsNew: !prev && allowNewSpawns && !isFallbackIdle && item.model.hasMotion,
    })
    prevStatesMap.set(item.session.id, state)
    const labelY = clamp(state.cy + state.ry + 24, 28, viewport.height - 16)
    const budget = Math.max(state.rx, state.ry)
    return {
      systems: [{
        sessionId: item.session.id,
        title: item.model.title,
        project: item.model.project,
        state,
        targetCx,
        targetCy,
        budget,
        labelY,
        isFallbackIdle,
      }],
      departing,
      slotOrder: isFallbackIdle ? [] : [item.session.id],
      viewport,
      hasMotion: item.model.hasMotion,
      isFallbackIdle,
      totalWorking: item.model.counts.working,
      totalNeedsYou: item.model.counts.needsYou,
    }
  }

  const anchors = cosmosAnchors(slice.length, viewport.width, viewport.height)
  const systems: LiveCosmosSystem[] = []
  let totalWorking = 0
  let totalNeedsYou = 0

  for (let i = 0; i < slice.length; i++) {
    const item = slice[i]
    const [targetCx, targetCy] = anchors[i]
    let minPairDist = Infinity
    for (let j = 0; j < anchors.length; j++) {
      if (i === j) continue
      const d = Math.hypot(targetCx - anchors[j][0], targetCy - anchors[j][1])
      if (d < minPairDist) minPairDist = d
    }
    const wallClear = Math.min(targetCx - 14, viewport.width - 14 - targetCx, targetCy - 14, viewport.height - 46 - targetCy)
    const budget = Math.max(28, Math.min(wallClear, minPairDist * 0.44))
    const k = clamp(budget / 135, 0.52, 0.96)
    const shellR = clamp(budget * (item.model.solo ? 0.5 : item.model.dust.length >= 24 ? 0.48 : 0.42), 18, 86)
    const rx = Math.min(budget * 0.92, shellR + Math.max(16, budget * 0.33))
    const ry = Math.min(budget * 0.84, shellR + Math.max(14, budget * 0.28))

    const prev = prevStatesMap.get(item.session.id) ?? null
    const state = layoutNeuralScene(item.model, viewport, prev, { cx: targetCx, cy: targetCy, rx, ry, shellR, k })
    if (prev && animated && prev.viewport.width === viewport.width && prev.viewport.height === viewport.height) {
      state.cx = prev.cx
      state.cy = prev.cy
      updateNeuralOrbits(state, clock, animated)
    }
    detectSettledTransitions(prev, state, clock, state.model.hasMotion, animated, {
      spawnAsNew: !prev && allowNewSpawns && item.model.hasMotion,
    })
    prevStatesMap.set(item.session.id, state)

    const labelY = clamp(state.cy + ry + 24, state.cy + shellR + 22, viewport.height - 18)
    totalWorking += item.model.counts.working
    totalNeedsYou += item.model.counts.needsYou
    systems.push({
      sessionId: item.session.id,
      title: item.model.title,
      project: item.model.project,
      state,
      targetCx,
      targetCy,
      budget,
      labelY,
      isFallbackIdle: false,
    })
  }

  return {
    systems,
    departing,
    slotOrder: slice.map(s => s.session.id),
    viewport,
    hasMotion: systems.some(s => s.state.model.hasMotion),
    isFallbackIdle: false,
    totalWorking,
    totalNeedsYou,
  }
}

export function stepLiveCosmos(
  cosmos: LiveCosmosState,
  dtSec: number,
  motion: NeuralMotion,
  hoverTarget: LiveTarget | null,
  selectedTarget: LiveTarget | null,
): void {
  const snap = motion === 'still'
  const lerp = snap ? 1 : Math.min(1, 1 - Math.exp(-9 * Math.max(0, dtSec)))
  const single = cosmos.systems.length === 1

  for (const sys of cosmos.systems) {
    const s = sys.state
    const dx = sys.targetCx - s.cx
    const dy = sys.targetCy - s.cy
    if (snap || Math.hypot(dx, dy) <= 0.5) {
      s.cx = sys.targetCx
      s.cy = sys.targetCy
    } else {
      s.cx += dx * lerp
      s.cy += dy * lerp
    }
    sys.labelY = single
      ? clamp(s.cy + s.ry + 24, 28, cosmos.viewport.height - 16)
      : clamp(s.cy + s.ry + 24, s.cy + s.model.shell.r + 22, cosmos.viewport.height - 18)
    const hId = hoverTarget?.sessionId === sys.sessionId ? hoverTarget.nodeId : null
    const sId = selectedTarget?.sessionId === sys.sessionId ? selectedTarget.nodeId : null
    stepNeuralSimulation(s, dtSec, motion, hId, sId)
  }

  for (let i = cosmos.departing.length - 1; i >= 0; i--) {
    const dep = cosmos.departing[i]
    if (snap) {
      cosmos.departing.splice(i, 1)
      continue
    }
    stepNeuralSimulation(dep.state, dtSec, motion, null, null)
    dep.elapsed += dtSec
    if (dep.elapsed >= dep.duration && dep.state.leadEffects.length === 0 && dep.state.merges.length === 0) {
      cosmos.departing.splice(i, 1)
    }
  }
}

/** Paint ONE seamless nebula/starfield backdrop behind all active systems onto an OFFSCREEN canvas. */
export function paintLiveCosmosBackdrop(g: CanvasRenderingContext2D, cosmos: LiveCosmosState): void {
  const { width, height } = cosmos.viewport
  if (cosmos.systems.length === 1) {
    const s = cosmos.systems[0].state
    const brandCol = s.model.counts.needsYou > 0 ? NEURAL_PALETTE.ask : BRAND_META[s.model.leadBrand].primary
    paintNeuralBackdrop(g, width, height, s.cx, s.cy, s.model.shell.r, s.rx, s.ry, s.model.solo, s.model.hasSubLeads, s.narrow, brandCol)
    return
  }

  const M = Math.max(width, height)
  const bg = g.createLinearGradient(0, 0, 0, height)
  bg.addColorStop(0, NEURAL_PALETTE.bgTop)
  bg.addColorStop(0.55, NEURAL_PALETTE.bgMid)
  bg.addColorStop(1, NEURAL_PALETTE.bgBot)
  g.fillStyle = bg
  g.fillRect(0, 0, width, height)

  const step = 26
  for (let y = 18; y < height - 10; y += step) {
    for (let x = 18; x < width - 10; x += step) {
      g.fillStyle = rgba('#ebe0c6', 0.028)
      g.fillRect(x, y, 1, 1)
    }
  }

  for (const sys of cosmos.systems) {
    const { cx, cy, model } = sys.state
    const ask = model.counts.needsYou > 0
    const haloCol = ask ? NEURAL_PALETTE.ask : BRAND_META[model.leadBrand].primary
    const rad = Math.max(sys.budget * 1.35, 95)
    const neb = g.createRadialGradient(cx, cy, 4, cx, cy, rad)
    neb.addColorStop(0, rgba(haloCol, 0.09))
    neb.addColorStop(0.45, rgba(NEURAL_PALETTE.run, 0.032))
    neb.addColorStop(1, 'rgba(0,0,0,0)')
    g.fillStyle = neb
    g.beginPath()
    g.arc(cx, cy, rad, 0, TAU)
    g.fill()

    g.strokeStyle = rgba('#ebe0c6', 0.045)
    g.lineWidth = 0.75
    g.beginPath()
    g.arc(cx, cy, model.shell.r * 1.15, 0, TAU)
    g.stroke()
  }

  const vg = g.createRadialGradient(width / 2, height / 2, M * 0.28, width / 2, height / 2, M * 0.85)
  vg.addColorStop(0, 'rgba(0,0,0,0)')
  vg.addColorStop(1, 'rgba(4,5,4,0.52)')
  g.fillStyle = vg
  g.fillRect(0, 0, width, height)
}

function resolveSharedTetherRoles(t: LiveCrossTether): {
  sharedNode: NeuralNode | null
  originSessionId: string
  callerSessionId: string
  callerNode: NeuralNode
  reversed: boolean
} {
  if (t.toNode.kind !== 'lead') {
    return {
      sharedNode: t.toNode,
      originSessionId: t.toSessionId,
      callerSessionId: t.fromSessionId,
      callerNode: t.fromNode,
      reversed: false,
    }
  }
  if (t.fromNode.kind !== 'lead') {
    return {
      sharedNode: t.fromNode,
      originSessionId: t.fromSessionId,
      callerSessionId: t.toSessionId,
      callerNode: t.toNode,
      reversed: true,
    }
  }
  return {
    sharedNode: null,
    originSessionId: t.toSessionId,
    callerSessionId: t.fromSessionId,
    callerNode: t.fromNode,
    reversed: false,
  }
}

function drawCrossTethers(
  ctx: CanvasRenderingContext2D,
  tethers: readonly LiveCrossTether[],
  T: number,
  live: boolean,
  rich: boolean,
  dpr: number,
): void {
  if (!tethers.length) return
  ctx.lineCap = 'round'
  for (let i = 0; i < tethers.length; i++) {
    const t = tethers[i]
    const roles = resolveSharedTetherRoles(t)
    const primary = t.kind === 'send' ? NEURAL_PALETTE.call : t.kind === 'wait' ? NEURAL_PALETTE.ask : NEURAL_PALETTE.sent
    const secondary = t.kind === 'read' ? NEURAL_PALETTE.run : NEURAL_PALETTE.think
    const originCol = t.originColor ?? secondary

    // 1. Anchored Origin Anchor Port + smooth Twin-Strand Lineage Arcs (no floating empty orbit ring, no coarse dashes)
    const shared = roles.sharedNode ?? t.toNode
    const caller = roles.callerNode
    if (t.pinned && t.originX !== undefined && t.originY !== undefined) {
      const ox = t.originX, oy = t.originY
      const px = shared.x, py = shared.y
      const odx = px - ox, ody = py - oy, oDist = Math.hypot(odx, ody) || 1
      const oux = odx / oDist, ouy = ody / oDist
      const onx = -ouy, ony = oux
      const endX = oDist > 16 ? px - oux * 11 : px
      const endY = oDist > 16 ? py - ouy * 11 : py
      const bow = clamp(oDist * 0.14, 7, 22)
      const mx1 = (ox + endX) * 0.5 + onx * bow
      const my1 = (oy + endY) * 0.5 + ony * bow
      const mx2 = (ox + endX) * 0.5 - onx * bow * 0.85
      const my2 = (oy + endY) * 0.5 - ony * bow * 0.85

      ctx.globalCompositeOperation = 'lighter'
      const strandBlend = mixHex(originCol, primary, 0.36)

      ctx.strokeStyle = originCol
      ctx.lineWidth = 1.05
      ctx.globalAlpha = 0.46
      ctx.beginPath()
      ctx.moveTo(ox, oy)
      ctx.quadraticCurveTo(mx1, my1, endX, endY)
      ctx.stroke()

      ctx.strokeStyle = strandBlend
      ctx.lineWidth = 0.78
      ctx.globalAlpha = 0.32
      ctx.beginPath()
      ctx.moveTo(ox, oy)
      ctx.quadraticCurveTo(mx2, my2, endX, endY)
      ctx.stroke()

      const originBeads = rich ? 3 : 2
      for (let b = 0; b < originBeads; b++) {
        const ph = live ? ((T * 0.36 + b / originBeads + i * 0.19) % 1 + 1) % 1 : (0.25 + b * 0.34) % 1
        const w = 1 - ph
        const cmx = b % 2 === 0 ? mx1 : mx2
        const cmy = b % 2 === 0 ? my1 : my2
        const bx = w * w * ox + 2 * w * ph * cmx + ph * ph * endX
        const by = w * w * oy + 2 * w * ph * cmy + ph * ph * endY
        blit(ctx, pinS(b % 2 === 0 ? originCol : strandBlend, dpr), bx, by, 10.5, 0.88)
      }

      // Breathing Origin Anchor Port docked statically on the stretched tip of the Origin shell
      const portR = 4.2 + (live ? Math.sin(T * 2.2 + i) * 0.55 : 0)
      blit(ctx, glowS(originCol, dpr), ox, oy, 22, 0.4)
      blit(ctx, pinS(originCol, dpr), ox, oy, 11, 0.92)
      ctx.strokeStyle = originCol
      ctx.lineWidth = 1.05
      ctx.globalAlpha = 0.78
      ctx.beginPath()
      ctx.arc(ox, oy, portR, 0, TAU)
      ctx.stroke()
      ctx.globalCompositeOperation = 'source-over'
      ctx.globalAlpha = 0.95
      ctx.fillStyle = mixHex(originCol, '#ffffff', 0.72)
      ctx.beginPath()
      ctx.arc(ox, oy, 1.6, 0, TAU)
      ctx.fill()

      // Subtle drifting lattice shards carried outward from the Origin shell apex into the New Lead's ghost shell
      const cdx = caller.x - ox, cdy = caller.y - oy, cDist = Math.hypot(cdx, cdy) || 1
      const cux = cdx / cDist, cuy = cdy / cDist
      const cnx = -cuy, cny = cux
      const rxRim = cDist > 34 ? caller.x - cux * 26 : caller.x
      const ryRim = cDist > 34 ? caller.y - cuy * 26 : caller.y
      const shardCount = rich ? 4 : 2
      const shardMidCol = mixHex(originCol, NEURAL_PALETTE.call, 0.48)
      for (let s = 0; s < shardCount; s++) {
        const ph = live ? ((T * (0.28 + (s % 2) * 0.05) + s / shardCount + i * 0.17) % 1 + 1) % 1 : (0.18 + s * 0.22) % 1
        const u = easeIO(ph)
        const w = 1 - u
        const side = s % 2 === 0 ? 1 : -1
        const bow = clamp(cDist * 0.22, 18, 42) * side
        const smx = (ox + rxRim) * 0.5 + cnx * bow
        const smy = (oy + ryRim) * 0.5 + cny * bow
        const sx = w * w * ox + 2 * w * u * smx + u * u * rxRim
        const sy = w * w * oy + 2 * w * u * smy + u * u * ryRim
        const rot = s * 1.9 + (live ? T * (0.9 + (s % 2) * 0.45) * side : 0.4)
        const col = ph < 0.4 ? originCol : ph < 0.78 ? shardMidCol : NEURAL_PALETTE.call
        const a = Math.sin(ph * Math.PI) * 0.78
        if (a <= 0.02) continue
        drawLatticeShard(ctx, sx, sy, 3.4 + (s % 2) * 1.1, rot, col, a, dpr, s % 2 === 0)
      }
    }

    if (t.pinned) {
      const dx = shared.x - caller.x
      const dy = shared.y - caller.y
      const dist = Math.hypot(dx, dy) || 1
      const ux = dx / dist, uy = dy / dist
      const pad0 = caller.kind === 'lead' ? 14 : caller.r * caller.orbitScale + 5
      const pad1 = 11
      const x0 = caller.x + ux * pad0, y0 = caller.y + uy * pad0
      const x1 = shared.x - ux * pad1, y1 = shared.y - uy * pad1
      const len = Math.hypot(x1 - x0, y1 - y0)

      if (len >= 8) {
        const nx = -uy, ny = ux
        const curve = clamp(len * 0.2, 12, 62) * (i % 2 === 0 ? 1 : -1)
        const mx = (x0 + x1) * 0.5 + nx * curve
        const my = (y0 + y1) * 0.5 + ny * curve

        ctx.globalCompositeOperation = 'lighter'
        ctx.strokeStyle = primary
        ctx.lineWidth = 1.65
        ctx.globalAlpha = 0.84
        ctx.beginPath()
        ctx.moveTo(x0, y0)
        ctx.quadraticCurveTo(mx, my, x1, y1)
        ctx.stroke()

        ctx.strokeStyle = secondary
        ctx.lineWidth = 0.95
        ctx.globalAlpha = 0.54
        ctx.beginPath()
        ctx.moveTo(x0, y0)
        ctx.quadraticCurveTo(mx + nx * 5.5, my + ny * 5.5, x1, y1)
        ctx.stroke()

        const qxy = (u: number): [number, number] => {
          const w = 1 - u
          return [w * w * x0 + 2 * w * u * mx + u * u * x1, w * w * y0 + 2 * w * u * my + u * u * y1]
        }
        const cmdBeads = rich ? 3 : 2
        for (let b = 0; b < cmdBeads; b++) {
          const ph = live ? ((T * 0.62 + b / cmdBeads + i * 0.21) % 1 + 1) % 1 : (0.28 + b * 0.35) % 1
          const [bx, by] = qxy(ph)
          blit(ctx, pinS(b % 2 === 0 ? primary : secondary, dpr), bx, by, 13, 0.95)
        }
        const inflowBeads = rich ? 2 : 1
        for (let b = 0; b < inflowBeads; b++) {
          const retPh = live ? 1 - (((T * 0.52 + b / inflowBeads + i * 0.37) % 1 + 1) % 1) : (0.65 - b * 0.32)
          const [rx, ry] = qxy(retPh)
          blit(ctx, pinS(b % 2 === 0 ? NEURAL_PALETTE.run : originCol, dpr), rx, ry, 11.5, 0.88)
        }
      }

      // 2. Borrowed pinned sub-agent body & rotating Dual-Tone Split Halo
      const bMeta = BRAND_META[shared.brand]
      const nodeCol = shared.brand !== 'generic' ? bMeta.primary : primary
      ctx.globalCompositeOperation = 'lighter'
      blit(ctx, glowS(nodeCol, dpr), shared.x, shared.y, 44, 0.38)
      blit(ctx, pinS(primary, dpr), shared.x, shared.y, 20, 0.96)
      ctx.globalCompositeOperation = 'source-over'
      ctx.globalAlpha = 1
      ctx.fillStyle = mixHex(nodeCol, '#ffffff', 0.72)
      ctx.beginPath()
      ctx.arc(shared.x, shared.y, 3.0, 0, TAU)
      ctx.fill()
      drawBrandNodeGlyph(ctx, shared, primary, true, T, live, 0.6, 1, 1.05)
      drawPinLockReticle(ctx, shared.x, shared.y, 8.2, primary, secondary, T, live, 0.96, originCol)
      continue
    }

    // Lead-to-Lead smooth siphon ribbon streaming from Origin shell tip into active New Lead
    const sxBase = t.originX ?? t.toNode.x
    const syBase = t.originY ?? t.toNode.y
    const sdx = t.fromNode.x - sxBase
    const sdy = t.fromNode.y - syBase
    const sDist = Math.hypot(sdx, sdy) || 1
    const sux = sdx / sDist, suy = sdy / sDist
    const snx = -suy, sny = sux
    const x0 = t.originX !== undefined ? sxBase : sxBase + sux * (t.toNode.kind === 'lead' ? 14 : t.toNode.r * t.toNode.orbitScale + 6)
    const y0 = t.originY !== undefined ? syBase : syBase + suy * (t.toNode.kind === 'lead' ? 14 : t.toNode.r * t.toNode.orbitScale + 6)
    const x1 = t.fromNode.x - sux * (t.fromNode.kind === 'lead' ? 14 : t.fromNode.r * t.fromNode.orbitScale + 5)
    const y1 = t.fromNode.y - suy * (t.fromNode.kind === 'lead' ? 14 : t.fromNode.r * t.fromNode.orbitScale + 5)
    const sLen = Math.hypot(x1 - x0, y1 - y0)

    if (t.originX !== undefined && t.originY !== undefined) {
      ctx.globalCompositeOperation = 'lighter'
      blit(ctx, glowS(originCol, dpr), t.originX, t.originY, 20, 0.36)
      blit(ctx, pinS(originCol, dpr), t.originX, t.originY, 10, 0.88)
    }

    if (sLen >= 8) {
      const curve = clamp(sLen * 0.18, 10, 52) * (i % 2 === 0 ? 1 : -1)
      const mx = (x0 + x1) * 0.5 + snx * curve
      const my = (y0 + y1) * 0.5 + sny * curve

      ctx.globalCompositeOperation = 'lighter'
      ctx.strokeStyle = primary
      ctx.lineWidth = 1.45
      ctx.globalAlpha = 0.72
      ctx.beginPath()
      ctx.moveTo(x0, y0)
      ctx.quadraticCurveTo(mx, my, x1, y1)
      ctx.stroke()

      ctx.strokeStyle = originCol
      ctx.lineWidth = 0.9
      ctx.globalAlpha = 0.44
      ctx.beginPath()
      ctx.moveTo(x0, y0)
      ctx.quadraticCurveTo(mx + snx * 5, my + sny * 5, x1, y1)
      ctx.stroke()

      const siphonBeads = rich ? 4 : 3
      for (let b = 0; b < siphonBeads; b++) {
        const ph = live ? ((T * 0.56 + b / siphonBeads + i * 0.23) % 1 + 1) % 1 : (0.2 + b * 0.26) % 1
        const w = 1 - ph
        const bx = w * w * x0 + 2 * w * ph * mx + ph * ph * x1
        const by = w * w * y0 + 2 * w * ph * my + ph * ph * y1
        blit(ctx, pinS(b % 2 === 0 ? primary : originCol, dpr), bx, by, 12.5, 0.92)
      }
      if (t.originX !== undefined) {
        const lShards = rich ? 3 : 2
        const lMidCol = mixHex(originCol, primary, 0.48)
        for (let s = 0; s < lShards; s++) {
          const ph = live ? ((T * (0.28 + (s % 2) * 0.06) + s / lShards + i * 0.21) % 1 + 1) % 1 : (0.2 + s * 0.28) % 1
          const u = easeIO(ph)
          const w = 1 - u
          const side = s % 2 === 0 ? 1 : -1
          const bow = clamp(sLen * 0.24, 14, 38) * side
          const smx = (x0 + x1) * 0.5 + snx * bow
          const smy = (y0 + y1) * 0.5 + sny * bow
          const sx = w * w * x0 + 2 * w * u * smx + u * u * x1
          const sy = w * w * y0 + 2 * w * u * smy + u * u * y1
          const a = Math.sin(ph * Math.PI) * 0.72
          if (a <= 0.02) continue
          const col = ph < 0.45 ? originCol : ph < 0.8 ? lMidCol : primary
          drawLatticeShard(ctx, sx, sy, 3.2 + (s % 2), s * 2.1 + (live ? T * side : 0), col, a, dpr, s % 2 === 0)
        }
      }
    }

    const endR = t.toNode.kind === 'dust' ? 6.5 : t.toNode.r * t.toNode.orbitScale + 4.5
    ctx.globalCompositeOperation = 'lighter'
    ctx.strokeStyle = primary
    ctx.lineWidth = 1.05
    ctx.globalAlpha = 0.68
    ctx.beginPath()
    ctx.arc(t.toNode.x, t.toNode.y, endR, 0, TAU)
    ctx.stroke()
    ctx.strokeStyle = originCol
    ctx.lineWidth = 0.75
    ctx.globalAlpha = 0.48
    ctx.beginPath()
    ctx.arc(t.toNode.x, t.toNode.y, endR + 3, 0, TAU)
    ctx.stroke()
  }
}

export function renderLiveCosmosFrame(
  ctx: CanvasRenderingContext2D,
  cosmos: LiveCosmosState,
  time: number,
  motion: NeuralMotion,
  hoverTarget: LiveTarget | null,
  selectedTarget: LiveTarget | null,
  dpr: number,
): { sessionId: string; pill: PlacedPill }[] {
  const live = motion !== 'still'
  const rich = motion === 'full'
  const T = live ? time : STILL_T
  const pills: { sessionId: string; pill: PlacedPill }[] = []
  const sysById = new Map(cosmos.systems.map(s => [s.sessionId, s]))

  for (const sys of cosmos.systems) {
    sys.state.tidalPull = null
    sys.state.siphonIn = null
  }

  const tethers = liveCosmosCrossTethers(cosmos)
  const tetheredPairs = new Set<string>()
  const hiddenBySession = new Map<string, Set<string>>()
  const borrowedWorkingByCaller = new Map<string, Set<string>>()
  const siphonTargetByOrigin = new Map<string, { callerSys: LiveCosmosSystem; hasPinnedSub: boolean; hasWorkingSub: boolean }>()

  for (const t of tethers) {
    const roles = resolveSharedTetherRoles(t)
    tetheredPairs.add(`${t.fromSessionId}\0${t.toSessionId}`)
    tetheredPairs.add(`${t.toSessionId}\0${t.fromSessionId}`)
    if (roles.sharedNode) {
      const set = hiddenBySession.get(roles.originSessionId)
      if (set) set.add(roles.sharedNode.id)
      else hiddenBySession.set(roles.originSessionId, new Set([roles.sharedNode.id]))

      if (isMovingStatus(roles.sharedNode.status)) {
        const wSet = borrowedWorkingByCaller.get(roles.callerSessionId)
        if (wSet) wSet.add(roles.sharedNode.id)
        else borrowedWorkingByCaller.set(roles.callerSessionId, new Set([roles.sharedNode.id]))
      }
    }
    const originSys = sysById.get(roles.originSessionId)
    const callerSys = sysById.get(roles.callerSessionId)
    if (originSys && callerSys && originSys !== callerSys && (roles.sharedNode !== null || t.kind !== 'read')) {
      const prev = siphonTargetByOrigin.get(originSys.sessionId)
      const hasPinnedSub = (prev?.hasPinnedSub ?? false) || roles.sharedNode !== null
      const hasWorkingSub = (prev?.hasWorkingSub ?? false) || Boolean(roles.sharedNode && isMovingStatus(roles.sharedNode.status))
      siphonTargetByOrigin.set(originSys.sessionId, {
        callerSys: prev?.hasPinnedSub && roles.sharedNode === null ? prev.callerSys : callerSys,
        hasPinnedSub,
        hasWorkingSub,
      })
    }
  }

  const dormantOriginIds = new Set<string>()
  for (const sys of cosmos.systems) {
    const lentIds = hiddenBySession.get(sys.sessionId)
    const lentCount = lentIds?.size ?? 0
    const localWorking = lentCount > 0
      ? sys.state.model.live.filter(n => n.kind !== 'lead' && !lentIds!.has(n.id) && isMovingStatus(n.status)).length
      : sys.state.model.counts.working
    if (
      !sys.state.model.leadActive &&
      sys.state.model.counts.needsYou === 0 &&
      localWorking === 0 &&
      (lentCount > 0 || siphonTargetByOrigin.has(sys.sessionId))
    ) {
      dormantOriginIds.add(sys.sessionId)
    }
  }

  const callerInflow = new Map<string, { strength: number; accent: string; ux: number; uy: number }>()
  for (const [originId, info] of siphonTargetByOrigin) {
    const originSys = sysById.get(originId)
    const callerSys = info.callerSys
    if (!originSys || !callerSys) continue
    const dx = callerSys.state.cx - originSys.state.cx
    const dy = callerSys.state.cy - originSys.state.cy
    const dist = Math.hypot(dx, dy) || 1
    const ux = dx / dist, uy = dy / dist
    const spaceScale = clamp(
      (dist - originSys.state.model.shell.r - callerSys.state.model.shell.r - 16) /
        Math.max(40, originSys.state.model.shell.r * 1.15),
      0.25,
      1,
    )
    const isDormant = dormantOriginIds.has(originId)
    originSys.state.tidalPull = {
      ux,
      uy,
      strength: (isDormant ? 0.92 : 0.6) * spaceScale,
      accent: NEURAL_PALETTE.call,
    }
    const inStrength = info.hasWorkingSub || info.hasPinnedSub ? 1.0 : 0.78
    const prevIn = callerInflow.get(callerSys.sessionId)
    if (!prevIn || inStrength > prevIn.strength) {
      callerInflow.set(callerSys.sessionId, {
        strength: inStrength,
        accent: BRAND_META[originSys.state.model.leadBrand].primary,
        ux: -ux,
        uy: -uy,
      })
    }
  }
  for (const [callerId, inflow] of callerInflow) {
    const callerSys = sysById.get(callerId)
    if (callerSys) callerSys.state.siphonIn = inflow
  }

  const bridges = liveCosmosBridges(cosmos)
  if (bridges.length > 0) {
    ctx.globalCompositeOperation = 'lighter'
    for (const [i, j] of bridges) {
      const aSys = cosmos.systems[i]
      const bSys = cosmos.systems[j]
      if (tetheredPairs.has(`${aSys.sessionId}\0${bSys.sessionId}`)) continue
      const a = aSys.state
      const b = bSys.state
      const dx = b.cx - a.cx, dy = b.cy - a.cy, len = Math.hypot(dx, dy) || 1
      const padA = a.model.shell.r * 1.05
      const padB = b.model.shell.r * 1.05
      if (len <= padA + padB) continue
      const ux = dx / len, uy = dy / len
      const x0 = a.cx + ux * padA, y0 = a.cy + uy * padA
      const x1 = b.cx - ux * padB, y1 = b.cy - uy * padB
      ctx.strokeStyle = NEURAL_PALETTE.call
      ctx.lineWidth = 0.75
      ctx.globalAlpha = 0.14
      ctx.setLineDash([2, 6])
      ctx.beginPath()
      ctx.moveTo(x0, y0)
      ctx.lineTo(x1, y1)
      ctx.stroke()
      ctx.setLineDash([])
      if (live) {
        const ph = ((T * 0.14 + i * 0.37) % 1 + 1) % 1
        blit(ctx, pinS(NEURAL_PALETTE.call, dpr), x0 + (x1 - x0) * ph, y0 + (y1 - y0) * ph, 8, 0.38)
      }
    }
  }

  const realProjects = new Set(
    cosmos.systems
      .map(s => s.project?.trim() ?? '')
      .filter(p => p.length > 0 && p.toLowerCase() !== 'no project'),
  )
  const multiProject = realProjects.size >= 2

  const focusSysId =
    (hoverTarget?.nodeId ? hoverTarget.sessionId : null) ??
    (selectedTarget?.nodeId ? selectedTarget.sessionId : null)

  const pendingSysLabels: Array<{
    sys: LiveCosmosSystem
    sysDim: number
    labelDim: number
    titleStr: string
    sub: string
    subFont: string
    subCol: string
    w: number
  }> = []

  for (const dep of cosmos.departing) {
    const prog = clamp(dep.elapsed / Math.max(0.01, dep.duration), 0, 1)
    const depDim = clamp(Math.pow(1 - prog, 0.65), 0.14, 1)
    renderNeuralFrame(ctx, dep.state, time, motion, null, null, dpr, {
      sysDim: depDim,
      skipPills: true,
    })
  }

  for (const sys of cosmos.systems) {
    const baseFocusDim = !focusSysId || focusSysId === sys.sessionId ? 1 : 0.42
    const isDormantOrigin = dormantOriginIds.has(sys.sessionId)
    const sysDim = isDormantOrigin && focusSysId !== sys.sessionId ? baseFocusDim * 0.44 : baseFocusDim
    const sysMotion: NeuralMotion = isDormantOrigin && motion === 'full' ? 'low' : motion
    const labelDim = isDormantOrigin && !focusSysId ? 0.8 : baseFocusDim

    const hId = hoverTarget?.sessionId === sys.sessionId ? hoverTarget.nodeId : null
    const sId = selectedTarget?.sessionId === sys.sessionId ? selectedTarget.nodeId : null
    const sysPills = renderNeuralFrame(ctx, sys.state, time, sysMotion, hId, sId, dpr, {
      sysDim,
      skipPills: true,
      hiddenNodeIds: hiddenBySession.get(sys.sessionId),
    })
    for (const pill of sysPills) pills.push({ sessionId: sys.sessionId, pill })

    if (cosmos.systems.length >= 2) {
      const colLimit = cosmos.viewport.width < 520 && cosmos.systems.length >= 5
        ? Math.floor(cosmos.viewport.width / 2) - 10
        : Math.max(180, Math.floor(cosmos.viewport.width / Math.min(3, cosmos.systems.length)) - 14)
      const maxTitleW = clamp(Math.max(colLimit - 6, sys.budget * 2.2), 144, 300)
      const maxSubW = clamp(Math.max(colLimit, sys.budget * 2.6), 166, 360)
      const fTitle = `600 11px ${SANS}`
      const titleStr = fitText(sys.title, fTitle, maxTitleW)

      const c = sys.state.model.counts
      const lentIds = hiddenBySession.get(sys.sessionId)
      const lentCount = lentIds?.size ?? 0
      const borrowedWorking = borrowedWorkingByCaller.get(sys.sessionId)?.size ?? 0
      const localWorking = lentCount > 0
        ? sys.state.model.live.filter(n => n.kind !== 'lead' && !lentIds!.has(n.id) && isMovingStatus(n.status)).length
        : c.working
      const originBrandCol = BRAND_META[sys.state.model.leadBrand].primary

      const fullParts: string[] = []
      if (c.needsYou) fullParts.push(`▲ ${c.needsYou} needs you`)
      if (isDormantOrigin) {
        if (lentCount > 0) fullParts.push(`${lentCount} shared`)
        else if (c.working) fullParts.push(`${c.working} working`)
      } else {
        if (borrowedWorking > 0 && localWorking === 0 && !sys.state.model.leadActive) {
          fullParts.push(`⇄ ${borrowedWorking} working`)
        } else if (localWorking) {
          fullParts.push(`${localWorking} working`)
          if (borrowedWorking > 0) fullParts.push(`⇄ ${borrowedWorking} shared`)
        } else if (sys.state.model.leadActive) {
          fullParts.push(sys.state.model.lead.status === 'thinking' ? 'lead thinking' : 'lead working')
          if (borrowedWorking > 0) fullParts.push(`⇄ ${borrowedWorking} shared`)
        } else if (borrowedWorking > 0) {
          fullParts.push(`⇄ ${borrowedWorking} working`)
        }
      }
      if (c.returning) fullParts.push(`${c.returning} ret`)
      if (c.failed) fullParts.push(`${c.failed} fail`)
      if (c.settled) fullParts.push(`${c.settled} done`)
      const hasProj = Boolean(sys.project && sys.project.toLowerCase() !== 'no project')
      const prefix = multiProject && hasProj ? `${sys.project} · ` : ''
      let subFont = `600 9px ${MONO}`
      let sub = `${prefix}${fullParts.length ? fullParts.join(' · ') : 'idle'}`
      if (fullParts.length && measure(sub, subFont) > maxSubW) {
        const compactParts: string[] = []
        if (c.needsYou) compactParts.push(`▲ ${c.needsYou} ask`)
        if (isDormantOrigin) {
          if (lentCount > 0) compactParts.push(`${lentCount} shared`)
          else if (c.working) compactParts.push(`${c.working} work`)
        } else {
          if (borrowedWorking > 0 && localWorking === 0 && !sys.state.model.leadActive) {
            compactParts.push(`⇄ ${borrowedWorking} work`)
          } else if (localWorking) {
            compactParts.push(`${localWorking} work`)
            if (borrowedWorking > 0) compactParts.push(`⇄ ${borrowedWorking} sh`)
          } else if (sys.state.model.leadActive) {
            compactParts.push(sys.state.model.lead.status === 'thinking' ? 'lead think' : 'lead work')
            if (borrowedWorking > 0) compactParts.push(`⇄ ${borrowedWorking} sh`)
          } else if (borrowedWorking > 0) {
            compactParts.push(`⇄ ${borrowedWorking} work`)
          }
        }
        if (c.returning) compactParts.push(`${c.returning} ret`)
        if (c.failed) compactParts.push(`${c.failed} fail`)
        if (c.settled) compactParts.push(`${c.settled} done`)
        sub = fitText(`${prefix}${compactParts.join(' · ')}`, subFont, maxSubW)
        if (measure(sub, subFont) > maxSubW) {
          subFont = `600 8px ${MONO}`
          sub = fitText(`${prefix}${compactParts.join(' · ')}`, subFont, maxSubW)
        }
      } else {
        sub = fitText(sub, subFont, maxSubW)
      }
      const subCol = c.needsYou > 0
        ? NEURAL_PALETTE.ask
        : isDormantOrigin
        ? mixHex(originBrandCol, NEURAL_PALETTE.muted, 0.5)
        : borrowedWorking > 0
        ? NEURAL_PALETTE.call
        : localWorking > 0 || sys.state.model.leadActive
        ? NEURAL_PALETTE.run
        : NEURAL_PALETTE.muted
      const boxW = Math.ceil(Math.max(measure(titleStr, fTitle), measure(sub, subFont))) + 10
      pendingSysLabels.push({ sys, sysDim, labelDim, titleStr, sub, subFont, subCol, w: boxW })
    }
  }

  // Pull borrowed sub-agents OUT of the old Lead's stretched shell into the calm Lagrange Bridge corridor toward the New Lead
  const pinnedByPair = new Map<string, LiveCrossTether[]>()
  for (const t of tethers) {
    const roles = resolveSharedTetherRoles(t)
    if (!roles.sharedNode) continue
    const key = `${roles.callerSessionId}\0${roles.originSessionId}`
    const arr = pinnedByPair.get(key)
    if (arr) arr.push(t)
    else pinnedByPair.set(key, [t])
  }

  const touchedSessions = new Set<string>()
  for (const group of pinnedByPair.values()) {
    const firstRoles = resolveSharedTetherRoles(group[0])
    const fromSys = sysById.get(firstRoles.callerSessionId)
    const toSys = sysById.get(firstRoles.originSessionId)
    if (!fromSys || !toSys) continue
    const dx = fromSys.state.cx - toSys.state.cx
    const dy = fromSys.state.cy - toSys.state.cy
    const dist = Math.hypot(dx, dy) || 1
    const ux = dx / dist, uy = dy / dist
    const nx = -uy, ny = ux
    const minOriginClear = Math.max(toSys.state.model.shell.r * 1.52 + 14, toSys.state.model.shell.r + 26)
    const distFromHost = clamp(
      fromSys.state.model.shell.r + 28,
      dist * 0.36,
      Math.max(fromSys.state.model.shell.r + 24, dist - Math.min(minOriginClear, dist * 0.42)),
    )

    group.forEach((t, idx) => {
      const shared = resolveSharedTetherRoles(t).sharedNode!
      const fan = (idx - (group.length - 1) / 2) * 24
      const sway = live ? Math.sin(T * 1.7 + idx * 1.3) * 1.6 : 0
      const breath = live ? Math.cos(T * 1.3 + idx * 0.9) * 1.1 : 0
      const pinX = fromSys.state.cx - ux * (distFromHost + breath) + nx * (fan + sway)
      const pinY = fromSys.state.cy - uy * (distFromHost + breath) + ny * (fan + sway)
      const pdx = pinX - toSys.state.cx
      const pdy = pinY - toSys.state.cy
      const pDist = Math.hypot(pdx, pdy) || 1
      const pullStretch = toSys.state.tidalPull ? 0.44 * toSys.state.tidalPull.strength : 0
      const portR = toSys.state.model.shell.r * (1 + pullStretch) + 2
      t.originX = toSys.state.cx + (pdx / pDist) * portR
      t.originY = toSys.state.cy + (pdy / pDist) * portR
      t.originColor = BRAND_META[toSys.state.model.leadBrand].primary
      t.pinX = pinX
      t.pinY = pinY
      t.pinned = true
      shared.x = pinX
      shared.y = pinY
      shared.z = 0.9
      shared.orbitZ = 0.9
      shared.orbitScale = 1.16
      touchedSessions.add(toSys.sessionId)
    })
  }

  for (const t of tethers) {
    if (t.pinned) continue
    const fromSys = sysById.get(t.fromSessionId)
    const toSys = sysById.get(t.toSessionId)
    if (!fromSys || !toSys) continue
    t.originColor = BRAND_META[toSys.state.model.leadBrand].primary
    if (t.toNode.kind === 'lead') {
      const pdx = fromSys.state.cx - toSys.state.cx
      const pdy = fromSys.state.cy - toSys.state.cy
      const pDist = Math.hypot(pdx, pdy) || 1
      const pullStretch = toSys.state.tidalPull ? 0.44 * toSys.state.tidalPull.strength : 0
      const portR = toSys.state.model.shell.r * (1 + pullStretch) + 2
      t.originX = toSys.state.cx + (pdx / pDist) * portR
      t.originY = toSys.state.cy + (pdy / pDist) * portR
    }
  }

  // Refresh label pill coordinates for any pulled-out pinned sub-agent so hover/needs-you pills track the new position
  if (touchedSessions.size) {
    for (let i = pills.length - 1; i >= 0; i--) {
      if (touchedSessions.has(pills[i].sessionId)) pills.splice(i, 1)
    }
    for (const sid of touchedSessions) {
      const sys = sysById.get(sid)
      if (!sys) continue
      const hId = hoverTarget?.sessionId === sid ? hoverTarget.nodeId : null
      const sId = selectedTarget?.sessionId === sid ? selectedTarget.nodeId : null
      const updated = computeVisibleLabels(sys.state, hId ?? sId, dpr)
      for (const pill of updated) pills.push({ sessionId: sid, pill })
    }
  }

  // Draw glowing cross-session borrowed-worker tethers & pinned node bodies
  drawCrossTethers(ctx, tethers, T, live, rich, dpr)

  // Draw collision-free system titles + summaries (flipping above when stretched downward or colliding)
  if (pendingSysLabels.length) {
    const placedBoxes: Array<{ x: number; y: number; w: number; h: number }> = []
    const obstacles = [
      ...cosmos.systems.map(s => {
        const r = Math.max(s.state.model.shell.r + 8, s.state.ry * 0.72)
        return { x: s.state.cx - r, y: s.state.cy - r, w: r * 2, h: r * 2, sid: s.sessionId }
      }),
      ...tethers
        .filter(t => t.pinned)
        .map(t => {
          const shared = resolveSharedTetherRoles(t).sharedNode ?? t.toNode
          return { x: shared.x - 16, y: shared.y - 16, w: 32, h: 32, sid: '' }
        }),
      ...tethers
        .filter(t => t.originX !== undefined && t.originY !== undefined)
        .map(t => ({
          x: t.originX! - 14, y: t.originY! - 14, w: 28, h: 28, sid: '',
        })),
    ]
    const boxH = 26
    const maxW = cosmos.viewport.width
    const maxH = cosmos.viewport.height

    for (const item of pendingSysLabels) {
      const { sys, labelDim, titleStr, sub, subFont, subCol, w } = item
      const s = sys.state
      const baseTopBelow = clamp(sys.labelY - 11, 10, maxH - boxH - 4)
      const baseTopAbove = clamp(s.cy - Math.max(s.ry, s.model.shell.r) - 24, 6, maxH - boxH - 4)
      const cxClamped = clamp(s.cx, w * 0.5 + 8, Math.max(w * 0.5 + 8, maxW - w * 0.5 - 8))
      const preferAbove = Boolean(s.tidalPull && s.tidalPull.uy > 0.35 && baseTopAbove >= 8)
      const candidates = [
        { cx: cxClamped, top: baseTopBelow, pref: preferAbove ? 95 : 0 },
        { cx: cxClamped, top: baseTopAbove, pref: preferAbove ? 0 : 80 },
        { cx: clamp(s.cx + 56, w * 0.5 + 8, Math.max(w * 0.5 + 8, maxW - w * 0.5 - 8)), top: baseTopBelow, pref: 220 },
        { cx: clamp(s.cx - 56, w * 0.5 + 8, Math.max(w * 0.5 + 8, maxW - w * 0.5 - 8)), top: baseTopBelow, pref: 220 },
        { cx: cxClamped, top: clamp(baseTopBelow + 28, 10, maxH - boxH - 4), pref: 340 },
        { cx: cxClamped, top: clamp(baseTopAbove - 28, 6, maxH - boxH - 4), pref: 380 },
      ]

      let chosen = candidates[0]
      let bestCost = Infinity
      for (const c of candidates) {
        const bx = c.cx - w / 2
        const by = c.top
        let cost = c.pref
        for (const p of placedBoxes) {
          const ix = Math.min(bx + w + 6, p.x + p.w) - Math.max(bx - 6, p.x)
          const iy = Math.min(by + boxH + 4, p.y + p.h) - Math.max(by - 4, p.y)
          if (ix > 0 && iy > 0) cost += ix * iy * 25
        }
        for (const ob of obstacles) {
          if (ob.sid === sys.sessionId) continue
          const ix = Math.min(bx + w, ob.x + ob.w) - Math.max(bx, ob.x)
          const iy = Math.min(by + boxH, ob.y + ob.h) - Math.max(by, ob.y)
          if (ix > 0 && iy > 0) cost += ix * iy * 12
        }
        if (cost < bestCost) {
          bestCost = cost
          chosen = c
        }
        if (cost === 0) break
      }

      placedBoxes.push({ x: chosen.cx - w / 2, y: chosen.top, w, h: boxH })
      ctx.globalCompositeOperation = 'source-over'
      ctx.font = `600 11px ${SANS}`
      ctx.fillStyle = NEURAL_PALETTE.ivory
      ctx.globalAlpha = 0.92 * labelDim
      ctx.textAlign = 'center'
      ctx.textBaseline = 'alphabetic'
      ctx.fillText(titleStr, chosen.cx, chosen.top + 11)

      ctx.font = subFont
      ctx.fillStyle = subCol
      ctx.globalAlpha = 0.85 * labelDim
      ctx.fillText(sub, chosen.cx, chosen.top + 22)
    }
  }

  // Always keep Needs-You / Hover labels crisply legible on top of all nodes and beams
  if (pills.length) drawPlacedPills(ctx, pills.map(p => p.pill))

  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = 1
  ctx.textAlign = 'left'
  return pills
}

export function hitLiveCosmos(
  cosmos: LiveCosmosState,
  x: number,
  y: number,
  pills: readonly { sessionId: string; pill: PlacedPill }[],
): LiveTarget | null {
  for (const t of liveCosmosCrossTethers(cosmos)) {
    const roles = resolveSharedTetherRoles(t)
    if (roles.sharedNode && Math.hypot(roles.sharedNode.x - x, roles.sharedNode.y - y) <= 15) {
      return { sessionId: roles.originSessionId, nodeId: roles.sharedNode.id }
    }
  }
  for (const sys of cosmos.systems) {
    const sysPills = pills.filter(p => p.sessionId === sys.sessionId).map(p => p.pill)
    const nodeId = hitNeuralNode(sys.state, x, y, sysPills)
    if (nodeId) return { sessionId: sys.sessionId, nodeId }
  }
  for (const sys of cosmos.systems) {
    const s = sys.state
    const nx = (x - s.cx) / Math.max(1, s.rx + 16)
    const ny = (y - s.cy) / Math.max(1, s.ry + 28)
    if (nx * nx + ny * ny <= 1) return { sessionId: sys.sessionId, nodeId: null }
  }
  return null
}

const STANDBY_GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

/** Static calm 3D geodesic Dormant Resonance Sphere rendered when Live mode is in Standby (0 FPS). */
export function renderLiveStandbyFrame(
  ctx: CanvasRenderingContext2D,
  viewport: NeuralViewport,
  dpr: number,
): void {
  const w = Math.max(1, viewport.width)
  const h = Math.max(1, viewport.height)
  const cx = w * 0.5
  const cy = Math.max(76, h * 0.44)
  const r = clamp(Math.min(w, h) * 0.16, 46, 84)
  const yaw = 0.42
  const pitch = 0.28
  const cyaw = Math.cos(yaw)
  const syaw = Math.sin(yaw)
  const cp = Math.cos(pitch)
  const sp = Math.sin(pitch)

  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = 1
  ctx.fillStyle = NEURAL_PALETTE.bgMid
  ctx.fillRect(0, 0, w, h)

  // Subtle background micro-grid using fillRect only (0 live gradients, 0 shadowBlur)
  const step = 28
  for (let y = 20; y < h - 12; y += step) {
    for (let x = 20; x < w - 12; x += step) {
      const d = Math.hypot((x - cx) / Math.max(1, w * 0.55), (y - cy) / Math.max(1, h * 0.55))
      const a = Math.max(0, 0.03 * (1 - d * 0.6))
      if (a <= 0.005) continue
      ctx.fillStyle = rgba('#ebe0c6', a)
      ctx.fillRect(x, y, 1, 1)
    }
  }

  ctx.globalCompositeOperation = 'lighter'
  blit(ctx, glowS('#7ea3b8', dpr), cx, cy, r * 3.1, 0.2)

  ctx.lineWidth = 0.7
  ctx.strokeStyle = '#7ea3b8'
  ctx.globalAlpha = 0.13
  ctx.beginPath()
  ctx.arc(cx, cy, r * 1.42, 0, TAU)
  ctx.stroke()

  ctx.strokeStyle = '#9cb4a8'
  ctx.globalAlpha = 0.17
  ctx.beginPath()
  ctx.arc(cx, cy, r * 1.02, 0, TAU)
  ctx.stroke()

  const pts: Array<{ ux: number; uy: number; uz: number; x: number; y: number; depth: number }> = []
  const count = 24
  for (let i = 0; i < count; i++) {
    const y0 = 1 - (i / (count - 1)) * 2
    const rad = Math.sqrt(Math.max(0, 1 - y0 * y0))
    const th = i * STANDBY_GOLDEN_ANGLE
    const ux = Math.cos(th) * rad
    const uy = y0
    const uz = Math.sin(th) * rad
    const x1 = ux * cyaw - uz * syaw
    const z1 = ux * syaw + uz * cyaw
    const y2 = uy * cp - z1 * sp
    const z2 = uy * sp + z1 * cp
    pts.push({
      ux,
      uy,
      uz,
      x: cx + x1 * r,
      y: cy + y2 * r * 0.94,
      depth: clamp((z2 + 1) * 0.5, 0, 1),
    })
  }

  ctx.lineWidth = 0.65
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    for (let j = i + 1; j < pts.length; j++) {
      const b = pts[j]
      const dist = Math.hypot(a.ux - b.ux, a.uy - b.uy, a.uz - b.uz)
      if (dist > 0.96) continue
      const avgD = (a.depth + b.depth) * 0.5
      ctx.strokeStyle = avgD > 0.5 ? '#7ea3b8' : '#9cb4a8'
      ctx.globalAlpha = 0.06 + avgD * 0.12
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.stroke()
    }
  }

  for (const p of pts) {
    if (p.depth > 0.45) {
      blit(ctx, pinS('#d4c9b2', dpr), p.x, p.y, 4.2 + p.depth * 2.2, 0.28 + p.depth * 0.34)
    } else {
      ctx.fillStyle = '#7ea3b8'
      ctx.globalAlpha = 0.18 + p.depth * 0.2
      ctx.beginPath()
      ctx.arc(p.x, p.y, 1.3, 0, TAU)
      ctx.fill()
    }
  }

  blit(ctx, rayS('#d4c9b2', dpr), cx, cy, 46, 0.34)
  blit(ctx, glowS('#9cb4a8', dpr), cx, cy, 34, 0.32)
  blit(ctx, pinS('#f5e8cc', dpr), cx, cy, 11, 0.82)

  ctx.strokeStyle = '#9cb4a8'
  ctx.lineWidth = 1
  ctx.globalAlpha = 0.44
  ctx.beginPath()
  ctx.arc(cx, cy, 9.5, 0, TAU)
  ctx.stroke()

  ctx.restore()
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = 1
}

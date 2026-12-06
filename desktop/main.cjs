'use strict'
const { app, BrowserWindow, dialog, ipcMain, Menu, Notification, utilityProcess, screen, powerMonitor } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const t3CLI = require('./t3-cli.cjs').createT3CLI()

app.setName('Agent Flow')
if (process.platform === 'win32' && typeof app.setAppUserModelId === 'function') {
  app.setAppUserModelId('com.agentflow.desktop')
}
const shellURL = pathToFileURL(path.join(__dirname, 'shell.html')).href
let win
let orbWin
let orbExpanded = false
let lastNotificationAt = 0
const recentNotificationTags = new Map()
function showDesktopNotification(payload, source) {
  if (source === 'main' && orbWin) return { shown: false }
  if (source === 'main' && win && !win.isDestroyed()) {
    const visible = typeof win.isVisible === 'function' ? win.isVisible() : true
    const focused = typeof win.isFocused === 'function' ? win.isFocused() : false
    if (visible && focused) return { shown: false }
  }
  if (!Notification || typeof Notification.isSupported !== 'function' || !Notification.isSupported()) return { shown: false }
  if (!payload || typeof payload !== 'object') return { shown: false }
  const cleanText = (value, max) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
  const title = cleanText(payload.title, 80)
  const body = cleanText(payload.body, 140)
  if (!title || !body) return { shown: false }
  const tag = cleanText(payload.tag, 120)
  const sessionId = cleanText(payload.sessionId, 128)
  const agentId = cleanText(payload.agentId, 128)
  const now = Date.now()
  for (const [key, at] of recentNotificationTags) {
    if (now - at >= 15000) recentNotificationTags.delete(key)
  }
  if (now - lastNotificationAt < 1500) return { shown: false }
  if (tag && recentNotificationTags.has(tag)) return { shown: false }
  lastNotificationAt = now
  if (tag) recentNotificationTags.set(tag, now)
  const notice = new Notification({ title, body, silent: payload.silent === true })
  notice.on?.('click', () => {
    if (orbWin) {
      closeOrb()
    } else {
      if (win && !win.isDestroyed() && typeof win.isMinimized === 'function' && win.isMinimized() && typeof win.restore === 'function') {
        win.restore()
      }
      restoreMain()
    }
    if (sessionId && agentId && win && !win.isDestroyed()) {
      win.webContents.send('desktop:focus-agent', { sessionId, agentId })
    }
  })
  notice.show()
  return { shown: true }
}
// Orb sizes: small (status light), medium (default), large (the original size).
const ORB_SCALES = [0.65, 0.8, 1]
// 60px above the lens holds the lead's latest reply.
const ORB_BASE = { width: 260, height: 330 }
const ORB_TASKBAR_SNAP_PX = 14
const orbSize = () => {
  const scale = ORB_SCALES.includes(settings.orbScale) ? settings.orbScale : 0.8
  return { width: Math.round(ORB_BASE.width * scale), height: Math.round(ORB_BASE.height * scale), scale }
}
function snapOrbY(y, height, area) {
  const clamped = Math.max(area.y, Math.min(Math.round(y), area.y + area.height - height))
  const bottomY = area.y + area.height - height
  return bottomY - clamped <= ORB_TASKBAR_SNAP_PX ? bottomY : clamped
}
function isOrbDockedBottom() {
  if (!orbWin || orbWin.isDestroyed()) return false
  const bounds = orbWin.getBounds()
  const { width, height } = orbSize()
  const orbX = orbExpanded ? bounds.x + orbLayout.left : bounds.x
  const orbY = orbExpanded ? bounds.y + orbLayout.top : bounds.y
  const area = screen.getDisplayMatching({ x: orbX, y: orbY, width, height }).workArea
  return Math.abs((orbY + height) - (area.y + area.height)) <= 2
}
let worker
let pendingWorker
let settings = { alwaysOnTop: true, lastFolder: '', widgetMode: true, runtime: 'auto', dock: 'off', dockWidth: 380,
  widgetSize: { width: 360, height: 360 }, fullSize: { width: 1120, height: 800 }, orbAudioReactive: true, orbDarkBackdrop: false }
let orbDockedBottom = true
let docking = false
let state = { folder: '', url: '', busy: false, error: '', sourceStatus: '' }
let quitting = false
const lastInput = new WeakMap()
function trackInput(window) {
  const record = (_event, input) => {
    if (input.type === 'keyDown' || input.type === 'rawKeyDown' || input.type === 'mouseDown') lastInput.set(window, Date.now())
  }
  window.webContents.on('before-input-event', record)
  // Native WebContents input also covers mouse presses routed to the embedded frame.
  window.webContents.on('input-event', record)
}
function requireGesture(window, channel) {
  if (!channel.endsWith(':t3-send') && !channel.endsWith(':t3-start')) return
  const at = lastInput.get(window)
  if (at === undefined || Date.now() - at > 5000) throw new Error('Press Send to send a prompt.')
}
function trustedOrb(event) {
  return orbWin && event.sender === orbWin.webContents && event.senderFrame === orbWin.webContents.mainFrame
    && event.senderFrame.url === `${state.url}/?orb=1`
}
function isTrustedOrbDisplayRequest(request) {
  if (process.platform !== 'win32') return false
  if (settings.orbAudioReactive === false) return false
  if (!orbWin || orbWin.isDestroyed()) return false
  const frame = request?.frame
  if (!frame || frame !== orbWin.webContents.mainFrame) return false
  if (frame.url !== `${state.url}/?orb=1`) return false
  return Boolean(request.audioRequested)
}

function settingsPath() { return path.join(app.getPath('userData'), 'desktop-settings.json') }
function loadSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    settings = {
      alwaysOnTop: typeof saved.alwaysOnTop === 'boolean' ? saved.alwaysOnTop : true,
      lastFolder: typeof saved.lastFolder === 'string' ? saved.lastFolder : '',
      widgetMode: typeof saved.widgetMode === 'boolean' ? saved.widgetMode : true,
      runtime: saved.runtime === 't3' || saved.runtime === 't3-all' ? saved.runtime : 'auto',
      widgetSize: validSize(saved.widgetSize, 260, 260, { width: 360, height: 360 }),
      fullSize: validSize(saved.fullSize, 620, 440, { width: 1120, height: 800 }),
      dock: saved.dock === 'left' || saved.dock === 'right' ? saved.dock : 'off',
      dockWidth: Number.isInteger(saved.dockWidth) && saved.dockWidth >= 260 && saved.dockWidth <= 1600 ? saved.dockWidth : 380,
      orbPosition: validPosition(saved.orbPosition),
      orbScale: ORB_SCALES.includes(saved.orbScale) ? saved.orbScale : 0.8,
      orbAudioReactive: typeof saved.orbAudioReactive === 'boolean' ? saved.orbAudioReactive : true,
      orbDarkBackdrop: saved.orbDarkBackdrop === true,
    }
  } catch { /* First launch or invalid settings: use defaults. */ }
}
function validPosition(value) {
  return value && Number.isInteger(value.x) && Number.isInteger(value.y) && Math.abs(value.x) <= 100000 && Math.abs(value.y) <= 100000
    ? { x: value.x, y: value.y } : undefined
}
function validSize(value, minWidth, minHeight, fallback) {
  return value && Number.isInteger(value.width) && Number.isInteger(value.height)
    && value.width >= minWidth && value.height >= minHeight && value.width <= 7680 && value.height <= 4320
    ? { width: value.width, height: value.height } : fallback
}
function rememberSize() {
  if (!win || win.isDestroyed() || win.isMaximized() || win.isMinimized()) return
  const { width, height } = win.getBounds()
  if (settings.dock !== 'off') { settings.dockWidth = width; return }
  settings[settings.widgetMode ? 'widgetSize' : 'fullSize'] = { width, height }
}
function saveSettings() {
  const file = settingsPath()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(settings, null, 2))
  fs.renameSync(`${file}.tmp`, file)
}
function snapshot() { return { ...state, ...settings, orbOpen: Boolean(orbWin) } }
function publish() {
  if (win && !win.isDestroyed()) win.webContents.send('desktop:state', snapshot())
}
function retire(child) {
  if (!child) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(() => { child.kill(); resolve() }, 2000)
    child.once('exit', () => { clearTimeout(timer); resolve() })
    try { child.postMessage('stop') } catch { clearTimeout(timer); child.kill(); resolve() }
  })
}

// 'all T3 projects' needs no folder: the home folder only serves as the worker's working directory.
const ALL_T3 = 't3-all'
/** The source mode a chosen folder opens in: picking a folder leaves 'all T3 projects'. */
function folderRuntime() { return settings.runtime === ALL_T3 ? 't3' : settings.runtime }
function openAllT3() { return openFolder(app.getPath('home'), ALL_T3) }

async function openFolder(folder, runtime = folderRuntime()) {
  if (state.busy || quitting) return snapshot()
  state.error = ''
  let candidate
  try {
    folder = fs.realpathSync(folder)
    if (!fs.statSync(folder).isDirectory()) throw new Error('Please select a folder.')
    const sameFolder = process.platform === 'win32' ? state.folder.toLowerCase() === folder.toLowerCase() : state.folder === folder
    if (worker && state.url && sameFolder && settings.runtime === runtime) return snapshot()
    state.busy = true
    publish()
    candidate = utilityProcess.fork(path.join(__dirname, 'dist/worker.cjs'), [folder, runtime], {
      cwd: folder,
      serviceName: 'Agent Flow workspace',
      stdio: 'pipe',
    })
    pendingWorker = candidate
    let sourceStatus = ''
    candidate.on('message', message => {
      if (message?.type !== 'source-status' || typeof message.message !== 'string') return
      sourceStatus = message.message
      if (worker === candidate || pendingWorker === candidate) { state.sourceStatus = sourceStatus; publish() }
    })
    let diagnostics = ''
    candidate.stderr?.on('data', chunk => { diagnostics = (diagnostics + chunk.toString()).slice(-2000) })
    candidate.stdout?.on('data', () => {})
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('Workspace took too long to open. Please try again.')), 90000)
      const onExit = code => finish(new Error(diagnostics || `Workspace service exited (${code}).`))
      const onMessage = message => {
        if (message?.type === 'ready' && /^http:\/\/127\.0\.0\.1:\d+$/.test(message.url)) finish(null, message.url)
        if (message?.type === 'error') finish(new Error(message.message))
      }
      function finish(error, value) {
        clearTimeout(timer)
        candidate.removeListener('exit', onExit)
        candidate.removeListener('message', onMessage)
        if (error) reject(error)
        else resolve(value)
      }
      candidate.once('exit', onExit)
      candidate.on('message', onMessage)
    })
    if (quitting) { await retire(candidate); return snapshot() }
    const previous = worker
    worker = candidate
    pendingWorker = undefined
    state.folder = folder
    state.url = url
    if (orbWin) orbWin.loadURL(`${url}/?orb=1`)
    state.sourceStatus = sourceStatus
    if (runtime !== ALL_T3) settings.lastFolder = folder
    settings.runtime = runtime
    worker.once('exit', code => {
      if (worker !== candidate || quitting) return
      worker = undefined
      state.url = ''
      closeOrb()
      state.error = `Workspace service stopped (${code}). Select the folder to reconnect.`
      publish()
    })
    try { saveSettings() } catch (error) { state.error = `Could not remember preferences: ${error.message}` }
    publish()
    await retire(previous)
  } catch (error) {
    await retire(candidate)
    state.error = error.message
  } finally {
    if (pendingWorker === candidate) pendingWorker = undefined
    state.busy = false
    publish()
  }
  return snapshot()
}

/** Stop watching without opening anything else (leaving 'all T3 projects' with no folder to return to). */
async function stopWorker() {
  const previous = worker
  worker = undefined
  state.url = ''
  state.folder = ''
  closeOrb()
  await retire(previous)
}

async function chooseFolder() {
  if (state.busy) return snapshot()
  const selected = await dialog.showOpenDialog(win, {
    title: 'Choose an agent workspace',
    defaultPath: state.folder || settings.lastFolder || app.getPath('home'),
    properties: ['openDirectory'],
  })
  if (!selected.canceled && selected.filePaths[0]) return openFolder(selected.filePaths[0])
  return snapshot()
}
function togglePin() {
  settings.alwaysOnTop = !settings.alwaysOnTop
  win.setAlwaysOnTop(settings.alwaysOnTop)
  try { saveSettings() } catch (error) { state.error = `Could not remember preferences: ${error.message}` }
  publish()
  return snapshot()
}
// // Dock: pin the window to the left or right edge of its display at full work-area height. On Windows the
// edge is also reserved like the taskbar (see appbar.cjs), so other windows maximize beside it.
let appBar
let reserved = false
let dockBounds
function placeDocked(bounds) {
  docking = true
  try { win.setBounds(bounds) } finally { docking = false }
  dockBounds = win.getBounds()
}
function releaseEdge() {
  reserved = false
  appBar?.remove()
}
function applyDock() {
  if (orbWin || !win || win.isDestroyed() || settings.dock === 'off') return
  if (win.isMaximized()) win.unmaximize()
  const display = screen.getDisplayMatching(win.getBounds())
  const area = display.workArea
  const width = Math.max(260, Math.min(settings.dockWidth, area.width))
  // Once the edge is reserved the work area excludes it, so the shell's rect places the window instead.
  if (!reserved) placeDocked({ x: settings.dock === 'left' ? area.x : area.x + area.width - width, y: area.y, width, height: area.height })
  appBar?.set(settings.dock, width * (display.scaleFactor || 1))
}
function onEdgeReserved(rect) {
  if (orbWin || settings.dock === 'off' || !win || win.isDestroyed()) return
  const bounds = screen.screenToDipRect(win, rect)
  if (bounds.width <= 0 || bounds.height <= 0 || !screen.getAllDisplays().some(display => {
    const area = display.bounds || display.workArea
    return bounds.x < area.x + area.width && bounds.x + bounds.width > area.x
      && bounds.y < area.y + area.height && bounds.y + bounds.height > area.y
  })) { onEdgeUnavailable(); return }
  reserved = true
  placeDocked(bounds)
}
function onEdgeUnavailable() {
  reserved = false
  // Place the fallback without asking a failed reservation to reserve again.
  if (orbWin || !win || win.isDestroyed() || settings.dock === 'off') return
  const area = screen.getDisplayMatching(win.getBounds()).workArea
  const width = Math.max(260, Math.min(settings.dockWidth, area.width))
  placeDocked({ x: settings.dock === 'left' ? area.x : area.x + area.width - width, y: area.y, width, height: area.height })
}
function setDock(side) {
  if (side !== 'left' && side !== 'right' && side !== 'off') throw new Error('Unknown dock side')
  if (side === settings.dock) return snapshot()
  if (settings.dock === 'off') rememberSize()
  settings.dock = side
  win.setMinimumSize(settings.widgetMode || side !== 'off' ? 260 : 620, settings.widgetMode ? 260 : 440)
  if (side !== 'off') applyDock()
  else {
    releaseEdge()
    const area = screen.getDisplayMatching(win.getBounds()).workArea
    const size = settings.widgetMode ? settings.widgetSize : settings.fullSize
    const width = Math.min(size.width, area.width)
    const height = Math.min(size.height, area.height)
    const bounds = win.getBounds()
    win.setBounds({ width, height, y: area.y + Math.round((area.height - height) / 2),
      x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)) })
  }
  try { saveSettings() } catch (error) { state.error = `Could not remember preferences: ${error.message}` }
  publish()
  return snapshot()
}
function toggleDock() {
  if (settings.dock !== 'off') return setDock('off')
  const bounds = win.getBounds()
  const area = screen.getDisplayMatching(bounds).workArea
  return setDock(bounds.x + bounds.width / 2 < area.x + area.width / 2 ? 'left' : 'right')
}
// The user dragged a docked window away from where it was docked: treat that as undocking.
function onMoved() {
  if (docking || settings.dock === 'off' || !win || win.isDestroyed() || !dockBounds) return
  const bounds = win.getBounds()
  if (Math.abs(bounds.x - dockBounds.x) <= 8 && Math.abs(bounds.y - dockBounds.y) <= 8) return
  settings.dock = 'off'
  releaseEdge()
  const area = screen.getDisplayMatching(bounds).workArea
  const size = settings.widgetMode ? settings.widgetSize : settings.fullSize
  win.setMinimumSize(settings.widgetMode ? 260 : 620, settings.widgetMode ? 260 : 440)
  win.setBounds({ x: bounds.x, y: bounds.y, width: Math.min(size.width, area.width), height: Math.min(size.height, area.height) })
  try { saveSettings() } catch { /* The window still moves if settings cannot be saved. */ }
  publish()
}
function onResized() {
  if (docking || settings.dock === 'off' || !win || win.isDestroyed()) return
  settings.dockWidth = win.getBounds().width
  applyDock()
  try { saveSettings() } catch { /* Resizing still works if settings cannot be saved. */ }
}
function toggleWidget() {
  if (settings.dock !== 'off') {
    settings.widgetMode = !settings.widgetMode
    win.setMinimumSize(260, settings.widgetMode ? 260 : 440)
    applyDock()
    try { saveSettings() } catch (error) { state.error = `Could not remember preferences: ${error.message}` }
    publish()
    return snapshot()
  }
  rememberSize()
  const previous = win.getNormalBounds()
  if (win.isMaximized()) win.unmaximize()
  settings.widgetMode = !settings.widgetMode
  const size = settings.widgetMode ? settings.widgetSize : settings.fullSize
  const area = screen.getDisplayMatching(previous).workArea
  const width = Math.min(size.width, area.width)
  const height = Math.min(size.height, area.height)
  win.setMinimumSize(settings.widgetMode ? 260 : 620, settings.widgetMode ? 260 : 440)
  win.setBounds({ width, height,
    x: Math.max(area.x, Math.min(previous.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(previous.y, area.y + area.height - height)),
  })
  try { saveSettings() } catch (error) { state.error = `Could not remember preferences: ${error.message}` }
  publish()
  return snapshot()
}
function resizeWidget(size) {
  if (settings.dock !== 'off' && size && Number.isFinite(size.width)) {
    settings.dockWidth = Math.max(260, Math.round(size.width))
    applyDock()
    if (size.finished === true) try { saveSettings() } catch { /* Resizing is still available if settings cannot be saved. */ }
    return
  }
  if (!settings.widgetMode || !size || !Number.isFinite(size.width) || !Number.isFinite(size.height)) return
  const bounds = win.getBounds()
  const area = screen.getDisplayMatching(bounds).workArea
  const width = Math.max(260, Math.min(Math.round(size.width), area.width))
  const height = Math.max(260, Math.min(Math.round(size.height), area.height))
  win.setBounds({ ...bounds, width, height })
  if (size.finished === true) {
    rememberSize()
    try { saveSettings() } catch { /* Resizing is still available if settings cannot be saved. */ }
  }
}
function restoreMain() {
  if (quitting || !win || win.isDestroyed()) return
  win.show()
  win.focus()
  if (settings.dock !== 'off') applyDock()
  publish()
}
function nearestWorkArea(rect, displays) {
  const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  const distance = a => Math.max(a.x - center.x, 0, center.x - a.x - a.width) ** 2
    + Math.max(a.y - center.y, 0, center.y - a.y - a.height) ** 2
  return displays.map(display => display.workArea).reduce((nearest, a) => distance(a) < distance(nearest) ? a : nearest)
}
function resolveOrbStartPosition(saved, size, displays, fallbackArea) {
  if (!saved) {
    return {
      x: Math.max(fallbackArea.x, fallbackArea.x + fallbackArea.width - size.width - 24),
      y: Math.max(fallbackArea.y, fallbackArea.y + fallbackArea.height - size.height),
    }
  }
  const onScreen = displays.some(({ workArea: a }) =>
    saved.x >= a.x && saved.y >= a.y && saved.x + size.width <= a.x + a.width && saved.y + size.height <= a.y + a.height)
  if (onScreen) return { x: saved.x, y: saved.y }
  const area = displays.length ? nearestWorkArea({ ...saved, ...size }, displays) : fallbackArea
  return {
    x: Math.max(area.x, Math.min(saved.x, area.x + area.width - size.width)),
    y: snapOrbY(saved.y, size.height, area),
  }
}
const denyAllPermissions = (_contents, _permission, callback) => callback(false)
function clearOrbSessionHandlers(session) {
  if (!session) return
  if (typeof session.setDisplayMediaRequestHandler === 'function') session.setDisplayMediaRequestHandler(null)
  if (typeof session.setPermissionRequestHandler === 'function') session.setPermissionRequestHandler(denyAllPermissions)
}
function closeOrb() {
  if (!orbWin) return
  const closing = orbWin
  orbWin = undefined
  if (!closing.isDestroyed()) clearOrbSessionHandlers(closing.webContents?.session)
  closing.destroy()
  restoreMain()
}
function openFullFromOrb(payload) {
  closeOrb()
  const clean = value => typeof value === 'string' ? value.trim().slice(0, 128) : ''
  const sessionId = clean(payload?.sessionId)
  const agentId = clean(payload?.agentId)
  if (sessionId && agentId && win && !win.isDestroyed()) {
    win.webContents.send('desktop:focus-agent', { sessionId, agentId })
  }
}
function toggleOrb() {
  if (orbWin) { closeOrb(); return snapshot() }
  if (!state.url) {
    state.error = 'Open a workspace before switching to the orb.'
    publish()
    return snapshot()
  }
  const area = screen.getDisplayMatching(win.getBounds()).workArea
  orbExpanded = false
  orbLayout = { left: 0, top: 0, panel: 'below' }
  const position = resolveOrbStartPosition(settings.orbPosition, orbSize(), screen.getAllDisplays(), area)
  const orb = orbWin = new BrowserWindow({
    ...position, width: orbSize().width, height: orbSize().height, resizable: false, maximizable: false, minimizable: false,
    skipTaskbar: true, hasShadow: false, transparent: true, backgroundColor: '#00000000', frame: false, focusable: true,
    webPreferences: { preload: path.join(__dirname, 'orb-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  })
  orb.setIgnoreMouseEvents(true, { forward: true })
  trackInput(orb)
  orb.setAlwaysOnTop(true, 'floating')
  orb.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  orb.webContents.on('will-navigate', (event, url) => { if (url !== `${state.url}/?orb=1`) event.preventDefault() })
  const orbSession = orb.webContents.session
  orbSession.setPermissionRequestHandler((contents, permission, callback) => {
    const allowDisplay = permission === 'display-capture'
      && process.platform === 'win32'
      && settings.orbAudioReactive !== false
      && Boolean(
        orbWin
        && !orbWin.isDestroyed()
        && contents === orbWin.webContents
        && orbWin.webContents.mainFrame?.url === `${state.url}/?orb=1`,
      )
    callback(allowDisplay)
  })
  if (typeof orbSession.setDisplayMediaRequestHandler === 'function') {
    orbSession.setDisplayMediaRequestHandler((request, callback) => {
      if (!isTrustedOrbDisplayRequest(request)) { callback({}); return }
      try { callback({ video: orbWin.webContents.mainFrame, audio: 'loopback' }) }
      catch { callback({}) }
    })
  }
  orb.on('closed', () => {
    clearOrbSessionHandlers(orbSession)
    if (orbWin !== orb) return
    orbWin = undefined
    restoreMain()
  })
  // The page learns its size and layout once loaded and after every change.
  orbDockedBottom = isOrbDockedBottom()
  orb.webContents.on('did-finish-load', () => sendOrbLayout(orbExpanded))
  orb.loadURL(`${state.url}/?orb=1`)
  win.hide()
  if (settings.dock !== 'off') releaseEdge()
  publish()
  return snapshot()
}
// Where the orb canvas sits inside the expanded window, so the orb itself never moves on screen.
let orbLayout = { left: 0, top: 0, panel: 'below' }
function setOrbExpanded(value) {
  if (typeof value !== 'boolean' || value === orbExpanded) return
  const bounds = orbWin.getBounds()
  // The orb's own top-left on screen (also correct after the expanded window was dragged).
  const orbAt = orbExpanded ? { x: bounds.x + orbLayout.left, y: bounds.y + orbLayout.top } : { x: bounds.x, y: bounds.y }
  const area = screen.getDisplayMatching(bounds).workArea
  const clamp = (v, low, high) => Math.round(Math.max(low, Math.min(v, high)))
  let next
  if (value) {
    const { width: orbWidth, height: orbHeight } = orbSize()
    const width = 380, height = orbHeight + 250
    // Open the panel below when it fits, otherwise above, so the orb stays where the user put it.
    const panel = orbAt.y + height <= area.y + area.height ? 'below' : 'above'
    const x = clamp(orbAt.x - (width - orbWidth) / 2, area.x, area.x + area.width - width)
    const y = clamp(panel === 'below' ? orbAt.y : orbAt.y - (height - orbHeight), area.y, area.y + area.height - height)
    orbLayout = { left: orbAt.x - x, top: orbAt.y - y, panel }
    next = { x, y, width, height }
  } else {
    orbLayout = { left: 0, top: 0, panel: 'below' }
    const { width, height } = orbSize()
    next = { x: clamp(orbAt.x, area.x, area.x + area.width - width), y: clamp(orbAt.y, area.y, area.y + area.height - height), width, height }
  }
  orbWin.setResizable(true)
  try { orbWin.setBounds(next) }
  finally { orbWin.setResizable(false) }
  orbExpanded = value
  sendOrbLayout(value)
  orbWin.setIgnoreMouseEvents(!value, { forward: true })
  orbWin.setFocusable(value)
  if (value) orbWin.focus()
}
function sendOrbLayout(expanded) {
  if (!orbWin || orbWin.isDestroyed()) return
  const dockedBottom = isOrbDockedBottom()
  orbDockedBottom = dockedBottom
  orbWin.webContents.send('orb:layout', {
    expanded,
    ...orbLayout,
    scale: orbSize().scale,
    dockedBottom,
    audioReactive: settings.orbAudioReactive !== false,
    darkBackdrop: settings.orbDarkBackdrop === true,
  })
}
/** Optional solid dark glass behind the Orb for maximum contrast; off by default (smoked crystal glass by default). */
function setOrbDarkBackdrop(enabled) {
  if (typeof enabled !== 'boolean' || enabled === (settings.orbDarkBackdrop === true)) return
  settings.orbDarkBackdrop = enabled
  try { saveSettings() } catch (error) { state.error = `Could not remember preferences: ${error.message}` }
  sendOrbLayout(orbExpanded)
  publish()
}
function setOrbAudioReactive(enabled) {
  if (typeof enabled !== 'boolean' || enabled === (settings.orbAudioReactive !== false)) return
  settings.orbAudioReactive = enabled
  try { saveSettings() } catch (error) { state.error = `Could not remember preferences: ${error.message}` }
  sendOrbLayout(orbExpanded)
  publish()
}
/** Resize the orb around its centre and remember the choice. */
function setOrbScale(scale) {
  if (!orbWin || !ORB_SCALES.includes(scale) || scale === settings.orbScale) return
  if (orbExpanded) setOrbExpanded(false)
  const before = orbWin.getBounds()
  const centre = { x: before.x + before.width / 2, y: before.y + before.height / 2 }
  settings.orbScale = scale
  const { width, height } = orbSize()
  const area = screen.getDisplayMatching(before).workArea
  const x = Math.round(Math.max(area.x, Math.min(centre.x - width / 2, area.x + area.width - width)))
  const y = snapOrbY(centre.y - height / 2, height, area)
  orbWin.setResizable(true)
  try { orbWin.setBounds({ x, y, width, height }) }
  finally { orbWin.setResizable(false) }
  settings.orbPosition = { x, y }
  try { saveSettings() } catch (error) { state.error = `Could not remember preferences: ${error.message}` }
  sendOrbLayout(false)
}
function openProject(payload) {
  const root = t3CLI.projectRoot(payload?.root)
  // Watching every project already shows the new thread's team.
  if (settings.runtime === ALL_T3) return snapshot()
  return openFolder(root)
}
function reclampWindows() {
  for (const window of [orbWin, settings.dock === 'off' ? win : undefined]) {
    if (!window || window.isDestroyed()) continue
    const bounds = window.getBounds()
    const displays = screen.getAllDisplays()
    if (!displays.length) continue
    if (displays.some(({ workArea: a }) => bounds.x >= a.x && bounds.y >= a.y
      && bounds.x + bounds.width <= a.x + a.width && bounds.y + bounds.height <= a.y + a.height)) continue
    const area = nearestWorkArea(bounds, displays)
    const next = { ...bounds, x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - bounds.width)),
      y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - bounds.height)) }
    const orbAt = { x: next.x + orbLayout.left, y: next.y + orbLayout.top }
    window.setBounds(next)
    if (window === orbWin) {
      const placed = window.getBounds()
      settings.orbPosition = orbAt
      // Re-derive the offsets from the orb's new screen position after moving the panel.
      orbLayout = { ...orbLayout, left: orbAt.x - placed.x, top: orbAt.y - placed.y }
      sendOrbLayout(orbExpanded)
      try { saveSettings() } catch { /* Display recovery must still work. */ }
    }
  }
  applyDock()
}
function registerIPC() {
  const actions = {
    'desktop:t3-send': t3CLI.t3Send,
    'desktop:t3-start': t3CLI.t3Start,
    'desktop:open-project': openProject,
    'desktop:state': snapshot,
    'desktop:choose-folder': chooseFolder,
    'desktop:open-last': () => settings.lastFolder ? openFolder(settings.lastFolder) : snapshot(),
    'desktop:open-all-t3': openAllT3,
    'desktop:toggle-pin': togglePin,
    'desktop:toggle-widget': toggleWidget,
    'desktop:toggle-dock': toggleDock,
    'desktop:toggle-orb': toggleOrb,
    'desktop:set-dock': setDock,
    'desktop:set-runtime': async value => {
      if (value !== 'auto' && value !== 't3' && value !== ALL_T3) throw new Error('Unknown source mode')
      if (state.busy || value === settings.runtime) return snapshot()
      if (value === ALL_T3) return openAllT3()
      const folder = settings.runtime === ALL_T3 ? settings.lastFolder : state.folder
      if (folder) return openFolder(folder, value)
      if (settings.runtime === ALL_T3) await stopWorker()
      settings.runtime = value
      try { saveSettings() } catch (error) { state.error = `Could not remember preferences: ${error.message}` }
      publish()
      return snapshot()
    },
    'desktop:minimize': () => win.minimize(),
    'desktop:close': () => win.close(),
    'desktop:resize-widget': resizeWidget,
    'desktop:notify': payload => showDesktopNotification(payload, 'main'),
  }
  for (const [channel, handler] of Object.entries(actions)) ipcMain.handle(channel, (event, payload) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== shellURL) {
      throw new Error('Untrusted desktop request')
    }
    requireGesture(win, channel)
    return handler(payload)
  })
  const orbActions = {
    'orb:set-expanded': setOrbExpanded,
    'orb:set-interactive': value => {
      if (typeof value === 'boolean') orbWin.setIgnoreMouseEvents(orbExpanded ? false : !value, { forward: true })
    },
    'orb:move-to': value => {
      if (!value || !Number.isFinite(value.x) || !Number.isFinite(value.y) || (value.done !== undefined && typeof value.done !== 'boolean')) return
      const { width, height } = orbExpanded ? orbWin.getBounds() : orbSize()
      const area = screen.getDisplayMatching({ x: Math.round(value.x), y: Math.round(value.y), width, height }).workArea
      const x = Math.max(area.x, Math.min(Math.round(value.x), area.x + area.width - width))
      const y = orbExpanded
        ? Math.max(area.y, Math.min(Math.round(value.y), area.y + area.height - height))
        : snapOrbY(value.y, height, area)
      orbWin.setBounds({ x, y, width, height })
      const nextDocked = isOrbDockedBottom()
      if (nextDocked !== orbDockedBottom) sendOrbLayout(orbExpanded)
      if (value.done === true) {
        const actual = orbWin.getBounds()
        if (actual.width !== width || actual.height !== height) {
          orbWin.setResizable(true)
          try { orbWin.setBounds({ x, y, width, height }) }
          finally { orbWin.setResizable(false) }
        }
        // Remember the orb itself, not the larger expanded window around it.
        settings.orbPosition = { x: x + orbLayout.left, y: y + orbLayout.top }
        try { saveSettings() } catch (error) { state.error = `Could not remember preferences: ${error.message}` }
        publish()
      }
    },
    'orb:open-full': openFullFromOrb,
    'orb:menu': () => Menu.buildFromTemplate([
      { label: 'Open Agent Flow', click: closeOrb },
      { label: 'Size', submenu: [['Small', 0.65], ['Medium', 0.8], ['Large', 1]].map(([label, scale]) => ({
        label, type: 'radio', checked: orbSize().scale === scale, click: () => setOrbScale(scale) })) },
      { label: 'Audio reactive', type: 'checkbox', checked: settings.orbAudioReactive !== false,
        click: () => setOrbAudioReactive(!(settings.orbAudioReactive !== false)) },
      { label: 'Dark backdrop', type: 'checkbox', checked: settings.orbDarkBackdrop === true,
        click: () => setOrbDarkBackdrop(!(settings.orbDarkBackdrop === true)) },
      { type: 'separator' },
      { label: 'Quit Agent Flow', click: () => app.quit() },
    ]).popup({ window: orbWin }),
  }
  for (const [channel, handler] of Object.entries(orbActions)) ipcMain.on(channel, (event, payload) => {
    if (trustedOrb(event)) handler(payload)
  })
  for (const [channel, handler] of Object.entries({
    'orb:t3-send': t3CLI.t3Send,
    'orb:t3-start': t3CLI.t3Start,
    'orb:open-project': openProject,
    'orb:notify': payload => showDesktopNotification(payload, 'orb'),
  })) {
    ipcMain.handle(channel, (event, payload) => {
      if (!trustedOrb(event)) throw new Error('Untrusted orb request')
      requireGesture(orbWin, channel)
      return handler(payload)
    })
  }
}
function createWindow() {
  const size = settings.widgetMode ? settings.widgetSize : settings.fullSize
  win = new BrowserWindow({
    title: 'Agent Flow', ...size, minWidth: settings.widgetMode || settings.dock !== 'off' ? 260 : 620, minHeight: settings.widgetMode ? 260 : 440,
    frame: false,
    backgroundColor: '#191b16', alwaysOnTop: settings.alwaysOnTop,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  trackInput(win)
  win.webContents.on('will-navigate', (event, url) => { if (url !== shellURL) event.preventDefault() })
  win.webContents.session.setPermissionRequestHandler(denyAllPermissions)
  win.on('page-title-updated', event => event.preventDefault())
  if (process.platform === 'win32') {
    appBar = require('./appbar.cjs').createAppBar(() => win.getNativeWindowHandle().readBigUInt64LE(0).toString(), onEdgeReserved, onEdgeUnavailable)
    if (typeof win.hookWindowMessage === 'function') win.hookWindowMessage(0x81AF, wParam => {
      if (wParam.readUInt32LE(0) === 1) applyDock()
    })
  }
  win.on('closed', releaseEdge)
  win.on('moved', onMoved)
  win.on('resized', onResized)
  screen.on?.('display-metrics-changed', reclampWindows)
  screen.on?.('display-removed', reclampWindows)
  powerMonitor?.on('resume', () => { setTimeout(() => { if (!quitting) applyDock() }, 3000) })
  applyDock()
  win.on('close', () => {
    rememberSize()
    try { saveSettings() } catch { /* Closing still works if preferences cannot be written. */ }
  })
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Workspace', submenu: [
      { label: 'Choose folder…', accelerator: 'CmdOrCtrl+O', click: chooseFolder },
      { label: 'Toggle always on top', accelerator: 'CmdOrCtrl+Shift+T', click: togglePin },
      { label: 'Toggle widget', accelerator: 'CmdOrCtrl+Shift+W', click: toggleWidget },
      { label: 'Orb mode', accelerator: 'CmdOrCtrl+Shift+O', click: toggleOrb },
      { label: 'Dock left', accelerator: 'CmdOrCtrl+Shift+Left', click: () => setDock('left') },
      { label: 'Dock right', accelerator: 'CmdOrCtrl+Shift+Right', click: () => setDock('right') },
      { label: 'Undock', accelerator: 'CmdOrCtrl+Shift+D', click: () => setDock('off') },
      { type: 'separator' }, { role: 'quit' },
    ] },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { role: 'togglefullscreen' }] },
  ]))
  win.loadFile(path.join(__dirname, 'shell.html'))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus() } })
  app.whenReady().then(() => {
    loadSettings(); registerIPC(); createWindow()
    // 'All T3 projects' needs no folder choice, so it reopens by itself.
    if (settings.runtime === ALL_T3) openAllT3()
  }).catch(error => {
    dialog.showErrorBox('Agent Flow could not start', error.message)
    app.quit()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', event => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    closeOrb()
    releaseEdge()
    Promise.all([retire(worker), retire(pendingWorker)]).finally(() => app.quit())
  })
}

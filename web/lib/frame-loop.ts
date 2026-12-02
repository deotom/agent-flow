export interface FrameDriver {
  request: (callback: (time: number) => void) => number
  cancel: (id: number) => void
  delay: (callback: () => void, ms: number) => number
  clear: (id: number) => void
  now: () => number
}
/** Keep drawing aligned to display refresh; hidden views have no scheduled callbacks. */
export function createFrameLoop(driver: FrameDriver, callback: (time: number) => void, interval: () => number) {
  let running = false
  let frame: number | null = null
  let nextAt: number | null = null
  let previousSpacing = 0
  const tick = (time: number) => {
    frame = null
    if (!running) return
    const spacing = Math.max(0, interval())
    if (nextAt === null) nextAt = time
    if (spacing < previousSpacing) nextAt = Math.min(nextAt, time + spacing)
    previousSpacing = spacing
    try {
      if (time + 0.01 >= nextAt) {
        const deadline = nextAt
        // Carry the fractional frame remainder, and skip missed slots rather than burst.
        nextAt = spacing > 0 ? deadline + Math.max(1, Math.floor((time - deadline) / spacing) + 1) * spacing : time
        callback(time)
      }
    } finally { if (running) frame = driver.request(tick) }
  }
  const setVisible = (visible: boolean) => {
    if (running === visible) return
    running = visible
    if (frame !== null) driver.cancel(frame)
    frame = null
    nextAt = null
    previousSpacing = 0
    if (running) frame = driver.request(tick)
  }
  return { setVisible, dispose: () => setVisible(false) }
}

/**
 * A loop that exists only while there is something to draw. `frame` returns the milliseconds until the
 * next frame it wants, or null to stop; then nothing stays scheduled until `invalidate()`.
 */
export function createDemandLoop(driver: Omit<FrameDriver, 'now'>, frame: (time: number) => number | null) {
  let visible = true
  let request: number | null = null
  let timer: number | null = null
  const cancel = () => {
    if (request !== null) driver.cancel(request)
    if (timer !== null) driver.clear(timer)
    request = timer = null
  }
  const run = (time: number) => {
    request = null
    if (!visible) return
    const wait = frame(time)
    if (wait === null || !visible || request !== null || timer !== null) return
    // Sleep through most of a long interval, so a capped rate does not wake on every display refresh.
    if (wait > 12) timer = driver.delay(() => { timer = null; request = driver.request(run) }, wait - 8)
    else request = driver.request(run)
  }
  /** Draw once on the next display frame (and carry on if that frame asks for more). */
  const invalidate = () => {
    if (!visible || request !== null) return
    if (timer !== null) { driver.clear(timer); timer = null }
    request = driver.request(run)
  }
  return {
    invalidate,
    setVisible(next: boolean) {
      if (visible === next) return
      visible = next
      if (next) invalidate()
      else cancel()
    },
    idle: () => request === null && timer === null,
    dispose() { visible = false; cancel() },
  }
}

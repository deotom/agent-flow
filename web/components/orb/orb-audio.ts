/**
 * Local system audio loopback analyzer for the Holo-Emitter Dock.
 * Uses Electron display-capture audio loopback (zero microphone, zero recording, zero destination output).
 */

export const ORB_AUDIO_BAND_COUNT = 9
export const ORB_AUDIO_SILENCE_MS = 1500
export const ORB_AUDIO_ACTIVE_THRESHOLD = 0.035

export interface OrbAudioFrame {
  bands: number[]
  bass: number
  energy: number
  active: boolean
}

export interface OrbAudioMeterState extends OrbAudioFrame {
  lastSoundAt: number
  lastStepAt: number
}

export type OrbAudioStatus = 'off' | 'connecting' | 'ready' | 'unavailable'

export interface OrbAudioCaptureOptions {
  retryDelaysMs?: readonly number[]
}

export interface OrbAudioController {
  sample(nowMs: number): OrbAudioFrame
  setPaused(paused: boolean): void
  resume(): void
  stop(): void
  status(): OrbAudioStatus
  lastError(): string | null
}

/** Log-spaced audible Hz intervals mapped to the 9 Orb resonance bands (low -> high). */
const BAND_HZ_RANGES: readonly [number, number][] = [
  [40, 100],
  [100, 220],
  [220, 420],
  [420, 800],
  [800, 1400],
  [1400, 2600],
  [2600, 4800],
  [4800, 8500],
  [8500, 14500],
]

/** Monotonic low -> high fallback bin intervals for small synthetic 32-bin arrays in unit tests. */
const FALLBACK_BIN_RANGES: readonly [number, number][] = [
  [1, 1],
  [2, 2],
  [3, 4],
  [5, 6],
  [7, 9],
  [10, 12],
  [13, 16],
  [17, 21],
  [22, 26],
]

const NON_RECOVERABLE_ERRORS = new Set([
  'NotAllowedError',
  'SecurityError',
  'NotSupportedError',
  'PermissionDeniedError',
])

const ATTACK_TAU_MS = 42
const DECAY_TAU_MS = 145
const NOISE_FLOOR = 0.04
const SNAP_EPS = 0.008
const BASS_ACTIVE_THRESHOLD = 0.06
const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [1500, 3000, 6000]

const scratchTargets = new Array<number>(ORB_AUDIO_BAND_COUNT).fill(0)
let cachedBinCount = -1
let cachedSampleRateHz: number | undefined = undefined
let cachedBandRanges: Array<[number, number]> | null = null

/** Derive 9 monotonic low-to-high FFT bin ranges from binCount and sampleRateHz (Hz-aware for >=256 bins). */
export function orbAudioBandRanges(binCount: number, sampleRateHz?: number): Array<[number, number]> {
  if (binCount <= 1) {
    return Array.from({ length: ORB_AUDIO_BAND_COUNT }, () => [-1, -1])
  }
  if ((sampleRateHz && sampleRateHz > 0) || binCount >= 256) {
    const rate = sampleRateHz && sampleRateHz > 0 ? sampleRateHz : 48000
    const nyquist = rate / 2
    const binHz = nyquist / binCount
    return BAND_HZ_RANGES.map(([loHz, hiHz]) => {
      if (loHz >= nyquist) return [-1, -1]
      const start = Math.max(1, Math.floor(loHz / binHz))
      if (start >= binCount) return [-1, -1]
      const end = Math.min(binCount - 1, Math.max(start, Math.ceil(hiHz / binHz) - 1))
      return [start, end]
    })
  }
  return FALLBACK_BIN_RANGES.map(([start, end]) =>
    start >= binCount ? [-1, -1] : [start, Math.min(binCount - 1, end)],
  )
}

function getCachedBandRanges(binCount: number, sampleRateHz?: number): Array<[number, number]> {
  if (cachedBandRanges && cachedBinCount === binCount && cachedSampleRateHz === sampleRateHz) {
    return cachedBandRanges
  }
  cachedBinCount = binCount
  cachedSampleRateHz = sampleRateHz
  cachedBandRanges = orbAudioBandRanges(binCount, sampleRateHz)
  return cachedBandRanges
}

function smoothToward(current: number, target: number, dtMs: number): number {
  const tau = target > current ? ATTACK_TAU_MS : DECAY_TAU_MS
  const alpha = 1 - Math.exp(-dtMs / tau)
  return current + (target - current) * alpha
}

function shapeBinValue(normalized: number): number {
  if (normalized <= NOISE_FLOOR) return 0
  const gated = (normalized - NOISE_FLOOR) / (1 - NOISE_FLOOR)
  return Math.min(1, Math.pow(gated, 0.85))
}

/** Create a clean zero-initialized spectrum meter state. */
export function createOrbAudioMeter(): OrbAudioMeterState {
  return {
    bands: Array<number>(ORB_AUDIO_BAND_COUNT).fill(0),
    bass: 0,
    energy: 0,
    active: false,
    lastSoundAt: -Infinity,
    lastStepAt: 0,
  }
}

/** Step FFT byte bins into 9 monotonic low-to-high spectrum bands with attack/decay smoothing and silence sleep. */
export function stepOrbAudioMeter(
  state: OrbAudioMeterState,
  rawFreqBins: ArrayLike<number> | null,
  nowMs: number,
  sampleRateHz?: number,
): OrbAudioFrame {
  const dt = state.lastStepAt > 0 ? Math.max(8, Math.min(120, nowMs - state.lastStepAt)) : 16
  state.lastStepAt = nowMs

  let targetSum = 0
  if (rawFreqBins && rawFreqBins.length > 0) {
    const ranges = getCachedBandRanges(rawFreqBins.length, sampleRateHz)
    for (let i = 0; i < ORB_AUDIO_BAND_COUNT; i++) {
      const [start, end] = ranges[i]
      if (start < 0 || start >= rawFreqBins.length) {
        scratchTargets[i] = 0
        continue
      }
      const hi = Math.min(end, rawFreqBins.length - 1)
      let sum = 0
      let count = 0
      for (let bin = start; bin <= hi; bin++) {
        sum += Math.max(0, Math.min(255, rawFreqBins[bin])) / 255
        count++
      }
      const shaped = count > 0 ? shapeBinValue(sum / count) : 0
      scratchTargets[i] = shaped
      targetSum += shaped
    }
  } else {
    scratchTargets.fill(0)
  }

  const rawBass = Math.min(1, scratchTargets[0] * 0.6 + scratchTargets[1] * 0.3 + scratchTargets[2] * 0.1)
  const rawEnergy = targetSum / ORB_AUDIO_BAND_COUNT
  const audible = rawEnergy >= ORB_AUDIO_ACTIVE_THRESHOLD || rawBass >= BASS_ACTIVE_THRESHOLD

  if (!state.active && !audible) {
    return {
      bands: state.bands,
      bass: state.bass,
      energy: state.energy,
      active: false,
    }
  }

  for (let i = 0; i < ORB_AUDIO_BAND_COUNT; i++) {
    state.bands[i] = smoothToward(state.bands[i], scratchTargets[i], dt)
  }

  state.bass = smoothToward(state.bass, rawBass, dt)
  state.energy = smoothToward(state.energy, rawEnergy, dt)

  if (audible) {
    state.lastSoundAt = nowMs
    state.active = true
  } else if (nowMs - state.lastSoundAt >= ORB_AUDIO_SILENCE_MS) {
    for (let i = 0; i < ORB_AUDIO_BAND_COUNT; i++) {
      if (state.bands[i] < SNAP_EPS) state.bands[i] = 0
    }
    if (state.bass < SNAP_EPS) state.bass = 0
    if (state.energy < SNAP_EPS) state.energy = 0
    if (state.bass === 0 && state.energy === 0 && state.bands.every(v => v === 0)) {
      state.active = false
    }
  }

  return {
    bands: state.bands,
    bass: state.bass,
    energy: state.energy,
    active: state.active,
  }
}

/** Start system audio loopback capture via `getDisplayMedia` + Web Audio `AnalyserNode`. */
export function startOrbAudioCapture(
  onStatusChange?: (status: OrbAudioStatus) => void,
  options?: OrbAudioCaptureOptions,
): OrbAudioController {
  const meter = createOrbAudioMeter()
  const retryDelays = options?.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
  let currentStatus: OrbAudioStatus = 'off'
  let errorText: string | null = null
  let stopped = false
  let paused = false
  let stream: MediaStream | null = null
  let audioCtx: AudioContext | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let analyser: AnalyserNode | null = null
  let bins: Uint8Array<ArrayBuffer> | null = null
  let captureSeq = 0
  let retryIndex = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let recoverableFailure = false

  const setStatus = (next: OrbAudioStatus) => {
    if (next === currentStatus) return
    currentStatus = next
    onStatusChange?.(next)
  }

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const cleanupMedia = () => {
    if (source) {
      try { source.disconnect() } catch { /* ignore */ }
      source = null
    }
    analyser = null
    bins = null
    if (stream) {
      for (const track of stream.getTracks()) {
        try { track.stop() } catch { /* ignore */ }
      }
      stream = null
    }
    if (audioCtx) {
      try { void audioCtx.close() } catch { /* ignore */ }
      audioCtx = null
    }
  }

  const scheduleRetry = (customDelayMs?: number) => {
    clearRetryTimer()
    if (stopped || paused || !recoverableFailure) return
    if (customDelayMs === undefined && retryIndex >= retryDelays.length) return
    const delay = customDelayMs !== undefined ? customDelayMs : retryDelays[retryIndex++]
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!stopped && !paused && recoverableFailure) attemptCapture()
    }, delay)
  }

  const attemptCapture = () => {
    if (stopped || paused) return
    const seq = ++captureSeq
    clearRetryTimer()
    cleanupMedia()
    setStatus('connecting')
    navigator.mediaDevices
      .getDisplayMedia({ audio: true, video: true })
      .then(media => {
        if (stopped || seq !== captureSeq) {
          for (const track of media.getTracks()) {
            try { track.stop() } catch { /* ignore */ }
          }
          return
        }
        // Stop dummy video tracks immediately so zero screen capture stays active.
        for (const videoTrack of media.getVideoTracks()) {
          try { videoTrack.stop() } catch { /* ignore */ }
        }
        const audioTracks = media.getAudioTracks()
        if (audioTracks.length === 0) {
          for (const track of media.getTracks()) {
            try { track.stop() } catch { /* ignore */ }
          }
          errorText = 'No audio track returned'
          cleanupMedia()
          recoverableFailure = true
          setStatus('unavailable')
          scheduleRetry()
          return
        }

        stream = media
        audioTracks[0]?.addEventListener?.('ended', () => {
          if (stopped || seq !== captureSeq) return
          errorText = 'Audio loopback track ended'
          cleanupMedia()
          recoverableFailure = true
          setStatus('unavailable')
          scheduleRetry()
        })

        const ctx = new AudioContext()
        audioCtx = ctx
        const src = ctx.createMediaStreamSource(media)
        source = src
        const node = ctx.createAnalyser()
        node.fftSize = 1024
        node.smoothingTimeConstant = 0.72
        node.minDecibels = -85
        node.maxDecibels = -18
        // Analyser only reads FFT data locally; never connect to ctx.destination.
        src.connect(node)

        analyser = node
        bins = new Uint8Array(new ArrayBuffer(node.frequencyBinCount))
        retryIndex = 0
        recoverableFailure = false

        if (paused) {
          void ctx.suspend().catch(() => {})
        } else if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {})
        }
        setStatus('ready')
      })
      .catch(err => {
        if (stopped || seq !== captureSeq) return
        errorText = err instanceof Error ? err.message : String(err)
        cleanupMedia()
        const errName = err && typeof err === 'object' && 'name' in err
          ? String((err as { name?: unknown }).name)
          : ''
        if (NON_RECOVERABLE_ERRORS.has(errName)) {
          recoverableFailure = false
          setStatus('unavailable')
          return
        }
        recoverableFailure = true
        setStatus('unavailable')
        scheduleRetry()
      })
  }

  const onDeviceChange = () => {
    if (stopped || paused || !recoverableFailure || currentStatus !== 'unavailable') return
    retryIndex = 0
    scheduleRetry(Math.min(500, retryDelays[0] ?? 500))
  }

  if (
    typeof navigator === 'undefined' ||
    typeof navigator.mediaDevices?.getDisplayMedia !== 'function' ||
    typeof AudioContext === 'undefined'
  ) {
    errorText = 'Display audio capture API is unavailable'
    setStatus('unavailable')
  } else {
    navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange)
    attemptCapture()
  }

  return {
    sample(nowMs: number): OrbAudioFrame {
      if (stopped || paused || currentStatus !== 'ready' || !analyser || !bins) {
        return stepOrbAudioMeter(meter, null, nowMs, audioCtx?.sampleRate)
      }
      analyser.getByteFrequencyData(bins)
      return stepOrbAudioMeter(meter, bins, nowMs, audioCtx?.sampleRate)
    },
    setPaused(nextPaused: boolean) {
      if (stopped || nextPaused === paused) return
      paused = nextPaused
      if (paused) {
        clearRetryTimer()
        if (audioCtx && audioCtx.state === 'running') void audioCtx.suspend().catch(() => {})
        return
      }
      if (audioCtx && audioCtx.state === 'suspended') {
        void audioCtx.resume().catch(() => {})
      } else if (recoverableFailure && currentStatus === 'unavailable' && !retryTimer) {
        retryIndex = 0
        attemptCapture()
      }
    },
    resume() {
      if (stopped || paused || !audioCtx || audioCtx.state !== 'suspended') return
      void audioCtx.resume().catch(() => {})
    },
    stop() {
      if (stopped) return
      stopped = true
      captureSeq++
      clearRetryTimer()
      if (typeof navigator !== 'undefined') {
        navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange)
      }
      cleanupMedia()
      setStatus('off')
    },
    status() {
      return currentStatus
    },
    lastError() {
      return errorText
    },
  }
}

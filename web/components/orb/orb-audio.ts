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

export interface OrbAudioController {
  sample(nowMs: number): OrbAudioFrame
  setPaused(paused: boolean): void
  resume(): void
  stop(): void
  status(): OrbAudioStatus
  lastError(): string | null
}

export const IDLE_ORB_AUDIO_FRAME: OrbAudioFrame = Object.freeze({
  bands: [0, 0, 0, 0, 0, 0, 0, 0, 0],
  bass: 0,
  energy: 0,
  active: false,
})

const BUCKET_RANGES: readonly [number, number][] = [
  [1, 2],
  [3, 5],
  [6, 10],
  [11, 16],
  [17, 26],
]

const ATTACK_TAU_MS = 42
const DECAY_TAU_MS = 145
const NOISE_FLOOR = 0.04
const SNAP_EPS = 0.008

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

/** Step FFT byte bins into 9 symmetric spectrum bands with attack/decay smoothing and silence sleep. */
export function stepOrbAudioMeter(
  state: OrbAudioMeterState,
  rawFreqBins: ArrayLike<number> | null,
  nowMs: number,
): OrbAudioFrame {
  const dt = state.lastStepAt > 0 ? Math.max(8, Math.min(120, nowMs - state.lastStepAt)) : 16
  state.lastStepAt = nowMs

  const buckets = [0, 0, 0, 0, 0]
  if (rawFreqBins && rawFreqBins.length > 0) {
    for (let i = 0; i < BUCKET_RANGES.length; i++) {
      const [start, end] = BUCKET_RANGES[i]
      if (start >= rawFreqBins.length) continue
      const hi = Math.min(end, rawFreqBins.length - 1)
      let sum = 0
      let count = 0
      for (let bin = start; bin <= hi; bin++) {
        sum += Math.max(0, Math.min(255, rawFreqBins[bin])) / 255
        count++
      }
      buckets[i] = count > 0 ? shapeBinValue(sum / count) : 0
    }
  }

  const targets = [
    buckets[4],
    buckets[3],
    buckets[2],
    buckets[1],
    buckets[0],
    buckets[1],
    buckets[2],
    buckets[3],
    buckets[4],
  ]

  for (let i = 0; i < ORB_AUDIO_BAND_COUNT; i++) {
    state.bands[i] = smoothToward(state.bands[i], targets[i], dt)
  }

  const rawBass = Math.min(1, buckets[0] * 0.75 + buckets[1] * 0.25)
  const rawEnergy = (buckets[0] + buckets[1] + buckets[2] + buckets[3] + buckets[4]) / 5
  state.bass = smoothToward(state.bass, rawBass, dt)
  state.energy = smoothToward(state.energy, rawEnergy, dt)

  if (rawEnergy >= ORB_AUDIO_ACTIVE_THRESHOLD) {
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
export function startOrbAudioCapture(onStatusChange?: (status: OrbAudioStatus) => void): OrbAudioController {
  const meter = createOrbAudioMeter()
  let currentStatus: OrbAudioStatus = 'off'
  let errorText: string | null = null
  let stopped = false
  let paused = false
  let stream: MediaStream | null = null
  let audioCtx: AudioContext | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let analyser: AnalyserNode | null = null
  let bins: Uint8Array<ArrayBuffer> | null = null

  const setStatus = (next: OrbAudioStatus) => {
    if (next === currentStatus) return
    currentStatus = next
    onStatusChange?.(next)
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

  if (
    typeof navigator === 'undefined' ||
    typeof navigator.mediaDevices?.getDisplayMedia !== 'function' ||
    typeof AudioContext === 'undefined'
  ) {
    errorText = 'Display audio capture API is unavailable'
    setStatus('unavailable')
  } else {
    setStatus('connecting')
    navigator.mediaDevices
      .getDisplayMedia({ audio: true, video: true })
      .then(media => {
        if (stopped) {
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
          setStatus('unavailable')
          return
        }

        stream = media
        audioTracks[0]?.addEventListener?.('ended', () => {
          if (stopped) return
          errorText = 'Audio loopback track ended'
          cleanupMedia()
          setStatus('unavailable')
        })

        const ctx = new AudioContext()
        const src = ctx.createMediaStreamSource(media)
        const node = ctx.createAnalyser()
        node.fftSize = 64
        node.smoothingTimeConstant = 0.72
        node.minDecibels = -85
        node.maxDecibels = -18
        // Analyser only reads FFT data locally; never connect to ctx.destination.
        src.connect(node)

        audioCtx = ctx
        source = src
        analyser = node
        bins = new Uint8Array(new ArrayBuffer(node.frequencyBinCount))

        if (paused) {
          void ctx.suspend().catch(() => {})
        } else if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {})
        }
        setStatus('ready')
      })
      .catch(err => {
        if (stopped) return
        errorText = err instanceof Error ? err.message : String(err)
        cleanupMedia()
        setStatus('unavailable')
      })
  }

  return {
    sample(nowMs: number): OrbAudioFrame {
      if (stopped || paused || currentStatus !== 'ready' || !analyser || !bins) {
        return stepOrbAudioMeter(meter, null, nowMs)
      }
      analyser.getByteFrequencyData(bins)
      return stepOrbAudioMeter(meter, bins, nowMs)
    },
    setPaused(nextPaused: boolean) {
      if (stopped || nextPaused === paused) return
      paused = nextPaused
      if (!audioCtx) return
      if (paused && audioCtx.state === 'running') void audioCtx.suspend().catch(() => {})
      else if (!paused && audioCtx.state === 'suspended') void audioCtx.resume().catch(() => {})
    },
    resume() {
      if (stopped || paused || !audioCtx || audioCtx.state !== 'suspended') return
      void audioCtx.resume().catch(() => {})
    },
    stop() {
      if (stopped) return
      stopped = true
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

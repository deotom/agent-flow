export type AnimationMode = 'full' | 'low' | 'off'
export type LiveViewMode = 'live' | 'focus'
export const LIVE_VIEW_MODE_STORAGE_KEY = 'agent-flow:live-view-mode'
export function readLiveViewMode(storage?: Pick<Storage, 'getItem'> | null): LiveViewMode {
  try {
    const store = storage === undefined ? (typeof window !== 'undefined' ? window.localStorage : null) : storage
    return store?.getItem(LIVE_VIEW_MODE_STORAGE_KEY) === 'focus' ? 'focus' : 'live'
  } catch {
    return 'live'
  }
}
export function writeLiveViewMode(mode: LiveViewMode, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    const store = storage === undefined ? (typeof window !== 'undefined' ? window.localStorage : null) : storage
    store?.setItem(LIVE_VIEW_MODE_STORAGE_KEY, mode)
  } catch { /* ignore storage restrictions */ }
}
export function shouldAutoSelectSession(locked: boolean, selected: string | null): boolean { return !locked || !selected }
export function animationFrameInterval(mode: AnimationMode): number { return mode === 'low' ? 1000 / 24 : mode === 'off' ? 1000 / 12 : 1000 / 60 }
export function transcriptPage<T>(messages: T[], count: number): T[] { return messages.slice(-Math.max(100, count)) }

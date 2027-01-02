const STALE_MS = 120_000

export interface SessionRunSignal {
  signal: 'idle' | 'running' | 'stale'
  ageMs?: number
}

function eventTime(iso: string | undefined): number {
  const time = Date.parse(iso ?? '')
  return Number.isFinite(time) && time > 0 ? time : 0
}

export function latestEventTimeISO(a: string | undefined, b: string | undefined): string | undefined {
  if (!a) return b
  if (!b) return a
  return eventTime(a) >= eventTime(b) ? a : b
}

export function deriveSessionRunSignal({
  running,
  updatedAt,
  lastActivityAt,
  now,
}: {
  running: boolean
  updatedAt: string
  lastActivityAt?: string
  now: number
}): SessionRunSignal {
  if (!running) return { signal: 'idle' }

  const at = eventTime(latestEventTimeISO(updatedAt, lastActivityAt))
  const ageMs = at ? Math.max(0, now - at) : undefined
  return { signal: ageMs !== undefined && ageMs > STALE_MS ? 'stale' : 'running', ageMs }
}

export function isACPStateRunning(state?: string): boolean {
  return state === 'running' || state === 'starting'
}

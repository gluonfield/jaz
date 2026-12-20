import { apiFetch, apiWorkspaceSignal } from '@/lib/api/client'
import { threadPath } from '@/lib/api/canonicalThreads'
import type { SessionEvent } from './types'

type StreamConnection = (connected: boolean, swarmAvailable?: boolean) => void

function parseSessionEventFrame(frame: string): SessionEvent | null {
  const dataLines: string[] = []
  for (const line of frame.split('\n')) {
    if (!line || line.startsWith(':')) continue
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart())
    }
  }
  if (dataLines.length === 0) return null
  try {
    const parsed = JSON.parse(dataLines.join('\n')) as Partial<SessionEvent>
    if (typeof parsed.type !== 'string') return null
    return parsed as SessionEvent
  } catch {
    return null
  }
}

export function openSessionEvents(
  threadId: string,
  afterSeq: number,
  onEvent: (event: SessionEvent, live: boolean) => void,
  onConnection?: StreamConnection,
  syncedCursor?: () => number,
  // Everything recorded before this connection has been delivered.
  onLive?: () => void,
): () => void {
  let lastSeq = afterSeq
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  const controller = new AbortController()
  const signal = apiWorkspaceSignal(controller.signal)

  async function connect(): Promise<void> {
    if (signal.aborted) return
    const params = new URLSearchParams({ format: 'session' })
    if (syncedCursor) lastSeq = Math.max(lastSeq, syncedCursor())
    if (lastSeq > 0) params.set('after_seq', String(lastSeq))
    try {
      const response = await apiFetch(
        threadPath(threadId, '/events') + `?${params}`,
        {
          headers: { Accept: 'text/event-stream' },
          signal,
        },
      )
      if (!response.ok || !response.body) {
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          onConnection?.(false)
          return
        }
        throw new Error(`Thread event stream failed (${response.status})`)
      }
      if (signal.aborted) return
      const swarm = response.headers.get('X-Jaz-Swarm')
      onConnection?.(true, swarm === null ? undefined : swarm === 'true')
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let live = false
      let buffer = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (signal.aborted) return
        buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n')
        let sep = buffer.indexOf('\n\n')
        while (sep !== -1 && !signal.aborted) {
          const frame = buffer.slice(0, sep).replace(/\r/g, '')
          if (frame === ': live') {
            live = true
            onLive?.()
          }
          const parsed = parseSessionEventFrame(frame)
          buffer = buffer.slice(sep + 2)
          if (parsed) {
            if (typeof parsed.seq === 'number' && parsed.seq > lastSeq) lastSeq = parsed.seq
            onEvent(parsed, live)
          }
          sep = buffer.indexOf('\n\n')
        }
      }
    } catch {
      // Reconnect below unless closed.
    }
    if (!signal.aborted) {
      onConnection?.(false)
      retryTimer = setTimeout(() => void connect(), 2_000)
    }
  }

  function close(): void {
    if (controller.signal.aborted) return
    clearTimeout(retryTimer)
    controller.abort()
  }

  if (!signal.aborted) {
    signal.addEventListener('abort', close, { once: true })
    void connect()
  }
  return close
}

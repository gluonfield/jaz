import { apiFetch, apiSessionRevision, isCloudApiSession, onApiSessionChange } from '@/lib/api/client'
import { legacySessionPath, threadCapabilities, threadPath } from '@/lib/api/canonicalThreads'
import { openEventStream } from '@/lib/api/eventStream'
import type { SessionEvent } from './types'

export function openSessionEvents(
  sessionId: string,
  afterSeq: number,
  onEvent: (event: SessionEvent) => void,
  onConnection?: (connected: boolean) => void,
): () => void {
  if (isCloudApiSession() || threadCapabilities().sse_resume) {
    return openCanonicalThreadEvents(sessionId, afterSeq, onEvent, onConnection)
  }
  const suffix = afterSeq > 0 ? `?after_seq=${afterSeq}` : ''

  const handle = (ev: MessageEvent) => {
    try {
      onEvent(JSON.parse(ev.data as string) as SessionEvent)
    } catch {
      // skip malformed frames
    }
  }

  return openEventStream(legacySessionPath(sessionId, '/events') + suffix, { message: handle }, onConnection)
}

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
export function openCanonicalThreadEvents(
  threadId: string,
  afterSeq: number,
  onEvent: (event: SessionEvent) => void,
  onConnection?: (connected: boolean) => void,
): () => void {
  let closed = false
  let lastSeq = afterSeq
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let activeController: AbortController | null = null
  const revision = apiSessionRevision()

  async function connect(): Promise<void> {
    if (closed || apiSessionRevision() !== revision) return
    const controller = new AbortController()
    activeController = controller
    const params = new URLSearchParams({ format: 'session' })
    if (lastSeq > 0) params.set('after_seq', String(lastSeq))
    try {
      const response = await apiFetch(
        threadPath(threadId, '/events') + `?${params}`,
        {
          headers: { Accept: 'text/event-stream' },
          signal: controller.signal,
        },
      )
      if (!response.ok || !response.body) {
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          onConnection?.(false)
          return
        }
        throw new Error(`Thread event stream failed (${response.status})`)
      }
      if (closed || apiSessionRevision() !== revision) return
      onConnection?.(true)
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (closed || apiSessionRevision() !== revision) return
        buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n')
        let sep = buffer.indexOf('\n\n')
        while (sep !== -1) {
          const parsed = parseSessionEventFrame(buffer.slice(0, sep).replace(/\r/g, ''))
          buffer = buffer.slice(sep + 2)
          if (parsed) {
            if (typeof parsed.seq === 'number' && parsed.seq > lastSeq) lastSeq = parsed.seq
            onEvent(parsed)
          }
          sep = buffer.indexOf('\n\n')
        }
      }
    } catch {
      // Reconnect below unless closed.
    }
    if (!closed && apiSessionRevision() === revision) {
      onConnection?.(false)
      retryTimer = setTimeout(() => void connect(), 2_000)
    }
  }

  const unsubscribe = onApiSessionChange(close)
  function close(): void {
    closed = true
    clearTimeout(retryTimer)
    activeController?.abort()
    activeController = null
    unsubscribe()
  }

  void connect()
  return close
}

import type { ResourceTicket } from '@shared/connectionSession'
import { apiBaseUrl, apiEventSourceUrl, apiWorkspaceSignal, get, isCloudApiSession, setResourceTicket } from '@/lib/api/client'
import { fetchAuthMe } from '@/lib/api/cloudAuth'

export function openEventStream(
  path: string,
  handlers: Record<string, (event: MessageEvent) => void>,
  onConnection?: (connected: boolean) => void,
): () => void {
  let source: EventSource | undefined
  let lastEventID = ''
  let retry: ReturnType<typeof setTimeout> | undefined
  let retryMs = 2_000
  const controller = new AbortController()
  const scope = apiWorkspaceSignal()
  const signal = AbortSignal.any([scope, controller.signal])

  async function connect(): Promise<void> {
    retry = undefined
    try {
      const ticket = isCloudApiSession()
        ? (await fetchAuthMe(undefined, { signal })).ticket
        : (await get<{ resource_ticket?: ResourceTicket }>('/v1/auth/check', { signal })).resource_ticket
      if (signal.aborted) return
      setResourceTicket(apiBaseUrl(), ticket)
      const url = new URL(apiEventSourceUrl(path))
      if (lastEventID) {
        url.searchParams.set('after_seq', lastEventID)
      }
      source = new EventSource(url.toString())
      for (const [name, handler] of Object.entries(handlers)) {
        source.addEventListener(name, ((event: MessageEvent) => {
          if (signal.aborted) return
          if (event.lastEventId) {
            lastEventID = event.lastEventId
          }
          retryMs = 2_000
          handler(event)
        }) as EventListener)
      }
      source.onopen = () => {
        if (!signal.aborted) onConnection?.(true)
      }
      source.onerror = reconnect
    } catch {
      reconnect()
    }
  }

  function reconnect(): void {
    if (signal.aborted || retry !== undefined) return
    source?.close()
    retry = setTimeout(() => void connect(), retryMs)
    retryMs = Math.min(30_000, retryMs * 2)
    onConnection?.(false)
  }

  function close(): void {
    if (controller.signal.aborted) return
    controller.abort()
    clearTimeout(retry)
    source?.close()
    scope.removeEventListener('abort', close)
    onConnection?.(false)
  }
  if (!scope.aborted) {
    scope.addEventListener('abort', close, { once: true })
    void connect()
  }
  return close
}

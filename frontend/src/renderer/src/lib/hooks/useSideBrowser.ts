import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { flushSync } from 'react-dom'
import { ApiError, post } from '@/lib/api/client'
import { getSession } from '@/lib/api/sessions'
import type { BrowserCommand } from '@shared/browserControl'
import { SideBrowser } from '@/lib/sideBrowser'
import { BrowserRetention } from '@/lib/browserRetention'
import { openBrowserSocket } from '@/lib/browserConnection'
import { useBrowserSessions } from '@/lib/browserSessions'

export function useSideBrowser({ sessionId, visible, url, idleMs, controlled }: {
  sessionId: string
  visible: boolean
  url: string
  idleMs: number
  controlled: boolean
}) {
  const sessions = useBrowserSessions()
  const [resident, setResident] = useState(false)
  const browser = useMemo(() => controlled && window.jaz?.browserCommand
    ? new SideBrowser((url) => {
      setResident(true)
      sessions.open(sessionId, url)
    }, window.jaz.browserCommand, (action, signal) => post(`/v1/sessions/${encodeURIComponent(sessionId)}/browser`, action, signal), () => sessions.show(sessionId))
    : undefined, [controlled, sessionId, sessions])
  const retention = useMemo(() => new BrowserRetention(async (signal) => {
    if (!browser) return true
    try {
      const session = await getSession(sessionId, AbortSignal.any([signal, AbortSignal.timeout(10_000)]))
      return ['idle', 'error', 'interrupted'].includes(session.status) && !session.queued_messages?.length && !session.pending_steer_message
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return true
      throw error
    }
  }, () => {
    browser?.dispose()
    flushSync(() => setResident(false))
  }, idleMs), [browser, idleMs, sessionId])
  useEffect(() => {
    if (visible) setResident(true)
    retention.configure(!visible && resident)
    return () => retention.configure(false)
  }, [retention, visible, resident])

  const execute = useEffectEvent((control: SideBrowser, request: BrowserCommand) => retention.run(async () => {
    if (request.method !== 'Jaz.tab') {
      setResident(true)
      if (url && request.method !== 'Jaz.open') await control.waitForViewport()
    }
    return control.call(request)
  }))

  useEffect(() => {
    if (!browser) return
    const socket = openBrowserSocket(`/v1/sessions/${encodeURIComponent(sessionId)}/browser`, (request) => execute(browser, request))
    socket.onclose = () => sessions.update(sessionId, { controlled: false })
    return () => {
      socket.onclose = null
      socket.close()
      browser.dispose()
    }
  }, [browser, sessionId, sessions])

  return { browser, resident }
}

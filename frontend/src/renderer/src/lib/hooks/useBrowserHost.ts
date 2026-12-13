import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { browserSettingsQuery } from '@/lib/api/settings'
import { connectBrowser } from '@/lib/browserConnection'
import { clientRuntime } from '@/lib/clientRuntime'
import { useConnection } from '@/lib/connection'
import type { BrowserSessions } from '@/lib/browserSessions'

export function useBrowserHost(sessions: BrowserSessions): boolean {
  const { status, url, mode } = useConnection()
  const connected = (status === 'connected' || status === 'reconnecting') && mode !== 'cloud'
    && clientRuntime.windowKind === 'main' && Boolean(window.jaz?.browserCommand)
  const { data: settings } = useQuery({ ...browserSettingsQuery, enabled: connected })
  const enabled = connected && settings?.enabled === true
  useEffect(() => {
    if (!enabled) return
    return connectBrowser('/v1/browser/desktop', (request) => {
      if (request.method !== 'Jaz.connect' || typeof request.params?.session !== 'string' || !request.params.session) {
        throw new Error('Invalid browser connection request')
      }
      sessions.update(request.params.session, { controlled: true })
      return {}
    })
  }, [sessions, enabled, url])
  return enabled
}

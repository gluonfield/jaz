import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { apiRequestRevision } from '@/lib/api/client'
import { openEventStream } from '@/lib/api/eventStream'
import { LOCAL_WORKSPACE_ID, useCloudAccount } from '@/lib/cloudAccount'
import { useConnection } from '@/lib/connection'
import { keys } from '@/lib/query/keys'
import { setLiveInvalidations } from '@/lib/query/liveInvalidations'

export function useLocalEvents() {
  const client = useQueryClient()
  const { mode, status } = useConnection()
  const { activeWorkspaceId } = useCloudAccount()
  const revision = apiRequestRevision()
  const enabled = mode === 'local' && activeWorkspaceId === LOCAL_WORKSPACE_ID &&
    (status === 'connected' || status === 'reconnecting')
  useEffect(() => {
    if (!enabled) return
    let timer: ReturnType<typeof setTimeout> | undefined
    return openEventStream('/v1/local/events', {
      ready: () => setLiveInvalidations(client, 'local', true),
      session: () => {
        timer ??= setTimeout(() => {
          timer = undefined
          void client.invalidateQueries({ queryKey: keys.sidebarSessions })
        }, 100)
      },
      mcp_catalog: () => {
        void client.invalidateQueries({ queryKey: keys.plugins, exact: true })
        void client.invalidateQueries({ queryKey: keys.mcpApps })
      },
    }, (connected) => {
      if (!connected) {
        clearTimeout(timer)
        timer = undefined
        setLiveInvalidations(client, 'local', false)
      }
    })
  }, [client, enabled, revision])
}

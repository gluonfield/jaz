import { useQuery } from '@tanstack/react-query'
import { machineBridgeQuery } from '@/lib/api/machineBridge'
import { useCloudCatalogScope, useCloudSession, useIsCloudOnly } from '@/lib/cloudSession'
import { LOCAL_DEVICE_ID } from '@/lib/projectFolders'

// The computer whose folders this app browses and runs chats in: the Local
// backend, or the paired machine in a Cloud workspace. Cloud on the web has none.
export function useThisDeviceId(enabled = true): string | undefined {
  const cloud = useCloudSession()
  const cloudOnly = useIsCloudOnly()
  const bridge = useQuery({ ...machineBridgeQuery(useCloudCatalogScope()), enabled: enabled && cloud.active && !cloudOnly })
  if (cloudOnly) return undefined
  return cloud.active ? bridge.data?.device_id || undefined : LOCAL_DEVICE_ID
}

import { useState } from 'react'
import { useCloudSession } from '@/lib/cloudSession'

// Each workspace keeps the viewer's own project order on this device.
function storageKey(workspace: string): string {
  return `jaz.projects.order.${workspace || 'local'}`
}

function readOrder(workspace: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(storageKey(workspace)) ?? '[]')
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

export function useProjectOrder(): [string[], (ids: string[]) => void] {
  const workspace = useCloudSession().activeWorkspaceId
  const [stored, setStored] = useState(() => ({ workspace, ids: readOrder(workspace) }))
  const ids = stored.workspace === workspace ? stored.ids : readOrder(workspace)
  const save = (next: string[]) => {
    setStored({ workspace, ids: next })
    try {
      localStorage.setItem(storageKey(workspace), JSON.stringify(next))
    } catch {
      // The order is a preference; the list still works without storage.
    }
  }
  return [ids, save]
}

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { apiSessionRevision } from '@/lib/api/client'
import { openEventStream } from '@/lib/api/eventStream'
import { projectOverviewPath, projectOverviewQuery, type Project, type ProjectOverview } from '@/lib/api/projects'
import { useCloudAccount } from '@/lib/cloudAccount'
import { applyOverviewEvent } from '@/lib/projectOverview'
import { keys } from '@/lib/query/keys'

const EVENTS = ['snapshot', 'project', 'status_canvas', 'coordinator', 'thread_updated', 'thread_removed', 'routines', 'artifacts', 'files', 'counts']

// useProjectOverview reads a project's overview and keeps it live: every
// connection opens with a snapshot, and later events patch the cached copy.
export function useProjectOverview(id: string) {
  const client = useQueryClient()
  const { activeWorkspaceId } = useCloudAccount()
  const revision = apiSessionRevision()
  useEffect(() => {
    const key = keys.projectOverview(id)
    const apply = (kind: string) => (event: MessageEvent) => {
      const data = JSON.parse(event.data as string) as unknown
      if (kind === 'snapshot') void client.cancelQueries({ queryKey: key, exact: true })
      client.setQueryData<ProjectOverview>(key, (overview) => applyOverviewEvent(overview, kind, data))
      if (kind === 'project') client.setQueryData<Project>(keys.project(id), (data as { project: Project }).project)
    }
    const handlers = Object.fromEntries(EVENTS.map((kind) => [kind, apply(kind)]))
    const close = openEventStream(`${projectOverviewPath(id)}/events`, { ...handlers, closed: () => close() })
    return close
  }, [client, id, revision, activeWorkspaceId])
  return useQuery(projectOverviewQuery(id))
}

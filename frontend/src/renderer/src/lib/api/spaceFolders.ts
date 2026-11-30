import { queryOptions } from '@tanstack/react-query'
import { get, request } from '@/lib/api/client'
import { cloudWorkspaceHeaders } from '@/lib/api/cloudScope'
import { keys } from '@/lib/query/keys'

const endpoint = '/v1/cloud/space-folders'
type Bindings = Record<string, string>

export const spaceFoldersQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: keys.cloudSpaceFolders(workspaceId),
    queryFn: ({ signal }) => get<Bindings>(endpoint, { signal, headers: cloudWorkspaceHeaders(workspaceId) }),
    staleTime: 15_000,
  })

export function saveSpaceFolder(workspaceId: string, spaceId: string, path: string): Promise<Bindings> {
  return request(endpoint, {
    method: 'PUT',
    headers: { ...cloudWorkspaceHeaders(workspaceId), 'Content-Type': 'application/json' },
    body: JSON.stringify({ space_id: spaceId, path }),
  })
}

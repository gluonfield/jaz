import { type Passage, crossLine } from '@/components/launch/passage'
import { LOCAL_WORKSPACE_ID } from '@/lib/cloudWorkspaceDisplay'

export function turnToWorkspace(places: { id: string; name: string }[], from: number, to: number): Passage | undefined {
  const { id, name } = places[to]
  const palette = id === LOCAL_WORKSPACE_ID ? 0 : 1 + to % 2
  return crossLine({ kind: 'switch', name, distance: to - from, palette })
}

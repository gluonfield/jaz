import { threadPath } from '@/lib/api/canonicalThreads'
import { projectPath } from '@/lib/api/projects'
import { openEventStream } from '@/lib/api/eventStream'

export interface AtlasNode {
  id: string
  rev: number
  parent?: string
  order?: number
  title: string
  description?: string
  label?: string
  file?: string
  icon?: string
  image?: string
  metric?: { date: string; value: number }[]
}

export interface AtlasCursor {
  id: string
  name: string
  kind: 'thread' | 'bot' | 'child'
  node: string
  x: number
  y: number
}

interface AtlasDelta {
  root?: string
  nodes: (AtlasNode | { id: string; delete: true })[]
  cursors?: AtlasCursor[]
}

export interface AtlasSnapshot {
  root: string
  nodes: Map<string, AtlasNode>
  cursors: AtlasCursor[]
}

export function applyAtlasDelta(last: AtlasSnapshot | undefined, delta: AtlasDelta): AtlasSnapshot {
  const nodes = !last || delta.root ? new Map<string, AtlasNode>() : delta.nodes.length ? new Map(last.nodes) : last.nodes
  for (const node of delta.nodes) {
    if ('delete' in node) nodes.delete(node.id)
    else nodes.set(node.id, node)
  }
  return { root: delta.root ?? last?.root ?? '', nodes, cursors: delta.cursors ?? [] }
}

export function watchAtlas(thread: string, project: string, receive: (snapshot?: AtlasSnapshot) => void, connected: (open: boolean) => void) {
  let snapshot: AtlasSnapshot | undefined
  const close = openEventStream(
    (project ? projectPath(project) : threadPath(thread)) + '/atlas/events',
    {
      atlas: (event) => {
        snapshot = applyAtlasDelta(snapshot, JSON.parse(event.data))
        receive(snapshot)
      },
      closed: () => {
        close()
        receive()
      },
    },
    (open) => {
      if (!open && snapshot) receive({ ...snapshot, cursors: [] })
      connected(open)
    },
  )
  return close
}

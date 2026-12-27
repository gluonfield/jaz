import { threadPath } from '@/lib/api/canonicalThreads'
import type { AtlasCursor, AtlasNode, AtlasTopicEvent } from '@/lib/api/canonicalThreadTypes'
import { openEventStream } from '@/lib/api/eventStream'

export type { AtlasCursor, AtlasNode } from '@/lib/api/canonicalThreadTypes'

export interface AtlasSnapshot {
  topic: string
  topics: string[]
  root: string
  nodes: Map<string, AtlasNode>
  cursors: AtlasCursor[]
}

export function applyAtlasDelta(last: AtlasSnapshot | undefined, delta: AtlasTopicEvent): AtlasSnapshot {
  const nodes =
    !last || delta.root || last.topic !== delta.topic ? new Map<string, AtlasNode>() : delta.nodes.length ? new Map(last.nodes) : last.nodes
  for (const node of delta.nodes) {
    if ('delete' in node) nodes.delete(node.id)
    else nodes.set(node.id, node)
  }
  return { topic: delta.topic, topics: delta.topics, root: delta.root ?? last?.root ?? '', nodes, cursors: delta.cursors ?? [] }
}

export function watchAtlas(thread: string, topic: string, receive: (snapshot: AtlasSnapshot) => void, connected: (open: boolean) => void) {
  let snapshot: AtlasSnapshot | undefined
  const path = threadPath(thread) + '/atlas/events'
  const close = openEventStream(
    topic ? path + '?' + new URLSearchParams({ topic }) : path,
    {
      atlas_topic: (event) => {
        snapshot = applyAtlasDelta(snapshot, JSON.parse(event.data))
        receive(snapshot)
      },
      closed: () => close(),
    },
    (open) => {
      if (!open && snapshot) receive({ ...snapshot, cursors: [] })
      connected(open)
    },
  )
  return close
}

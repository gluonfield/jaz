import { expect, test } from 'bun:test'
import { applyAtlasDelta } from '@/lib/api/atlas'
import { atlasTree, metricPoints } from '@/components/atlas/tree'

test('Atlas applies resumed moves, deletions and cursor-only updates without replacing untouched nodes', () => {
  const scope = { topic: 'Jaz', topics: ['Jaz'] }
  const snapshot = applyAtlasDelta(undefined, {
    ...scope,
    seq: 1,
    root: '/thread',
    nodes: [
      { id: 'old', rev: 1, title: 'Design' },
      { id: 'new', rev: 1, title: 'Build' },
      { id: 'a', rev: 1, title: 'Plan', parent: 'old', file: 'plan.md' },
      { id: 'b', rev: 1, title: 'Log', parent: 'new', order: 2 },
    ],
  })
  const next = applyAtlasDelta(snapshot, {
    ...scope,
    seq: 3,
    nodes: [
      { id: 'old', rev: 3, delete: true },
      { id: 'a', rev: 3, title: 'Plan', parent: 'new', file: 'plan.md', order: 1 },
    ],
  })
  const tree = atlasTree(next.nodes, 'Jaz')
  expect(next.root).toBe('/thread')
  expect(next.nodes.get('b')).toBe(snapshot.nodes.get('b'))
  expect(tree.children.get('new').map((node) => node.id)).toEqual(['a', 'b'])
  expect(tree.find('design')).toEqual([])
  expect(tree.find('Jaz BUILD md').map((node) => node.id)).toEqual(['a'])
  const presence = applyAtlasDelta(next, {
    ...scope,
    seq: 3,
    nodes: [],
    cursors: [{ node: 'b', id: 'thread', kind: 'thread', name: 'Writer', x: 0.4, y: 0.7 }],
  })
  expect(presence.nodes).toBe(next.nodes)
  expect(applyAtlasDelta(presence, { ...scope, seq: 3, nodes: [] }).cursors).toEqual([])
})

test('sparklines require a dated series and space readings by elapsed time', () => {
  const first = { date: '2026-01-01', value: 5 }
  const last = { date: '2026-01-05', value: 5 }
  expect(metricPoints([first])).toBeUndefined()
  expect(metricPoints([{ value: 1 }, { value: 2 }])).toBeUndefined()
  expect(metricPoints([last, first])).toBeUndefined()
  expect(metricPoints([first, { date: '2026-01-02', value: 0 }, last]).line).toBe('2,2 14,14 50,2')
  expect(metricPoints([first, last]).line).toBe('2,8 50,8')
})

test('Atlas only enters a real branch or the content of a leaf', () => {
  const nodes = new Map([
    ['root', { id: 'root', title: 'Overview' }],
    ['fact', { id: 'fact', title: 'A fact', parent: 'root', icon: 'folder' }],
    ['visual', { id: 'visual', title: 'Detail', html: '<svg></svg>' }],
    ['image', { id: 'image', title: 'Drawing', image: 'drawing.png' }],
    ['metric', { id: 'metric', title: 'Latency', metric: [{ date: '2026-01-01', value: 5 }] }],
  ])
  const tree = atlasTree(nodes, 'Launch')
  expect(tree.destination('fact')).toBe('root')
  for (const id of ['root', 'visual', 'image', 'metric']) expect(tree.destination(id)).toBe(id)
  nodes.delete('fact')
  expect(atlasTree(nodes, 'Launch').destination('root')).toBe('')
})

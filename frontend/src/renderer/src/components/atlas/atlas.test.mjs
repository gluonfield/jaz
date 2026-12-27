import { expect, test } from 'bun:test'
import { applyAtlasDelta } from '@/lib/api/atlas'
import { atlasTree, metricPoints } from '@/components/atlas/tree'

test('Atlas applies resumed moves, deletions and cursor-only updates without replacing untouched nodes', () => {
  const snapshot = applyAtlasDelta(undefined, {
    root: '/project/files',
    nodes: [
      { id: 'old', rev: 1, title: 'Design' },
      { id: 'new', rev: 1, title: 'Build' },
      { id: 'a', rev: 1, title: 'Plan', parent: 'old', file: 'plan.md' },
      { id: 'b', rev: 1, title: 'Log', parent: 'new', order: 2 },
    ],
  })
  const next = applyAtlasDelta(snapshot, {
    nodes: [
      { id: 'old', delete: true },
      { id: 'a', rev: 3, title: 'Plan', parent: 'new', file: 'plan.md', order: 1 },
    ],
  })
  const tree = atlasTree(next.nodes, 'Jaz')
  expect(next.root).toBe('/project/files')
  expect(next.nodes.get('b')).toBe(snapshot.nodes.get('b'))
  expect(tree.children.get('new').map((node) => node.id)).toEqual(['a', 'b'])
  expect(tree.find('design')).toEqual([])
  expect(tree.find('Jaz BUILD md').map((node) => node.id)).toEqual(['a'])
  const presence = applyAtlasDelta(next, { nodes: [], cursors: [{ node: 'b', id: 'thread', kind: 'thread', name: 'Writer', x: 0.4, y: 0.7 }] })
  expect(presence.nodes).toBe(next.nodes)
  expect(applyAtlasDelta(presence, { nodes: [] }).cursors).toEqual([])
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

import type { AtlasNode } from '@/lib/api/atlas'

export type Detail =
  | { kind: 'widget'; title: string; html: string }
  | { kind: 'file'; path: string }
  | { kind: 'metric'; series: NonNullable<AtlasNode['metric']> }

export type Target = { kind: 'branch'; children: AtlasNode[] } | Detail

function targetFor(node: AtlasNode, children?: AtlasNode[]): Target | undefined {
  if (children?.length) return { kind: 'branch', children }
  if (node.html) return { kind: 'widget', title: node.title, html: node.html }
  const path = node.file || node.image
  if (path) return { kind: 'file', path }
  if (node.metric?.length) return { kind: 'metric', series: node.metric }
}

export function atlasTree(nodes: Map<string, AtlasNode>, topic: string) {
  const children = new Map<string, AtlasNode[]>()
  for (const node of nodes.values()) {
    const parent = node.parent ?? ''
    const list = children.get(parent) ?? []
    list.push(node)
    children.set(parent, list)
  }
  for (const list of children.values()) {
    list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id))
  }

  const targets = new Map<string, Target>()
  for (const node of nodes.values()) {
    const target = targetFor(node, children.get(node.id))
    if (target) targets.set(node.id, target)
  }

  function path(id: string) {
    const route: AtlasNode[] = []
    let node = nodes.get(id)
    while (node) {
      route.push(node)
      node = nodes.get(node.parent ?? '')
    }
    return route.reverse()
  }

  function breadcrumb(id: string) {
    return [topic, ...path(id).map((node) => node.title)].join(' › ')
  }

  function find(query: string) {
    const words = query.toLowerCase().trim().split(/\s+/)
    return [...nodes.values()]
      .filter((node) => {
        const text = [node.description, node.file, node.label, breadcrumb(node.id)].join(' ').toLowerCase()
        return words.every((word) => text.includes(word))
      })
      .sort((a, b) => Number(b.title.toLowerCase().includes(words[0])) - Number(a.title.toLowerCase().includes(words[0])))
  }

  function destination(id: string) {
    return targets.has(id) ? id : (nodes.get(id)?.parent ?? '')
  }

  return { topic, nodes, children, targets, path, breadcrumb, find, destination }
}

export type Tree = ReturnType<typeof atlasTree>

export function metricPoints(series: AtlasNode['metric']) {
  if (!series || series.length < 2) return
  const dates = series.map((point) => Date.parse(point.date))
  const values = series.map((point) => point.value)
  if (!values.every(Number.isFinite) || !dates.every((date, i) => Number.isFinite(date) && (!i || date > dates[i - 1]))) return
  const min = Math.min(...values)
  const range = Math.max(...values) - min
  const points = values.map((value, i) => {
    const x = 2 + (48 * (dates[i] - dates[0])) / (dates[dates.length - 1] - dates[0])
    const y = range ? 14 - (12 * (value - min)) / range : 8
    return { x, y }
  })
  return { line: points.map(({ x, y }) => `${x},${y}`).join(' '), end: points[points.length - 1] }
}

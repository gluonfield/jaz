import { memo, useMemo, useState } from 'react'
import type { Tree } from './tree'

function layout(tree: Tree) {
  const points = new Map([['', { x: 180, y: 126 }]])
  const weights = new Map<string, number>()
  let depth = 1
  function weight(id: string, level: number): number {
    depth = Math.max(depth, level)
    const value = tree.children.get(id)?.reduce((sum, child) => sum + weight(child.id, level + 1), 0) ?? 1
    weights.set(id, value)
    return value
  }
  weight('', 0)
  function place(parent: string, start: number, end: number, level: number) {
    let angle = start
    for (const child of tree.children.get(parent) ?? []) {
      const span = ((end - start) * weights.get(child.id)!) / weights.get(parent)!
      const mid = angle + span / 2
      const r = 50 + ((level - 1) * 116) / Math.max(1, depth - 1)
      points.set(child.id, { x: 180 + r * Math.cos(mid), y: 126 + 0.7 * r * Math.sin(mid) })
      place(child.id, angle, angle + span, level + 1)
      angle += span
    }
  }
  place('', -Math.PI / 2, Math.PI * 1.5, 1)
  return points
}

export const AtlasMap = memo(function AtlasMap({ tree, focus, home, jump }: { tree: Tree; focus: string; home: string; jump: (id: string) => void }) {
  const points = useMemo(() => layout(tree), [tree])
  const [hover, setHover] = useState<string>()
  const route = new Set(['', ...tree.path(hover ?? focus).map((n) => n.id)])
  return (
    <div className="atlas-map" onPointerLeave={() => setHover(undefined)}>
      {hover !== undefined && <span>{tree.nodes.get(hover)?.title ?? home}</span>}
      <svg viewBox="0 0 360 252" aria-label="Atlas map">
        {[...tree.nodes.values()].map((node) => {
          const a = points.get(node.parent ?? '')!
          const b = points.get(node.id)!
          return <line key={node.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={route.has(node.id) ? 'active' : ''} />
        })}
        {[...points].map(([id, { x, y }]) => (
          <g
            key={id}
            transform={`translate(${x} ${y})`}
            role="button"
            tabIndex={0}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                jump(id)
              }
            }}
            onFocus={() => setHover(id)}
            onBlur={() => setHover(undefined)}
            aria-label={tree.nodes.get(id)?.title ?? home}
            className={route.has(id) ? 'active' : ''}
            onPointerEnter={() => setHover(id)}
            onPointerLeave={() => setHover(undefined)}
            onClick={() => jump(id)}
          >
            <circle r="12" fill="transparent" stroke={id === focus || hover === id ? 'currentColor' : 'none'} strokeWidth="2" />
            <circle r={!id ? 7 : tree.children.has(id) ? 5.5 : 4.2} fill="currentColor" />
          </g>
        ))}
      </svg>
    </div>
  )
})

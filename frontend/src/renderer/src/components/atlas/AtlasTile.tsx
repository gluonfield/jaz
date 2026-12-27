import { Layers, MousePointer2 } from 'lucide-react'
import { memo, useState } from 'react'
import type { AtlasCursor, AtlasNode } from '@/lib/api/atlas'
import { useSessionFileRawUrl } from '@/lib/hooks/useSessionFileRawUrl'
import { illustration } from './illustrations'
import { metricPoints } from './tree'

function Sparkline({ metric }: Pick<AtlasNode, 'metric'>) {
  const points = metricPoints(metric)
  if (!points) return null
  return (
    <svg viewBox="0 0 53 17" fill="none" aria-hidden>
      <polyline points={points.line} stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
      <circle cx={points.end.x} cy={points.end.y} r="2.25" fill="var(--rust)" />
    </svg>
  )
}

export function Cursors({ cursors, id }: { cursors: AtlasCursor[]; id: string }) {
  return cursors
    .filter((c) => c.node === id)
    .map((cursor) => (
      <div key={cursor.id} className="atlas-cursor" data-kind={cursor.kind} style={{ left: `${cursor.x * 100}%`, top: `${cursor.y * 100}%` }}>
        <MousePointer2 size={23} fill="currentColor" stroke="white" />
        <span>{cursor.name}</span>
      </div>
    ))
}

function AtlasImage({ sessionId, path, fallback }: { sessionId: string; path: string; fallback: string }) {
  const { url, renewExpired } = useSessionFileRawUrl(sessionId, { path })
  const [failed, setFailed] = useState(false)
  function onError() {
    if (!renewExpired()) setFailed(true)
  }
  return <img draggable={false} src={failed || !url ? fallback : url} alt="" onError={onError} />
}

export const AtlasTile = memo(function AtlasTile({
  node,
  sessionId,
  root,
  branch,
  jump,
  cursors,
}: {
  node: AtlasNode
  sessionId: string
  root: string
  branch?: AtlasNode[]
  jump: (id: string) => void
  cursors: AtlasCursor[]
}) {
  const [peek, setPeek] = useState(false)
  const icon = illustration(node.icon ?? (node.file ? 'pages' : 'folder'))
  return (
    <div
      className="atlas-tile"
      data-atlas-node={node.id}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setPeek(false)
      }}
      onPointerLeave={() => setPeek(false)}
    >
      <button className="atlas-enter" onClick={() => jump(node.id)} aria-label={node.title}>
        {node.image ? (
          <AtlasImage key={node.image} sessionId={sessionId} path={`${root}/${node.image}`} fallback={icon} />
        ) : (
          <img draggable={false} src={icon} alt="" />
        )}
        <span className="atlas-title">{node.title}</span>
        {node.description && <span className="atlas-desc">{node.description}</span>}
        {(node.label || node.metric) && (
          <span className="atlas-label">
            <Sparkline metric={node.metric} />
            {node.label}
          </span>
        )}
      </button>
      {branch && (
        <div
          className="atlas-nest"
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse') setPeek(true)
          }}
        >
          <button aria-label={`Peek inside ${node.title}`} aria-expanded={peek} onClick={() => setPeek(true)}>
            <Layers size={15} />
          </button>
          {peek && (
            <div
              className="atlas-peek"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  setPeek(false)
                }
              }}
            >
              {branch.map((child) => (
                <button key={child.id} onClick={() => jump(child.id)}>
                  {child.title}
                  <small>{child.label}</small>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <Cursors cursors={cursors} id={node.id} />
    </div>
  )
})

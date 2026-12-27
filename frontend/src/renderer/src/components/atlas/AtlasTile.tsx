import { Layers, MousePointer2 } from 'lucide-react'
import { memo, useState } from 'react'
import type { AtlasCursor, AtlasNode } from '@/lib/api/atlas'
import type { FileReference } from '@shared/fileReader'
import { AtlasContent, AtlasImage, Trend } from './AtlasContent'
import { illustration } from './illustrations'
import { hasContent } from './tree'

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

export const AtlasTile = memo(function AtlasTile({
  node,
  sessionId,
  root,
  branch,
  onOpenFile,
  jump,
  cursors,
}: {
  node: AtlasNode
  sessionId: string
  root: string
  branch?: AtlasNode[]
  onOpenFile: (file: FileReference) => void
  jump: (id: string) => void
  cursors: AtlasCursor[]
}) {
  const [peek, setPeek] = useState(false)
  const folder = branch && branch.length > 0
  const content = !folder && hasContent(node)
  const icon = node.icon && node.icon !== 'folder' ? node.icon : folder ? 'folder' : 'pages'
  const showTrend = Boolean(node.metric?.length && (folder || node.image || node.file || node.html))
  return (
    <div
      className="atlas-tile"
      data-atlas-node={node.id}
      tabIndex={folder || content ? undefined : -1}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setPeek(false)
      }}
      onPointerLeave={() => setPeek(false)}
    >
      <div className="atlas-preview" inert aria-hidden>
        {content ? (
          <AtlasContent node={node} sessionId={sessionId} root={root} preview onOpenFile={onOpenFile} />
        ) : node.image ? (
          <AtlasImage key={node.image} sessionId={sessionId} path={`${root}/${node.image}`} title={node.title} />
        ) : (
          <img draggable={false} src={illustration(icon)} alt="" />
        )}
      </div>
      <span className="atlas-title">{node.title}</span>
      {node.description && <span className="atlas-desc">{node.description}</span>}
      {(node.label || showTrend) && (
        <span className="atlas-label">
          {showTrend && node.metric && <Trend series={node.metric} />}
          {node.label}
        </span>
      )}
      {(folder || content) && <button className="atlas-enter" onClick={() => jump(node.id)} aria-label={node.title} />}
      {folder && (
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

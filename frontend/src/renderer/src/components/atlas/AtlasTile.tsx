import { AnimatePresence, motion } from 'motion/react'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'
import { Layers, MousePointer2 } from 'lucide-react'
import { createContext, memo, useContext, useState } from 'react'
import type { AtlasCursor, AtlasNode } from '@/lib/api/atlas'
import { AtlasContent, AtlasImage, Trend, type Reader } from './AtlasContent'
import { illustration } from './illustrations'
import type { Target } from './tree'

export const AtlasCursors = createContext<AtlasCursor[]>([])

export function Cursors({ id }: { id: string }) {
  return useContext(AtlasCursors)
    .filter((c) => c.node === id)
    .map((cursor) => (
      <div
        key={cursor.id}
        className="atlas-cursor"
        data-kind={cursor.kind}
        data-left={cursor.x > 0.5 || undefined}
        style={{ left: `${cursor.x * 100}%`, top: `${cursor.y * 100}%` }}
      >
        <MousePointer2 size={23} fill="currentColor" stroke="white" />
        <span>{cursor.name}</span>
      </div>
    ))
}

export const AtlasTile = memo(function AtlasTile({
  node,
  reader,
  target,
  jump,
}: {
  node: AtlasNode
  reader: Reader
  target?: Target
  jump: (id: string) => void
}) {
  const reduce = useReducedEffectsMotion()
  const [peek, setPeek] = useState(false)
  const branch = target?.kind === 'branch' ? target.children : undefined
  const icon = node.icon && node.icon !== 'folder' ? node.icon : branch ? 'folder' : 'pages'
  const trend = target?.kind === 'metric' ? undefined : node.metric
  return (
    <AnimatePresence initial={false} mode="popLayout">
      <motion.div
        key={node.rev}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0, pointerEvents: 'none' }}
        transition={{ duration: reduce ? 0 : 0.18 }}
        className="atlas-tile"
        data-atlas-node={node.id}
        tabIndex={target ? undefined : -1}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setPeek(false)
        }}
        onPointerLeave={() => setPeek(false)}
      >
        <div className="atlas-preview" inert aria-hidden>
          {node.image ? (
            <AtlasImage key={node.image} sessionId={reader.sessionId} path={`${reader.root}/${node.image}`} title={node.title} />
          ) : target && target.kind !== 'branch' ? (
            <AtlasContent detail={target} reader={reader} preview />
          ) : (
            <img draggable={false} src={illustration(icon)} alt="" />
          )}
        </div>
        <span className="atlas-title">{node.title}</span>
        {node.description && <span className="atlas-desc">{node.description}</span>}
        {(node.label || trend) && (
          <span className="atlas-label">
            {trend && <Trend series={trend} />}
            {node.label || trend?.at(-1)?.value.toLocaleString()}
          </span>
        )}
        {target && <button className="atlas-enter" onClick={() => jump(node.id)} aria-label={node.title} />}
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
        <Cursors id={node.id} />
      </motion.div>
    </AnimatePresence>
  )
})

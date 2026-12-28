import { motion, type MotionStyle } from 'motion/react'
import { ArrowLeft, ChevronDown, Layers, ListChecks, Search, Users } from 'lucide-react'
import { useContext, useEffect, useMemo, useState } from 'react'
import type { FileReference } from '@shared/fileReader'
import { FrameBridge } from '@/components/artifacts/SandboxedFrame'
import { AtlasContent } from '@/components/atlas/AtlasContent'
import { SessionPlanPopover } from '@/components/session/SessionPlanPopover'
import { PaletteScope } from '@/components/search/useCommandPaletteItems'
import { MenuButton } from '@/components/ui/ActionMenu'
import { MenuRow } from '@/components/ui/Popover'
import { watchAtlas, type AtlasSnapshot } from '@/lib/api/atlas'
import { ArtifactThemeRoot } from '@/lib/hooks/useArtifactThemeCSS'
import { useWindowEvent } from '@/lib/hooks/useWindowEvent'
import { modalDialogOpen } from '@/lib/dom/modal'
import { AtlasCursors, AtlasTile, Cursors } from './AtlasTile'
import { AtlasMap } from './AtlasMap'
import { useAtlasCamera } from './useAtlasCamera'
import { useAtlasMenu, type Annotate } from './useAtlasMenu'
import { atlasTree } from './tree'
import { atlasCursors, type AtlasWork } from './work'
import './atlas.css'

interface Props {
  sessionId: string
  work: AtlasWork
  inset: number
  onOpenFile: (file: FileReference) => void
  onComment?: Annotate
  onReport: (id: string, tool: string, text: string) => void
}

export function ThreadAtlas(props: Props) {
  const [selected, select] = useState('')
  const [root, setRoot] = useState<HTMLElement | null>(null)
  return (
    <section ref={setRoot} className="atlas" style={{ paddingLeft: props.inset }} aria-label="Atlas">
      <div className="atlas-space">
        <ArtifactThemeRoot value={root}>
          <Board {...props} selected={selected} select={select} />
        </ArtifactThemeRoot>
      </div>
    </section>
  )
}

type SelectTopic = (topic: string) => void

function Board({ selected, select, sessionId, work, onComment, onOpenFile, onReport }: Props & { selected: string; select: SelectTopic }) {
  const [snapshot, receive] = useState<AtlasSnapshot>()
  const [connected, setConnected] = useState<boolean>()
  useEffect(() => watchAtlas(sessionId, selected, receive, setConnected), [sessionId, selected])
  const topic = snapshot?.topic ?? selected
  const root = snapshot?.root ?? ''
  const reader = useMemo(() => ({ sessionId, root, onOpenFile }), [sessionId, root, onOpenFile])
  const tree = useMemo(() => atlasTree(snapshot?.nodes ?? new Map(), topic), [snapshot?.nodes, topic])
  const { stage, view, jump, next, outgoing, incoming, bridge } = useAtlasCamera(tree)
  const { id } = view
  const { open, menu } = useAtlasMenu(tree, sessionId, topic, onComment)
  const [ink, setInk] = useState(100)
  const register = useContext(PaletteScope)?.register
  const back = view.tree.nodes.get(id)?.parent ?? ''
  useEffect(() => {
    register?.((query) =>
      tree
        .find(query)
        .slice(0, query ? 12 : 4)
        .map((node) => ({
          id: `atlas:${node.id}`,
          kind: 'command',
          icon: Layers,
          title: `${node.title} · ${tree.breadcrumb(node.parent ?? '')}`,
          run: () => jump(node.id),
        })),
    )
    return () => register?.(undefined)
  }, [tree, jump, register])
  const title = view.tree.nodes.get(id)?.title
  useEffect(() => {
    const state = id || selected ? JSON.stringify({ topic: view.tree.topic, node: id || undefined, title }) : ''
    onReport('atlas', 'Atlas', state)
    return () => onReport('atlas', 'Atlas', '')
  }, [id, title, view.tree.topic, selected, onReport])
  useWindowEvent(
    'keydown',
    (event) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !modalDialogOpen() &&
        !document.querySelector('[data-escape-surface]') &&
        !(event.target instanceof Element && event.target.closest('textarea,input,[contenteditable]'))
      )
        jump(back)
    },
    Boolean(id),
  )

  function path({ id, tree, key }: typeof view, style?: MotionStyle) {
    if (!id) return null
    return (
      <motion.nav key={key} className="atlas-path" inert={key !== view.key} style={{ opacity: style?.opacity }}>
        <button aria-label="Back one level" onClick={() => jump(back)}>
          <ArrowLeft size={19} />
        </button>
        {tree.path(id).map((node) => (
          <button key={node.id} onClick={() => jump(node.id)}>
            {node.title}
          </button>
        ))}
      </motion.nav>
    )
  }

  function scene({ id, key, tree }: typeof view, style?: MotionStyle) {
    if (!snapshot) return null
    const target = tree.targets.get(id)
    const tiles = tree.children.get(id) ?? []
    const columns = tiles.length === 4 ? 2 : Math.min(tiles.length, 4)
    const layout = { ...style, '--columns': columns, '--ink-level': ink / 100 }
    return (
      <motion.div key={key} className="atlas-scene" inert={key !== view.key} style={layout}>
        {target && target.kind !== 'branch' ? (
          <div className="atlas-reader" data-atlas-node={id}>
            <FrameBridge value={bridge}>
              <AtlasContent detail={target} reader={reader} working={Boolean(work)} />
            </FrameBridge>
            <Cursors id={id} />
          </div>
        ) : tiles.length ? (
          tiles.map((tile) => <AtlasTile key={tile.id} node={tile} reader={reader} target={tree.targets.get(tile.id)} jump={jump} />)
        ) : (
          <div className="atlas-empty">
            <h2>Keep what matters in view</h2>
            <p>Atlas saves the key decisions, insights, visuals and dated metrics from this thread.</p>
          </div>
        )}
      </motion.div>
    )
  }

  return (
    <>
      <AtlasHeader topic={topic} topics={snapshot?.topics ?? []} work={work} select={select} home={() => jump('')} />
      {path(view, next && outgoing)}
      {next && path(next, incoming)}
      <div ref={stage} className="atlas-stage" onContextMenu={open}>
        <AtlasCursors value={atlasCursors(snapshot?.cursors, work)}>
          {scene(view, next && outgoing)}
          {next && scene(next, incoming)}
        </AtlasCursors>
      </div>
      {menu}
      {connected === false && (
        <div className="atlas-status" role="status">
          Atlas disconnected
        </div>
      )}
      {tree.nodes.size > 0 && (
        <aside className="atlas-guide">
          <AtlasMap tree={tree} focus={id} home={topic} jump={jump} />
          <label>
            Evolution <span>{ink < 23 ? 'Sketch' : ink < 50 ? 'Ink' : ink < 84 ? 'Wash' : 'Print'}</span>
            <input type="range" aria-label="Evolution from sketch to print" value={ink} onChange={(e) => setInk(e.target.valueAsNumber)} />
          </label>
        </aside>
      )}
    </>
  )
}

function AtlasHeader({
  topic,
  topics,
  work,
  select,
  home,
}: {
  topic: string
  topics: string[]
  work: AtlasWork
  select: SelectTopic
  home: () => void
}) {
  const palette = useContext(PaletteScope)
  return (
    <header className="atlas-head">
      <button aria-label="Topic overview" onClick={home}>
        <svg width="25" height="26" viewBox="0 0 28 29" aria-hidden>
          <path d="M2 4Q2 2 5 2L23 1.5Q26 1.5 26 5L26.5 24Q26 27 23 27L4 27.5Q1 27 1.5 24Z" fill="var(--rust)" />
          <path d="M5 16H23M8 19H20M11 22H17M8 14a6 6 0 0 1 12 0" fill="none" stroke="#F5F0E6" strokeWidth="1.45" strokeLinecap="round" />
        </svg>
      </button>
      {topics.length > 1 && (
        <MenuButton
          label="Topics"
          face={
            <>
              Topics <ChevronDown size={14} />
            </>
          }
        >
          {(close) =>
            topics.map((entry) => (
              <MenuRow
                key={entry}
                role="menuitem"
                selected={entry === topic}
                onClick={() => {
                  if (entry !== topic) select(entry)
                  close()
                }}
              >
                {entry}
              </MenuRow>
            ))
          }
        </MenuButton>
      )}
      {topic && (
        <button className="atlas-topic" title={topic} onClick={home}>
          <span className="truncate">{topic}</span>
        </button>
      )}
      {work && (
        <div className="atlas-plan">
          {typeof work.step === 'object' ? (
            <SessionPlanPopover plan={work.step}>
              <ListChecks size={15} className="shrink-0" />
            </SessionPlanPopover>
          ) : work.step && (
            <span role="status" className="truncate">
              {work.agent} · {work.step}
            </span>
          )}
          {work.helpers.length > 0 && (
            <span className="atlas-helpers" role="status" title={work.helpers.join(' · ')}>
              <Users size={14} className="shrink-0" />
              <span className="truncate">{work.helpers[0]}</span>
              {work.helpers.length > 1 && <span>+{work.helpers.length - 1}</span>}
              {!work.agent && <span className="shrink-0">· Working</span>}
            </span>
          )}
        </div>
      )}
      <button className="atlas-search" aria-label="Search Atlas" onClick={() => palette?.show(true)}>
        <Search size={16} />⌘ K
      </button>
    </header>
  )
}

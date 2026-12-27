import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ChevronDown, Layers, Search } from 'lucide-react'
import { useContext, useEffect, useMemo, useState, type CSSProperties } from 'react'
import type { FileReference } from '@shared/fileReader'
import { FileReaderPanel } from '@/components/session/FileReaderPanel'
import { PaletteScope } from '@/components/search/useCommandPaletteItems'
import { MenuButton } from '@/components/ui/ActionMenu'
import { MenuRow } from '@/components/ui/Popover'
import { watchAtlas, type AtlasSnapshot } from '@/lib/api/atlas'
import { projectsQuery, type Project } from '@/lib/api/projects'
import type { Session } from '@/lib/api/types'
import type { BrowserAnnotation } from '@/lib/messageContext'
import { useWindowEvent } from '@/lib/hooks/useWindowEvent'
import { modalDialogOpen } from '@/lib/dom/modal'
import { AtlasTile, Cursors } from './AtlasTile'
import { AtlasMap } from './AtlasMap'
import { useAtlasCamera } from './useAtlasCamera'
import { useAtlasMenu } from './useAtlasMenu'
import { atlasTree } from './tree'
import './atlas.css'

interface Props {
  session: Session
  inset: number
  dock: number
  working: boolean
  draftKey: string
  onOpenFile: (file: FileReference) => void
  onComment?: (annotation: BrowserAnnotation) => void
  onReport: (id: string, tool: string, text: string) => void
}

export function ThreadAtlas(props: Props) {
  const projects = useQuery(projectsQuery)
  const [selected, select] = useState(props.session.space_id)
  const all = projects.data ?? []
  const project = all.find((item) => item.id === selected) ?? all[0]
  return (
    <section className="atlas" style={{ paddingLeft: props.inset, '--dock': `${props.dock}px` } as CSSProperties} aria-label="Atlas">
      {project ? (
        <ProjectAtlas key={project.id} {...props} project={project} all={all} select={select} />
      ) : (
        <div className="atlas-empty">
          {projects.isPending ? 'Opening Atlas…' : projects.isError ? 'Could not load projects.' : 'Create a project to start an Atlas.'}
        </div>
      )}
    </section>
  )
}

type ProjectProps = Props & { project: Project; all: Project[]; select: (id: string) => void }

function ProjectAtlas(props: ProjectProps) {
  const [snapshot, receive] = useState<AtlasSnapshot>()
  const [connected, setConnected] = useState<boolean>()
  const id = props.project.id
  useEffect(() => watchAtlas(id, receive, setConnected), [id])
  return (
    <div className="atlas-space">
      {snapshot && <Board {...props} snapshot={snapshot} />}
      {connected === false && (
        <div className="atlas-status" role="status">
          Atlas disconnected
        </div>
      )}
    </div>
  )
}

function Board({
  snapshot,
  project,
  all,
  select,
  session,
  working,
  draftKey,
  onComment,
  onOpenFile,
  onReport,
}: ProjectProps & { snapshot: AtlasSnapshot }) {
  const tree = useMemo(() => atlasTree(snapshot.nodes), [snapshot.nodes])
  const { stage, id, jump, next, outgoing, incoming } = useAtlasCamera(tree)
  const { open, menu } = useAtlasMenu(tree, project, draftKey, onComment)
  const [ink, setInk] = useState(100)
  const palette = useContext(PaletteScope)
  const register = palette?.register
  const path = tree.path(id)
  const back = path.at(-1)?.parent ?? ''
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(stage.current!)
    return () => observer.disconnect()
  }, [stage])
  useEffect(() => {
    register?.((query) =>
      tree
        .find(query)
        .slice(0, query ? 12 : 4)
        .map((node) => ({
          id: `atlas:${node.id}`,
          kind: 'command',
          icon: Layers,
          title: `${node.title} · ${[
            project.name,
            ...tree
              .path(node.id)
              .slice(0, -1)
              .map((n) => n.title),
          ].join(' › ')}`,
          run: () => jump(node.id),
        })),
    )
    return () => register?.(undefined)
  }, [tree, jump, register, project.name])
  const title = tree.nodes.get(id)?.title
  useEffect(() => {
    const state = id || session.space_id !== project.id ? JSON.stringify({ project: project.id, node: id || undefined, title }) : ''
    onReport('atlas', 'Atlas', state)
    return () => onReport('atlas', 'Atlas', '')
  }, [id, title, project.id, session.space_id, onReport])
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

  function scene(focus: string, style?: CSSProperties, preview = false) {
    const node = tree.nodes.get(focus)
    const tiles = tree.children.get(focus) ?? []
    const columns = Math.min(tiles.length, width < 470 || tiles.length === 4 ? 2 : width < 920 ? 3 : 4)
    const rows = Math.ceil(tiles.length / (columns || 1))
    return (
      <div
        key={focus}
        className="atlas-scene"
        inert={preview}
        style={{ ...style, '--columns': columns, '--rows': rows, '--ink-level': ink / 100 } as CSSProperties}
      >
        {node?.file ? (
          <div className="atlas-reader" data-atlas-node={focus}>
            <FileReaderPanel
              sessionId={session.id}
              fileRef={{ path: `${snapshot.root}/${node.file}` }}
              visible={!preview}
              working={working}
              onOpenFile={onOpenFile}
            />
            <Cursors id={focus} cursors={snapshot.cursors} />
          </div>
        ) : tiles.length ? (
          tiles.map((tile) => (
            <AtlasTile key={tile.id} node={tile} project={project.id} branch={tree.children.get(tile.id)} jump={jump} cursors={snapshot.cursors} />
          ))
        ) : (
          <div className="atlas-empty" data-atlas-node={focus}>
            <h2>{node?.title ?? project.name}</h2>
            <p>{node?.description ?? 'Ask Jaz to organise the project files into Atlas.'}</p>
            {node?.label && <small>{node.label}</small>}
            <Cursors id={focus} cursors={snapshot.cursors} />
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      <header className="atlas-head">
        <button aria-label="Project overview" onClick={() => jump('')}>
          <svg width="25" height="26" viewBox="0 0 28 29" aria-hidden>
            <path d="M2 4Q2 2 5 2L23 1.5Q26 1.5 26 5L26.5 24Q26 27 23 27L4 27.5Q1 27 1.5 24Z" fill="var(--rust)" />
            <path d="M5 16H23M8 19H20M11 22H17M8 14a6 6 0 0 1 12 0" fill="none" stroke="#F5F0E6" strokeWidth="1.45" strokeLinecap="round" />
          </svg>
        </button>
        {all.length > 1 && (
          <MenuButton
            label="Projects"
            face={
              <>
                Projects <ChevronDown size={14} />
              </>
            }
          >
            {(close) =>
              all.map((entry) => (
                <MenuRow
                  key={entry.id}
                  role="menuitem"
                  selected={entry.id === project.id}
                  onClick={() => {
                    select(entry.id)
                    close()
                  }}
                >
                  {entry.name}
                </MenuRow>
              ))
            }
          </MenuButton>
        )}
        <button className="atlas-project" onClick={() => jump('')}>
          {project.name}
        </button>
        <button className="atlas-search" aria-label="Search Atlas" onClick={() => palette?.show(true)}>
          <Search size={16} />⌘ K
        </button>
      </header>
      {id && (
        <nav className="atlas-path">
          <button aria-label="Back one level" onClick={() => jump(back)}>
            <ArrowLeft size={19} />
          </button>
          {path.map((node) => (
            <button key={node.id} onClick={() => jump(node.id)}>
              {node.title}
            </button>
          ))}
        </nav>
      )}
      <div ref={stage} className="atlas-stage" onContextMenu={open}>
        {scene(id, outgoing)}
        {next !== undefined && next !== id && scene(next, incoming, true)}
      </div>
      {menu}
      {tree.nodes.size > 0 && (
        <aside className="atlas-guide">
          <AtlasMap tree={tree} focus={id} home={project.name} jump={jump} />
          <label>
            Evolution <span>{ink < 23 ? 'Sketch' : ink < 50 ? 'Ink' : ink < 84 ? 'Wash' : 'Print'}</span>
            <input type="range" aria-label="Evolution from sketch to print" value={ink} onChange={(e) => setInk(e.target.valueAsNumber)} />
          </label>
        </aside>
      )}
    </>
  )
}

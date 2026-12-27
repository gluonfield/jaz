import { motion, type MotionStyle } from 'motion/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ChevronDown, Layers, Search } from 'lucide-react'
import { useContext, useEffect, useMemo, useState } from 'react'
import type { FileReference } from '@shared/fileReader'
import { FileReaderPanel } from '@/components/session/FileReaderPanel'
import { PaletteScope } from '@/components/search/useCommandPaletteItems'
import { MenuButton } from '@/components/ui/ActionMenu'
import { MenuRow } from '@/components/ui/Popover'
import { watchAtlas, type AtlasSnapshot } from '@/lib/api/atlas'
import { projectsQuery, type Project } from '@/lib/api/projects'
import type { Session } from '@/lib/api/types'
import { useWindowEvent } from '@/lib/hooks/useWindowEvent'
import { modalDialogOpen } from '@/lib/dom/modal'
import { AtlasTile, Cursors } from './AtlasTile'
import { AtlasMap } from './AtlasMap'
import { useAtlasCamera } from './useAtlasCamera'
import { useAtlasMenu, type Annotate } from './useAtlasMenu'
import { atlasTree } from './tree'
import './atlas.css'

interface Props {
  session: Session
  inset: number
  working: boolean
  onOpenFile: (file: FileReference) => void
  onComment?: Annotate
  onReport: (id: string, tool: string, text: string) => void
}

export function ThreadAtlas(props: Props) {
  const projects = useQuery(projectsQuery)
  const [selected, select] = useState<string>()
  const home = props.session.space_id ?? ''
  const list = projects.data ?? []
  const all = home ? list : [{ id: '', name: 'No project' }, ...list]
  const project = all.find((item) => item.id === selected) ?? all.find((item) => item.id === home)
  return (
    <section className="atlas" style={{ paddingLeft: props.inset }} aria-label="Atlas">
      <div className="atlas-space">
        {project ? (
          <Board key={project.id} {...props} project={project} all={all} select={select} />
        ) : all.length ? (
          <AtlasHeader all={all} select={select} />
        ) : (
          <div className="atlas-empty">
            {projects.isPending ? 'Opening Atlas…' : projects.isError ? 'Could not load projects.' : 'Project unavailable.'}
          </div>
        )}
      </div>
    </section>
  )
}

type AtlasChoice = Pick<Project, 'id' | 'name'>

interface ProjectChoice {
  all: AtlasChoice[]
  select: (id: string) => void
}

type ProjectProps = Props & ProjectChoice & { project: AtlasChoice }

function Board({ project, all, select, session, working, onComment, onOpenFile, onReport }: ProjectProps) {
  const client = useQueryClient()
  const [snapshot, receive] = useState<AtlasSnapshot>()
  const [connected, setConnected] = useState<boolean>()
  useEffect(
    () =>
      watchAtlas(
        session.id,
        project.id,
        (next) => {
          receive(next)
          if (!next) void client.invalidateQueries({ queryKey: projectsQuery.queryKey })
        },
        setConnected,
      ),
    [client, session.id, project.id],
  )
  const tree = useMemo(() => atlasTree(snapshot?.nodes ?? new Map(), project.name), [snapshot?.nodes, project.name])
  const { stage, id, jump, next, outgoing, incoming } = useAtlasCamera(tree)
  const { open, menu } = useAtlasMenu(tree, project.id || `thread/${session.id}`, onComment)
  const [ink, setInk] = useState(100)
  const register = useContext(PaletteScope)?.register
  const path = tree.path(id)
  const back = path.at(-1)?.parent ?? ''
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
  const title = tree.nodes.get(id)?.title
  useEffect(() => {
    const switched = project.id !== (session.space_id ?? '')
    const state = id || switched ? JSON.stringify({ project: project.id || undefined, node: id || undefined, title }) : ''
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

  function scene(focus: string, style?: MotionStyle, preview = false) {
    if (!snapshot) return null
    const node = tree.nodes.get(focus)
    const tiles = tree.children.get(focus) ?? []
    const columns = tiles.length === 4 ? 2 : Math.min(tiles.length, 4)
    const layout = { ...style, '--columns': columns, '--ink-level': ink / 100 }
    return (
      <motion.div key={focus} className="atlas-scene" inert={preview} style={layout}>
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
            <AtlasTile key={tile.id} node={tile} sessionId={session.id} root={snapshot.root} branch={tree.children.get(tile.id)} jump={jump} cursors={snapshot.cursors} />
          ))
        ) : (
          <div className="atlas-empty" data-atlas-node={focus}>
            <h2>{node?.title ?? project.name}</h2>
            <p>{node?.description ?? 'Ask Jaz to organise files into Atlas.'}</p>
            {node?.label && <small>{node.label}</small>}
            <Cursors id={focus} cursors={snapshot.cursors} />
          </div>
        )}
      </motion.div>
    )
  }

  return (
    <>
      <AtlasHeader project={project} all={all} select={select} home={() => jump('')} />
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
      {connected === false && (
        <div className="atlas-status" role="status">
          Atlas disconnected
        </div>
      )}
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

function AtlasHeader({ project, all, select, home }: ProjectChoice & { project?: AtlasChoice; home?: () => void }) {
  const palette = useContext(PaletteScope)
  return (
    <header className="atlas-head">
      <button aria-label="Project overview" disabled={!home} onClick={home}>
        <svg width="25" height="26" viewBox="0 0 28 29" aria-hidden>
          <path d="M2 4Q2 2 5 2L23 1.5Q26 1.5 26 5L26.5 24Q26 27 23 27L4 27.5Q1 27 1.5 24Z" fill="var(--rust)" />
          <path d="M5 16H23M8 19H20M11 22H17M8 14a6 6 0 0 1 12 0" fill="none" stroke="#F5F0E6" strokeWidth="1.45" strokeLinecap="round" />
        </svg>
      </button>
      {(all.length > 1 || !project) && (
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
                selected={entry.id === project?.id}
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
      {project && (
        <button className="atlas-project" onClick={home}>
          {project.name}
        </button>
      )}
      <button className="atlas-search" aria-label="Search Atlas" onClick={() => palette?.show(true)}>
        <Search size={16} />⌘ K
      </button>
    </header>
  )
}

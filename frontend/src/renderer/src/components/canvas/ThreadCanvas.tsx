import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useStore,
  type Connection,
  type OnSelectionChangeParams,
  type Viewport,
} from '@xyflow/react'
import '@xyflow/react/dist/base.css'
import './canvas.css'
import './canvas-format.css'
import { Minus, Plus } from 'lucide-react'
import { motion } from 'motion/react'
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import type { CanvasItem, CanvasPage, CanvasPatch } from '@/lib/api/canvas'
import { dataTransferHasFiles } from '@/components/ui/fileTransfer'
import { MarkdownArtifactContext } from '@/components/session/MarkdownArtifact'
import { useToast } from '@/components/ui/toast'
import { apiBaseUrl } from '@/lib/api/client'
import { useArtifactThemeCSS } from '@/lib/hooks/useArtifactThemeCSS'
import { SidebarLayout } from '@/components/sidebar/SidebarLayout'
import { layerItems } from './arrange'
import {
  bounds,
  centre,
  fileName,
  flows,
  itemLabel,
  mergeEdges,
  mergeNodes,
  newId,
  rectOfNode,
  padded,
  rounded,
  sectionAround,
  sectionContents,
  sectionGrowth,
  sidesBetween,
  toFlowEdges,
  toFlowNodes,
  viewRect,
  withContents,
  type BoardEdge,
  type BoardNode,
  type Rect,
} from './board'
import { CanvasContext, CanvasUIContext, CanvasUIStore, SingleSelection, type CanvasBoard } from './canvasContext'
import { CanvasDock, type Tool } from './CanvasDock'
import { ConnectorEdge } from './CanvasEdges'
import { FileNode, GroupNode, LinkNode, TextNode } from './CanvasNodes'
import { useViewerFor } from './CanvasViewers'
import { StrokeNode } from './CanvasStroke'
import { TableNode } from './CanvasTable'
import { TimerNode } from './CanvasTimer'
import { CommentBadges } from './CanvasComments'
import { SelectionToolbar } from './CanvasToolbar'
import { ToolLayer } from './CanvasTools'
import type { Shape } from './format'
import { useAgentFollow } from './useAgentFollow'
import { CanvasPages } from '@/components/canvas/CanvasPages'
import type { CanvasPick } from './useCanvasContexts'
import { uploadedItems } from './upload'
import { useCanvasLayout } from './useCanvasLayout'
import { useCanvasInput, type Bindings } from './useCanvasInput'
import { useCanvasSync } from './useCanvasSync'
import { useSectionDrag } from './useSectionDrag'
import { readCanvasLocation, saveCanvasLocation } from '@/components/canvas/canvasLocation'

interface Props {
  sessionId: string
  cloudRunId?: string
  // Width of the board's left edge that the chat covers.
  inset: number
  working: boolean
  bindSelection: (select: (picks: CanvasPick[]) => void) => () => void
  page?: string
  item?: string
  navigationKey?: string
  onPage: (page: { id: string; name: string }) => void
  onSelect: (picks: CanvasPick[]) => void
  onPrompt: (text: string) => void
}

const nodeTypes = { text: TextNode, file: FileNode, link: LinkNode, group: GroupNode, table: TableNode, stroke: StrokeNode, timer: TimerNode }
const edgeTypes = { connector: ConnectorEdge }
const TOOL_KEYS: Record<string, Tool> = { V: 'select', H: 'hand', S: 'sticky', T: 'text', R: 'shape', B: 'table', X: 'connector', P: 'pen', K: 'sticker' }
// Viewers that take the pointer for their own gestures, and how to use each. The
// user focuses them first so dragging still moves the item.
const HINTS: Record<string, string> = { link: 'Use the page', cad: 'Drag to rotate, scroll to zoom', dxf: 'Drag to pan, scroll to zoom', pdf: 'Scroll and use the page controls' }

export function ThreadCanvas(props: Props) {
  const storageKey = `jaz.canvasPage.${apiBaseUrl()}/${props.sessionId}`
  return <SessionCanvas key={storageKey} {...props} storageKey={storageKey} />
}

function SessionCanvas({ storageKey, ...props }: Props & { storageKey: string }) {
  const sync = useCanvasSync(props.sessionId, props.working)
  const [location, setLocation] = useState(() => readCanvasLocation(storageKey))
  const [jump, setJump] = useState<{ page: string; item: string } | null>(null)
  const [navigationError, setNavigationError] = useState('')
  const visited = useRef(location.navigation)
  const viewports = useRef(new Map<string, Viewport>())
  const selectedPage = sync.local?.pages.find((page) => page.id === location.page)
  const page = selectedPage ?? sync.local?.pages[0]
  useEffect(() => {
    if (page && !selectedPage && sync.refreshed) {
      setLocation((current) => current.page === location.page ? { ...current, page: page.id } : current)
    }
  }, [page, selectedPage, sync.refreshed, location.page])
  useEffect(() => {
    if (location.page) saveCanvasLocation(storageKey, location)
  }, [storageKey, location])
  const choosePage = (id: string) => {
    setLocation((current) => ({ ...current, page: id }))
    setJump(null)
    setNavigationError('')
  }
  useEffect(() => {
    if (!sync.local || (!props.page && !props.item)) return
    const key = JSON.stringify([props.navigationKey, props.page, props.item])
    if (visited.current === key) return
    const target = sync.local.pages.find((page) => page.id === props.page)
    const missingItem = Boolean(target && props.item && !target.nodes.some((item) => item.id === props.item))
    if ((!target || missingItem) && !sync.refreshed) return
    visited.current = key
    setJump(null)
    if (!target) {
      setNavigationError(props.page ? `Page “${props.page}” was not found.` : 'An item link must specify its page.')
      return
    }
    if (missingItem) {
      setNavigationError(`Item “${props.item}” was not found on ${target.name}.`)
      return
    }
    setLocation({ page: target.id, navigation: key })
    setJump(props.item ? { page: target.id, item: props.item } : null)
    setNavigationError('')
  }, [props.navigationKey, props.page, props.item, sync.local, sync.refreshed])
  const clearJump = useCallback((pageId: string, itemId: string) => {
    setJump((current) => current?.page === pageId && current.item === itemId ? null : current)
  }, [])
  if (!sync.view || !sync.local || !page) {
    return <div className="canvas">{sync.error ? <div className="canvas-overlay canvas-banner danger">{sync.error.message}</div> : null}</div>
  }
  const viewPage = sync.view.pages.find((entry) => entry.id === page.id) ?? page
  return (
    <div className="canvas" style={{ '--canvas-inset': `${props.inset}px` } as CSSProperties}>
      <ReactFlowProvider key={page.id}>
        <Board
          {...props}
          pageData={page}
          viewPage={viewPage}
          localVersion={sync.local.version}
          viewVersion={sync.view.version}
          dir={sync.local.dir}
          commitPage={sync.commit}
          applyPage={sync.apply}
          replayPage={sync.replay}
          error={sync.error}
          viewports={viewports.current}
          targetItem={jump?.page === page.id ? jump.item : undefined}
          clearJump={clearJump}
        />
      </ReactFlowProvider>
      <CanvasPages pages={sync.local.pages} page={page} onPage={choosePage} onCreate={async () => {
        const id = newId('page')
        await sync.createPage(id)
        choosePage(id)
      }} onRename={sync.renamePage} onDelete={sync.deletePage} />
      {navigationError ? <div className="canvas-overlay canvas-banner danger" role="alert">{navigationError}</div> : null}
    </div>
  )
}

interface BoardProps extends Props {
  pageData: CanvasPage
  viewPage: CanvasPage
  localVersion: string
  viewVersion: string
  dir: string
  viewports: Map<string, Viewport>
  targetItem?: string
  clearJump: (page: string, item: string) => void
  commitPage: (page: string, change: CanvasPatch) => void
  applyPage: (page: string, change: CanvasPatch) => void
  replayPage: (page: string, from: 'undo' | 'redo') => void
  error: Error | null
}

function Board({ sessionId, cloudRunId, pageData, viewPage, localVersion, viewVersion, dir, inset, bindSelection, onPage, onSelect, onPrompt, commitPage, applyPage, replayPage, error, viewports, targetItem, clearJump }: BoardProps) {
  const pageId = pageData.id
  const pageName = pageData.name
  const local = useMemo(() => ({ ...pageData, version: localVersion, dir }), [pageData, localVersion, dir])
  const view = useMemo(() => ({ ...viewPage, version: viewVersion, dir }), [viewPage, viewVersion, dir])
  const commit = useCallback((change: CanvasPatch) => commitPage(pageId, change), [commitPage, pageId])
  const apply = useCallback((change: CanvasPatch) => applyPage(pageId, change), [applyPage, pageId])
  const replay = useCallback((from: 'undo' | 'redo') => replayPage(pageId, from), [replayPage, pageId])
  const [initialViewport] = useState(() => viewports.get(pageId))
  const flow = useReactFlow<BoardNode, BoardEdge>()
  const theme = useArtifactThemeCSS()
  const container = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const toast = useToast()
  const uiStore = useMemo(() => new CanvasUIStore(), [])
  const setFocused = useCallback((focused: string | null) => uiStore.patch({ focused }), [uiStore])
  const setEditing = useCallback((editing: string | null) => uiStore.patch({ editing }), [uiStore])
  const setDropTarget = useCallback((dropTarget: string | null) => uiStore.patch({ dropTarget }), [uiStore])
  const onFlash = useCallback((ids: string[], at: number) => {
    uiStore.patch({ flash: { ...uiStore.get().flash, ...Object.fromEntries(ids.map((id) => [id, at])) } })
  }, [uiStore])
  const focused = useSyncExternalStore(uiStore.subscribe, () => uiStore.get().focused, () => uiStore.get().focused)
  const isEditing = useSyncExternalStore(uiStore.subscribe, () => uiStore.get().editing !== null, () => uiStore.get().editing !== null)
  const { news, camera, touch, settle, opening } = useAgentFollow(local, inset, !initialViewport && !targetItem, onFlash)
  const [nodes, setNodes, onNodesChange] = useNodesState<BoardNode>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<BoardEdge>([])
  const { dragging, ...drag } = useSectionDrag(setNodes, commit, setDropTarget)
  // Nothing from the server lands mid-drag; the drag's own result merges after.
  // Items the user just made arrive selected, so their controls are at hand.
  const made = useRef<string[]>([])
  useEffect(() => {
    if (!dragging) {
      const present = new Set(local.nodes.map((item) => item.id))
      const fresh = made.current.filter((id) => present.has(id))
      if (fresh.length) {
        made.current = made.current.filter((id) => !present.has(id))
      }
      setNodes((current) => {
        const arriving = fresh.filter((id) => !current.some((node) => node.id === id))
        return mergeNodes(current, toFlowNodes(local), new Set(arriving.length ? arriving : current.filter((node) => node.selected).map((node) => node.id)))
      })
    }
  }, [local, dragging, setNodes])
  useEffect(() => {
    if (!dragging) {
      setEdges((current) => mergeEdges(current, toFlowEdges(local)))
    }
  }, [local, dragging, setEdges])

  const select = useCallback((picks: CanvasPick[]) => {
    made.current = picks.map((pick) => pick.node)
    setNodes((current) => current.map((node) => ({ ...node, selected: picks.some((pick) => pick.page === pageId && pick.node === node.id) })))
  }, [pageId, setNodes])
  useEffect(() => bindSelection(select), [bindSelection, select])
  useEffect(() => onPage({ id: pageId, name: pageName }), [onPage, pageId, pageName])

  const [tool, setTool] = useState<Tool>('select')
  const [shape, setShape] = useState<Shape>('rounded')
  const [moving, setMoving] = useState(false)
  const selecting = useStore((state) => state.userSelectionActive)
  useCanvasLayout({ sessionId, page: pageId, local, nodes, hold: dragging || isEditing, apply, container })

  const onSelectionChange = useCallback(({ nodes: picked }: OnSelectionChangeParams<BoardNode, BoardEdge>) => {
    onSelect(picked.map((node) => ({ page: pageId, node: node.id, label: itemLabel(node.data.item) })))
  }, [onSelect, pageId])

  const onConnect = (connection: Connection) => {
    commit({ edges: [{ id: newId('edge'), fromNode: connection.source, toNode: connection.target, fromSide: connection.sourceHandle, toSide: connection.targetHandle }] })
  }

  const onReconnect = (old: BoardEdge, connection: Connection) => {
    commit({ edges: [{ id: old.id, fromNode: connection.source, toNode: connection.target, fromSide: connection.sourceHandle, toSide: connection.targetHandle }] })
  }

  const onNodeClick = (_event: unknown, node: BoardNode) => {
    if (tool !== 'connector') return
    const connectSource = uiStore.get().connectSource
    if (!connectSource) {
      uiStore.patch({ connectSource: node.id })
      return
    }
    if (node.id === connectSource) return
    const [fromSide, toSide] = sidesBetween(rectOfNode(flow.getNode(connectSource)!), rectOfNode(node))
    commit({ edges: [{ id: newId('edge'), fromNode: connectSource, toNode: node.id, fromSide, toSide }] })
    uiStore.patch({ connectSource: null })
    setTool('select')
  }

  // Pictures and files go into the canvas folder and onto the board, at the
  // point given or the middle of the view.
  const addFiles = async (files: File[], at?: { x: number; y: number }) => {
    const middle = at ? flow.screenToFlowPosition(at) : centre(viewRect(flow, container.current!))
    try {
      const items = await uploadedItems(sessionId, files, middle)
      made.current = items.map((item) => item.id!)
      commit({ nodes: items })
    } catch (error) {
      toast(`Couldn't add the file: ${(error as Error).message}`, 'danger')
    }
  }

  const chooseTool = (next: Tool) => {
    setTool(next)
    uiStore.patch({ connectSource: null })
  }

  // A new item arrives selected, grows the section it lands in, and opens for
  // typing when it is text still to be written.
  const add = useCallback((item: CanvasItem & Rect, edges: Partial<CanvasItem>[] = []) => {
    made.current = [item.id]
    commit({ nodes: [{ ...item, ...(flows(item) ? { height: null } : {}) }, ...sectionGrowth(flow.getNodes(), item)], edges })
    if (item.type === 'text' && !item.text) setEditing(item.id)
  }, [commit, flow, setEditing])

  const restack = (to: 'front' | 'back') => () => {
    const ids = new Set(flow.getNodes().filter((node) => node.selected).map((node) => node.id))
    const change = layerItems(local.nodes, ids, to)
    if (!change.length) return false
    commit({ nodes: change })
  }

  const keys: Bindings = {
    ...Object.fromEntries(Object.entries(TOOL_KEYS).map(([key, next]) => [key, () => chooseTool(next)])),
    I: () => picker.current?.click(),
    'Mod+]': restack('front'),
    'Mod+[': restack('back'),
    Escape: () => {
      setFocused(null)
      chooseTool('select')
    },
    // Shift+S wraps the selection in a section, or draws one.
    'Shift+S': () => {
      const picked = flow.getNodes().filter((node) => node.selected && node.type !== 'group')
      if (!picked.length) {
        chooseTool('section')
        return
      }
      commit({ nodes: [sectionAround(picked)] })
      setTool('select')
    },
  }
  const duplicate = useCanvasInput({ page: pageId, local, commit, replay, onSelect: select, onFiles: (files) => void addFiles(files), container, keys })

  useEffect(() => {
    if (!targetItem || !nodes.some((node) => node.id === targetItem)) return
    setNodes((current) => current.map((node) => ({ ...node, selected: node.id === targetItem })))
    camera.jump(targetItem)
    clearJump(pageId, targetItem)
  }, [targetItem, nodes, setNodes, camera, clearJump, pageId])

  const promptRef = useRef(onPrompt)
  useLayoutEffect(() => {
    promptRef.current = onPrompt
  }, [onPrompt])
  const prompt = useCallback((text: string) => promptRef.current(text), [])

  const board = useMemo<CanvasBoard>(() => ({
    sessionId,
    cloudRunId,
    view,
    theme,
    setFocused,
    setEditing,
    commit,
    add,
    duplicate,
    prompt,
  }), [sessionId, cloudRunId, view, theme, setFocused, setEditing, commit, add, duplicate, prompt])

  const artifactScope = useMemo(() => ({
    mode: 'source' as const,
    onSendPrompt: prompt,
    forwardWheel: true,
  }), [prompt])

  // React Flow selects connecting edges along with the enclosed nodes.
  // Only show connector controls when the selection contains no nodes.
  const picked = selecting ? [] : nodes.filter((node) => node.selected)
  const selection = selecting || picked.length ? picked : edges.filter((edge) => edge.selected)
  const focusedItem = nodes.find((node) => node.id === focused)?.data.item
  const viewerFor = useViewerFor()
  const kindOf = (item?: CanvasItem) => item?.type === 'link' ? 'link' : viewerFor(String(item?.file ?? ''))
  const focusedKind = kindOf(focusedItem)

  return (
    <div
      ref={container}
      className={`canvas-board tool-${tool}${moving || selecting || dragging ? ' canvas-busy' : ''}${tool === 'connector' ? ' canvas-connecting' : ''}${opening ? ' canvas-opening' : ''}`}
      data-moving={moving || undefined}
      onPointerDownCapture={touch}
      onWheelCapture={touch}
      onKeyDownCapture={touch}
      onDragOver={(event) => {
        if (!dataTransferHasFiles(event.dataTransfer)) return
        // The app's drop guard refuses file drops by default; the board takes them itself.
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={(event) => {
        const files = [...event.dataTransfer.files]
        if (!files.length) return
        event.preventDefault()
        void addFiles(files, { x: event.clientX, y: event.clientY })
      }}
    >
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        aria-label="Add pictures or files"
        onChange={(event) => {
          void addFiles([...(event.target.files ?? [])])
          event.target.value = ''
        }}
      />
      <MarkdownArtifactContext value={artifactScope}>
        <CanvasContext value={board}>
        <CanvasUIContext value={uiStore}>
        <SingleSelection value={selection.length === 1 ? selection[0].id : null}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={(changes) => {
            onNodesChange(changes)
            if (changes.some((change) => change.type === 'dimensions')) settle()
          }}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onReconnect={onReconnect}
          onDelete={({ nodes: gone, edges: cut }) => {
            commit({ remove: [...new Set([...withContents(gone, flow.getNodes()), ...cut].map((item) => item.id))] })
          }}
          {...drag}
          onNodeClick={onNodeClick}
          onNodeDoubleClick={(event, node) => {
            if (node.type !== 'group') {
              if (HINTS[kindOf(node.data.item)]) setFocused(node.id)
              return
            }
            // Double-clicking a section's edge fits it to what it holds.
            const inside = sectionContents(node, flow.getNodes())
            if (inside.length && (event.target as HTMLElement).closest('.react-flow__resize-control')) {
              commit({ nodes: [{ id: node.id, ...rounded(padded(bounds(inside.map(rectOfNode)))) }] })
            }
          }}
          onEdgeDoubleClick={(_event, edge) => setEditing(edge.id)}
          onPaneClick={() => setFocused(null)}
          onSelectionChange={onSelectionChange}
          onMoveStart={(event) => event && setMoving(true)}
          onMoveEnd={(_event, viewport) => {
            setMoving(false)
            viewports.set(pageId, viewport)
          }}
          connectionMode={ConnectionMode.Loose}
          connectionLineStyle={{ stroke: 'var(--canvas-accent)', strokeWidth: 1.5 }}
          reconnectRadius={8}
          panOnScroll
          selectionOnDrag={tool !== 'hand'}
          panOnDrag={tool === 'hand' ? true : [1, 2]}
          nodesDraggable={tool !== 'hand'}
          elementsSelectable={tool !== 'hand'}
          zoomOnDoubleClick={false}
          elevateNodesOnSelect={false}
          nodeDragThreshold={3}
          deleteKeyCode={null}
          multiSelectionKeyCode={['Meta', 'Shift']}
          defaultViewport={initialViewport}
          minZoom={0.1}
          maxZoom={4}
          proOptions={{ hideAttribution: true }}
        >
          {picked.length > 1 ? <SelectionToolbar nodes={picked} /> : null}
          <CommentBadges nodes={nodes} />
          <Background variant={BackgroundVariant.Dots} gap={22} size={1.6} color="var(--canvas-dot)" bgColor="var(--color-bg)" />
          <CanvasMap camera={camera} />
        </ReactFlow>
        <ToolLayer tool={tool} shape={shape} onDone={() => setTool('select')} />
        </SingleSelection>
        </CanvasUIContext>
        </CanvasContext>
      </MarkdownArtifactContext>

      <CanvasDock tool={tool} shape={shape} onTool={chooseTool} onShape={setShape} onUpload={() => picker.current?.click()} />

      {focusedItem ? (
        <div className="canvas-overlay canvas-banner">
          <span className="canvas-banner-dot" />
          <span>
            Focused on <strong>{focusedItem.type === 'link' ? String(focusedItem.url) : fileName(String(focusedItem.file))}</strong>
          </span>
          <span className="text-ink-3">{HINTS[focusedKind] ?? ''} · Esc</span>
          <button type="button" onClick={() => setFocused(null)}>Done</button>
        </div>
      ) : news.length ? (
        <div className="canvas-overlay canvas-banner">
          <span className="canvas-banner-dot" />
          <span>Jaz changed {news.length === 1 ? 'an item' : `${news.length} items`}</span>
          <button type="button" onClick={() => camera.show(news, true)}>Show</button>
        </div>
      ) : error ? (
        <div className="canvas-overlay canvas-banner danger">{error.message}</div>
      ) : null}
    </div>
  )
}

const MapPanel = motion.create(Panel)

const CanvasMap = memo(function CanvasMap({ camera }: Pick<ReturnType<typeof useAgentFollow>, 'camera'>) {
  const sidebarLayout = useContext(SidebarLayout)
  return (
    <MapPanel {...sidebarLayout} position="bottom-right" className="canvas-map canvas-overlay">
      <MiniMap
        pannable
        zoomable
        ariaLabel="Canvas overview"
        nodeColor={(node) => (node.type === 'group' ? 'var(--canvas-map-section)' : 'var(--canvas-map-node)')}
        nodeStrokeWidth={0}
        maskColor="var(--canvas-map-mask)"
        style={{ position: 'static', margin: 0, width: 200, height: 130, background: 'transparent' }}
      />
      <div className="canvas-zoom">
        <button type="button" aria-label="Zoom out" onClick={camera.zoomOut}>
          <Minus size={14} />
        </button>
        <button type="button" title="Fit everything" onClick={camera.fit}>
          <ZoomLevel />
        </button>
        <button type="button" aria-label="Zoom in" onClick={camera.zoomIn}>
          <Plus size={14} />
        </button>
      </div>
    </MapPanel>
  )
})

function ZoomLevel() {
  const percent = useStore((state) => Math.round(state.transform[2] * 100))
  return `${percent}%`
}

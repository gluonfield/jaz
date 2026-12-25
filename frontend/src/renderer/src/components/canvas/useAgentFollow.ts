import { getViewportForBounds, useReactFlow, useStore, useStoreApi } from '@xyflow/react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CanvasView } from '@/lib/api/canvas'
import { changedNodeIds, rectOfNode, type BoardEdge, type BoardNode } from './board'

// `inset` is the width of the board's left edge that the chat covers.
export const fitPadding = (inset: number) => ({ padding: { top: '56px', bottom: '96px', left: `${56 + inset}px`, right: '56px' } }) as const
// After this long without input the camera may follow the agent's edits.
const IDLE_MS = 3000

export interface CameraState {
  settling: boolean
  opening: boolean
  touchedAt: number
  gliding: number
}

export function createCameraState(initialFit: boolean): CameraState {
  return {
    settling: initialFit,
    opening: initialFit,
    touchedAt: 0,
    gliding: 0,
  }
}

export function markCameraMoved(state: CameraState, now?: number): CameraState {
  return {
    ...state,
    settling: false,
    opening: false,
    touchedAt: now ?? state.touchedAt,
  }
}

export function shouldAutoFollow(state: CameraState, now: number, idleMs = IDLE_MS): boolean {
  return now - state.touchedAt > idleMs
}

// A saved board that differs from what this client last showed carries
// someone else's edits: the user's own are on screen before they are saved,
// and saving is what moves the version on. Those items
// flash; the camera follows them while the user is idle, otherwise a pill
// offers to.
export function useAgentFollow(local: CanvasView, inset: number, initialFit = true) {
  const flow = useReactFlow<BoardNode, BoardEdge>()
  const store = useStoreApi<BoardNode, BoardEdge>()
  const boardWidth = useStore((state) => state.width)
  const boardHeight = useStore((state) => state.height)
  const cameraState = useRef<CameraState>(createCameraState(initialFit))
  const pendingMove = useRef(0)
  const shown = useRef<CanvasView | null>(null)
  const [flash, setFlash] = useState<Record<string, number>>({})
  const [news, setNews] = useState<string[]>([])
  const [opening, setOpening] = useState(initialFit)

  const cancelPendingMove = useCallback(() => {
    if (pendingMove.current) {
      cancelAnimationFrame(pendingMove.current)
      pendingMove.current = 0
    }
  }, [])

  useEffect(() => cancelPendingMove, [cancelPendingMove])

  const touch = useCallback(() => {
    cancelPendingMove()
    cameraState.current = markCameraMoved(cameraState.current, Date.now())
    setOpening(false)
  }, [cancelPendingMove])

  // All intentional camera moves pass through here so initial settling is
  // always disarmed and programmatic glides are tracked distinctly from input.
  const move = useCallback((run: () => Promise<boolean> | void, { user, defer = false }: { user: boolean; defer?: boolean }) => {
    cancelPendingMove()
    cameraState.current = markCameraMoved(cameraState.current, user ? Date.now() : undefined)
    setOpening(false)
    setNews([])
    const execute = () => {
      cameraState.current = { ...cameraState.current, gliding: cameraState.current.gliding + 1 }
      void Promise.resolve(run()).finally(() => {
        cameraState.current = { ...cameraState.current, gliding: Math.max(0, cameraState.current.gliding - 1) }
      })
    }
    if (defer) {
      pendingMove.current = requestAnimationFrame(() => {
        pendingMove.current = 0
        execute()
      })
      return
    }
    execute()
  }, [cancelPendingMove])

  const camera = useMemo(() => ({
    jump: (id: string) => move(() => flow.fitView({ nodes: [{ id }], duration: 300, maxZoom: 1, ...fitPadding(inset) }), { user: true, defer: true }),
    show: (ids: string[], user = false) => move(() => flow.fitView({ nodes: ids.map((id) => ({ id })), duration: 600, maxZoom: 1, ...fitPadding(inset) }), { user, defer: true }),
    fit: () => move(() => flow.fitView({ duration: 300, ...fitPadding(inset) }), { user: true }),
    zoomIn: () => move(() => flow.zoomIn({ duration: 200 }), { user: true }),
    zoomOut: () => move(() => flow.zoomOut({ duration: 200 }), { user: true }),
  }), [flow, inset, move])

  useEffect(() => {
    const before = shown.current
    shown.current = local
    if (!before || local.version === before.version) return
    const changed = changedNodeIds(before, local)
    if (!changed.length) return
    cameraState.current = markCameraMoved(cameraState.current)
    setOpening(false)
    const now = Date.now()
    setFlash((current) => ({ ...current, ...Object.fromEntries(changed.map((id) => [id, now])) }))
    const { width, height } = store.getState()
    const { x, y, zoom } = flow.getViewport()
    const visible = (id: string) => {
      const node = flow.getNode(id)
      if (!node) return false
      const rect = rectOfNode(node)
      return rect.x * zoom + x >= inset && rect.y * zoom + y >= 0 && (rect.x + rect.width) * zoom + x <= width && (rect.y + rect.height) * zoom + y <= height
    }
    if (changed.every(visible)) return
    if (shouldAutoFollow(cameraState.current, now)) camera.show(changed)
    else setNews(changed)
  }, [local, flow, store, camera, inset])

  // Items take their size as their content loads, and containers such as the
  // side panel animate to their final width, so the opening view refits until
  // the user or agent moves on. The board stays `opening` until the first fit
  // against a non-zero container, so items are never painted unfitted.
  const settle = useCallback(() => {
    if (!cameraState.current.settling) {
      setOpening(false)
      return
    }
    const { width, height, minZoom } = store.getState()
    if (width <= 0 || height <= 0) {
      return
    }
    if (!local.nodes.length) {
      setOpening(false)
      return
    }
    const drawn = local.nodes.map((item) => item.id).filter((id) => flow.getInternalNode(id)?.measured.height)
    if (!drawn.length) {
      return
    }
    void flow.setViewport(getViewportForBounds(flow.getNodesBounds(drawn), width, height, minZoom, 1, fitPadding(inset).padding))
    setOpening(false)
  }, [flow, store, local, inset])

  useLayoutEffect(() => {
    settle()
  }, [boardWidth, boardHeight, settle])

  return { flash, news, camera, touch, settle, opening }
}

import { animate, useMotionValue, useTransform, type MotionValue } from 'motion/react'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { motionReduced } from '@/lib/motionReduced'
import { useAtlasGestures } from './gestures'
import type { Tree } from './tree'

type View = { tree: Tree; id: string; fact?: string; key: number; origin?: string }
type Move = { to: View; direction: -1 | 0 | 1; origin?: string; goal: number }
type Camera = { view: View; move?: Move; queued?: Move }
type Tile = { id: string; origin: string }

function tileAt(element: HTMLElement): Tile {
  const rect = element.getBoundingClientRect()
  const scene = element.parentElement!.getBoundingClientRect()
  const x = (rect.left + rect.width / 2 - scene.left) / scene.width
  const y = (rect.top + rect.height / 2 - scene.top) / scene.height
  return { id: element.dataset.atlasNode!, origin: `${x * 100}% ${y * 100}%` }
}

function findTile(stage: HTMLElement, id: string) {
  return stage.querySelector<HTMLElement>(`.atlas-scene:not([inert]) > .atlas-tile[data-atlas-node="${CSS.escape(id)}"]`)
}

function useFrame(progress: MotionValue<number>, move: Move | undefined, entering: boolean) {
  const direction = (move?.direction ?? 0) * (entering ? -1 : 1)
  const depth = direction > 0 ? 1.55 : direction < 0 ? 0.55 : 1
  const opacity = useTransform(progress, [0, 1], entering ? [0, 1] : [1, 0])
  const scale = useTransform(progress, [0, 1], entering ? [depth, 1] : [1, depth])
  return { scale, opacity, transformOrigin: move?.origin }
}

function destination(view: View, target: string, origin?: string): Move {
  const { tree, id, key } = view
  const to = tree.destination(target)
  const ancestor = !to || tree.path(id).some((node) => node.parent === to)
  return {
    to: { tree, id: to, key: key + 1, fact: to !== target ? target : undefined, origin },
    direction: ancestor ? -1 : 1,
    origin: ancestor && to === (tree.nodes.get(id)?.parent ?? '') ? view.origin : origin,
    goal: 1,
  }
}

function nearestTile(stage: HTMLElement, x: number, y: number) {
  let nearest: HTMLElement | undefined
  let best = Infinity
  for (const tile of stage.querySelectorAll<HTMLElement>('.atlas-scene:not([inert]) > .atlas-tile')) {
    const rect = tile.getBoundingClientRect()
    const distance = Math.hypot(x - rect.left - rect.width / 2, y - rect.top - rect.height / 2)
    if (distance < best) {
      nearest = tile
      best = distance
    }
  }
  return nearest?.querySelector('.atlas-enter') ? tileAt(nearest) : undefined
}

function sceneChanged(before: Tree, after: Tree, id: string) {
  const previous = before.targets.get(id)
  const next = after.targets.get(id)
  if (previous?.kind !== next?.kind) return true
  if (previous?.kind === 'widget' && next?.kind === 'widget') return previous.html !== next.html
  if (previous?.kind === 'file' && next?.kind === 'file') return previous.path !== next.path
  if (next?.kind === 'metric') return before.nodes.get(id)?.rev !== after.nodes.get(id)?.rev
  const tiles = before.children.get(id) ?? []
  const updated = after.children.get(id) ?? []
  return tiles.length !== updated.length || tiles.some((tile, index) => tile.id !== updated[index].id)
}

function refresh(view: View, tree: Tree): Camera {
  // Keep the deepest surviving ancestor if a live edit removes the open level.
  const sameTopic = tree.topic === view.tree.topic
  const id = sameTopic ? (view.tree.path(view.id).findLast((node) => tree.targets.has(node.id))?.id ?? '') : ''
  const origin = sameTopic && id === view.id ? view.origin : undefined
  const updated = { id, tree, key: view.key, origin }
  if (!view.tree.nodes.size || (sameTopic && id === view.id && !sceneChanged(view.tree, tree, id))) return { view: updated }
  return { view, move: { to: { ...updated, key: view.key + 1 }, direction: 0, goal: 1 } }
}

function start(view: View, move: Move): Camera {
  if (move.to.id === view.id) return { view: { ...view, fact: move.to.fact } }
  return { view, move }
}

function navigate({ view, move }: Camera, target: string, origin?: string): Camera {
  // During a live crossfade the new tree owns the next navigation.
  if (move?.direction === 0) return { view, move, queued: destination(move.to, target, origin) }
  const next = destination(view, target, origin)
  if (!move) return start(view, next)
  if (move.to.id === next.to.id) return { view, move: { ...move, to: { ...move.to, fact: next.to.fact }, goal: 1 } }
  return { view, move: { ...move, goal: 0 }, queued: next }
}

function pinch(view: View, active: Move | undefined, delta: number, tile: Tile | undefined, progress: number) {
  if (!delta) return active && active.goal > 0 && active.goal < 1 ? { ...active, goal: 0 } : active
  if (!active) {
    const target = delta > 0 ? tile?.id : (view.tree.nodes.get(view.id)?.parent ?? '')
    if (target === undefined || target === view.id) return
    active = { ...destination(view, target, tile?.origin), goal: 0 }
  }
  const change = delta * active.direction
  if (active.goal === 1) return change > 0 ? active : { ...active, goal: 0 }
  if (!active.goal && change < 0) return active
  const distance = Math.max(0, (active.goal || progress) + change)
  const threshold = active.direction > 0 ? 0.29 : 0.34
  return { ...active, goal: distance >= threshold ? 1 : distance }
}

export function useAtlasCamera(tree: Tree) {
  const stage = useRef<HTMLDivElement>(null)
  const [{ view, move, queued }, setCamera] = useState<Camera>({ view: { id: '', tree, key: 0 } })
  const progress = useMotionValue(0)
  const outgoing = useFrame(progress, move, false)
  const incoming = useFrame(progress, move, true)
  const positions = useRef(new Map<string, number>())

  const jump = useCallback((target: string) => {
    const tile = findTile(stage.current!, target)
    const origin = tile ? tileAt(tile).origin : undefined
    setCamera((camera) => navigate(camera, target, origin))
  }, [])

  const zoom = useCallback(
    (delta: number, x: number, y: number) => {
      const tile = delta > 0 ? nearestTile(stage.current!, x, y) : undefined
      const current = progress.get()
      setCamera((camera) => {
        const { view, move, queued } = camera
        if (move?.direction === 0) {
          const next = pinch(move.to, queued, delta, tile, 0)
          return { view, move, queued: next?.goal ? next : undefined }
        }
        const next = pinch(view, move, delta, tile, current)
        return next === move ? camera : { view, move: next }
      })
    },
    [progress],
  )
  const bridge = useAtlasGestures(stage, zoom)

  const next = move?.to
  useLayoutEffect(() => {
    if (!next) return
    const current = stage.current!.querySelector('.atlas-scene:not([inert])')!
    const incoming = stage.current!.querySelector('.atlas-scene[inert]')!
    if (next.tree.topic !== view.tree.topic) positions.current.clear()
    else positions.current.set(view.id, current.scrollTop)
    incoming.scrollTop = positions.current.get(next.id) ?? 0
  }, [next, view])

  useLayoutEffect(() => {
    if (move) return
    progress.jump(0)
    if (queued) setCamera(start(view, queued))
    else if (view.tree !== tree) setCamera(refresh(view, tree))
  }, [move, progress, queued, tree, view])

  useLayoutEffect(() => {
    if (!move) return
    const settling = move.goal === 0 || move.goal === 1
    const finish = () => {
      setCamera((camera) => (camera.move === move ? { view: move.goal ? move.to : camera.view, queued: camera.queued } : camera))
    }
    if (motionReduced()) return settling ? finish() : undefined
    const animation = animate(progress, move.goal, {
      duration: !settling ? 0.075 : move.goal && move.direction ? 0.32 : 0.18,
      ease: settling ? [0.25, 0, 0.25, 1] : 'easeOut',
      onComplete: settling ? finish : undefined,
    })
    return () => animation.stop()
  }, [move, progress])

  useLayoutEffect(() => {
    if (!view.fact) return
    const tile = findTile(stage.current!, view.fact)
    tile?.focus({ preventScroll: true })
    tile?.scrollIntoView({ block: 'nearest', behavior: motionReduced() ? 'instant' : 'smooth' })
  }, [view])

  return { stage, view, jump, next, outgoing, incoming, bridge }
}

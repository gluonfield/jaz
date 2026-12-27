import { animate, useMotionValue, useTransform, type MotionValue } from 'motion/react'
import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { motionReduced } from '@/lib/motionReduced'
import { listenToAtlas } from './gestures'
import type { Tree } from './tree'

type View = { tree: Tree; id: string; fact?: string; key: number; origin?: string }
type Move = { to: View; direction: -1 | 0 | 1; origin?: string; goal: number }

function crossesLevel(delta: number) {
  return delta >= 0.29 || delta <= -0.34
}

function useFrame(progress: MotionValue<number>, move: Move | undefined, entering: boolean) {
  const direction = (move?.direction ?? 0) * (entering ? -1 : 1)
  const depth = direction > 0 ? 1.55 : direction < 0 ? 0.55 : 1
  const opacity = useTransform(progress, [0, 1], entering ? [0, 1] : [1, 0])
  const scale = useTransform(progress, [0, 1], entering ? [depth, 1] : [1, depth])
  return { scale, opacity, transformOrigin: move?.origin }
}

function destination(view: View, target: string, tile?: Element): Move {
  const { tree, id, key } = view
  const to = tree.destination(target)
  const ancestor = !to || tree.path(id).some((node) => node.parent === to)
  let origin
  if (tile) {
    const rect = tile.getBoundingClientRect()
    const scene = tile.parentElement!.getBoundingClientRect()
    origin = `${((rect.left + rect.width / 2 - scene.left) / scene.width) * 100}% ${((rect.top + rect.height / 2 - scene.top) / scene.height) * 100}%`
  }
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
  return nearest?.querySelector('.atlas-enter') ? nearest : undefined
}

function replaceScene(view: View, tree: Tree, id: string) {
  if (id !== view.id || view.tree.topic !== tree.topic || view.tree.targets.get(id)?.kind !== tree.targets.get(id)?.kind) return true
  const before = view.tree.nodes.get(id)
  const after = tree.nodes.get(id)
  if (before?.html !== after?.html || before?.file !== after?.file || before?.image !== after?.image) return true
  const tiles = view.tree.children.get(id) ?? []
  const next = tree.children.get(id) ?? []
  return tiles.length !== next.length || tiles.some((tile, index) => tile.id !== next[index].id)
}

export function useAtlasCamera(tree: Tree) {
  const stage = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>({ id: '', tree, key: 0 })
  const [move, setMove] = useState<Move>()
  const progress = useMotionValue(0)
  const outgoing = useFrame(progress, move, false)
  const incoming = useFrame(progress, move, true)
  const positions = useRef(new Map<string, number>())
  const pending = useRef<string | { delta: number; x: number; y: number } | undefined>(undefined)

  const jump = useCallback(
    (target: string) => {
      const tile = stage.current?.querySelector(`.atlas-scene:not([inert]) > .atlas-tile[data-atlas-node="${target}"]`)
      const next = destination(view, target, tile ?? undefined)
      if (move) {
        if (!move.direction) {
          pending.current = target
          return
        }
        if (move.to.id === next.to.id) {
          pending.current = undefined
          setMove({ ...move, to: { ...move.to, fact: next.to.fact }, goal: 1 })
        } else {
          pending.current = target
          setMove({ ...move, goal: 0 })
        }
      } else if (next.to.id !== view.id) setMove(next)
      else if (next.to.fact) setView({ ...view, fact: next.to.fact })
    },
    [view, move],
  )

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
    // An edit that arrived mid-zoom starts its own transition at zero.
    if (view.tree !== tree) {
      const id = tree.topic === view.tree.topic ? (view.tree.path(view.id).findLast((node) => tree.targets.has(node.id))?.id ?? '') : ''
      if (view.tree.nodes.size && replaceScene(view, tree, id)) {
        const origin = id === view.id ? view.origin : undefined
        setMove({ to: { id, tree, key: view.key + 1, origin }, direction: 0, goal: 1 })
      } else setView({ ...view, tree })
      return
    }
    const target = pending.current
    pending.current = undefined
    if (typeof target === 'string') jump(target)
    else if (target) zoom(target.delta, target.x, target.y)
  }, [move, progress, jump, tree, view])

  useLayoutEffect(() => {
    if (!move) return
    const settling = move.goal === 0 || move.goal === 1
    const finish = () => {
      if (move.goal) setView(move.to)
      setMove(undefined)
    }
    if (motionReduced()) return settling ? finish() : undefined
    const animation = animate(progress, move.goal, {
      duration: !settling ? 0.075 : move.goal && move.direction ? 0.32 : 0.18,
      ease: settling ? [0.25, 0, 0.25, 1] : 'easeOut',
      onComplete: settling ? finish : undefined,
    })
    return () => animation.stop()
  }, [move, progress])

  const zoom = useEffectEvent((delta: number, x: number, y: number) => {
    if (move?.direction === 0) {
      const queued = pending.current
      if (typeof queued !== 'string' && !crossesLevel(queued?.delta ?? 0)) {
        pending.current = delta ? { delta: (queued?.delta ?? 0) + delta, x, y } : undefined
      }
      return
    }
    if (!delta) {
      setMove((active) => (active && active.goal > 0 && active.goal < 1 ? { ...active, goal: 0 } : active))
      return
    }
    const tile = delta > 0 && !move ? nearestTile(stage.current!, x, y) : undefined
    const target = delta > 0 ? tile?.dataset.atlasNode : (view.tree.nodes.get(view.id)?.parent ?? '')
    const start = !move && target !== undefined && target !== view.id ? destination(view, target, tile) : undefined
    const current = progress.get()
    setMove((active) => {
      const next = active ?? start
      if (!next?.direction) return active
      const change = delta * next.direction
      if (active?.goal === 1) return change > 0 ? active : { ...active, goal: 0 }
      if (active?.goal === 0 && change < 0) return active
      const value = (active?.goal || current) + change
      const goal = Math.max(0, value)
      return { ...next, goal: crossesLevel(goal * next.direction) ? 1 : goal }
    })
  })

  useLayoutEffect(() => listenToAtlas(stage.current!, zoom), [])

  useLayoutEffect(() => {
    if (!view.fact) return
    const tile = stage.current?.querySelector<HTMLElement>(`.atlas-scene:not([inert]) > .atlas-tile[data-atlas-node="${view.fact}"]`)
    tile?.focus({ preventScroll: true })
    tile?.scrollIntoView({ block: 'nearest', behavior: motionReduced() ? 'instant' : 'smooth' })
  }, [view.fact, view.key])

  return { stage, view, jump, next, outgoing, incoming }
}

import { animate, useMotionValue, useTransform, type MotionValue } from 'motion/react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { motionReduced } from '@/lib/motionReduced'
import type { Tree } from './tree'

type Location = { id: string; fact?: string }
type Destination = Location & { inward: boolean; origin?: string }

function enter(tile: HTMLElement) {
  const rect = tile.getBoundingClientRect()
  const scene = tile.parentElement!.getBoundingClientRect()
  return {
    id: tile.dataset.atlasNode!,
    inward: true,
    origin: `${rect.left + rect.width / 2 - scene.left}px ${rect.top + rect.height / 2 - scene.top}px`,
  }
}

function useFrame(progress: MotionValue<number>, target: Destination | undefined, entering: boolean) {
  const opacity = useTransform(progress, [0, 1], entering ? [0, 1] : [1, 0])
  const scale = useTransform(opacity, [0, 1], [target?.inward === entering ? 0.22 : 3.4, 1])
  return target && { scale, opacity, transformOrigin: target.origin }
}

export function useAtlasCamera(tree: Tree) {
  const stage = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState<Location>({ id: '' })
  const id = tree.destination(focus.id)
  // Retire a closed level if a live edit removes its last child.
  if (id !== focus.id) setFocus({ id })
  const current = tree.nodes.get(id)
  const parent = current?.parent ?? ''
  const reading = Boolean(id && tree.targets.get(id)?.kind !== 'branch')
  const [preview, setPreview] = useState<Destination>()
  const progress = useMotionValue(0)
  const committing = useRef(false)
  const outgoing = useFrame(progress, preview, false)
  const incoming = useFrame(progress, preview, true)

  const move = useCallback(
    (target?: Destination, distance = 1) => {
      if (committing.current) return
      if (target?.fact && target.id === id) {
        setFocus(target)
        return
      }
      const goal = target && target.id !== id ? distance : 0
      if (motionReduced()) {
        if (goal === 1 && target) setFocus(target)
        return
      }
      if (goal === 0 && progress.get() === 0) return
      if (goal) setPreview(target)
      if (goal > 0 && goal < 1) {
        progress.jump(goal)
        return
      }
      committing.current = goal === 1
      animate(progress, goal, {
        duration: goal ? 0.32 : 0.16,
        ease: [0.2, 0, 0, 1],
        onComplete() {
          if (target && goal) setFocus(target)
          setPreview(undefined)
          committing.current = false
        },
      })
    },
    [id, progress],
  )

  useLayoutEffect(() => {
    if (!preview) progress.jump(0)
  }, [preview, progress])

  useLayoutEffect(() => {
    if (focus.fact) stage.current?.querySelector<HTMLElement>(`.atlas-scene:not([inert]) > .atlas-tile[data-atlas-node="${focus.fact}"]`)?.focus()
  }, [focus])

  const jump = useCallback(
    (target: string) => {
      const to = tree.destination(target)
      const tile = stage.current?.querySelector<HTMLElement>(`.atlas-tile[data-atlas-node="${to}"]`)
      const destination = tile ? enter(tile) : { id: to, inward: !!to && !tree.path(id).some((node) => node.parent === to) }
      move(to === target ? destination : { ...destination, fact: target })
    },
    [id, move, tree],
  )

  useEffect(() => {
    const world = stage.current!
    let wheelEnd: ReturnType<typeof setTimeout>
    let amount = 0
    let start = 0
    let into: Destination | undefined
    const out = { id: parent, inward: false }
    function begin(left: number, top: number) {
      into = undefined
      let nearest = Infinity
      for (const tile of world.querySelectorAll<HTMLElement>('.atlas-scene:not([inert]) > .atlas-tile')) {
        const rect = tile.getBoundingClientRect()
        const distance = Math.hypot(left - rect.left - rect.width / 2, top - rect.top - rect.height / 2)
        if (distance < nearest) {
          nearest = distance
          into = tile.querySelector('.atlas-enter') ? enter(tile) : undefined
        }
      }
    }
    function zoom(value: number) {
      const distance = Math.abs(value)
      move(value > 0 ? into : out, distance >= (value > 0 ? 0.29 : 0.34) ? 1 : distance)
    }
    function end() {
      move()
      start = 0
      amount = 0
    }
    function wheel(event: WheelEvent) {
      if (!event.ctrlKey && !amount) {
        if (reading || world.scrollHeight > world.clientHeight) return
        if (event.target instanceof Element && event.target.closest('.atlas-peek')) return
      }
      event.preventDefault()
      if (!amount) begin(event.clientX, event.clientY)
      amount -= event.deltaY * (event.deltaMode ? 16 : 1) * (event.ctrlKey ? 0.015 : 0.0085)
      zoom(amount)
      clearTimeout(wheelEnd)
      wheelEnd = setTimeout(end, 140)
    }
    function pinch(event: TouchEvent) {
      if (event.touches.length !== 2) return
      event.preventDefault()
      const [a, b] = event.touches
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
      if (!start) {
        start = distance
        begin((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2)
      } else zoom(distance / start - 1)
    }
    world.addEventListener('wheel', wheel, { passive: false })
    world.addEventListener('touchstart', pinch, { passive: false })
    world.addEventListener('touchmove', pinch, { passive: false })
    world.addEventListener('touchend', end)
    world.addEventListener('touchcancel', end)
    return () => {
      clearTimeout(wheelEnd)
      world.removeEventListener('wheel', wheel)
      world.removeEventListener('touchstart', pinch)
      world.removeEventListener('touchmove', pinch)
      world.removeEventListener('touchend', end)
      world.removeEventListener('touchcancel', end)
    }
  }, [id, parent, reading, move])

  return { stage, id, jump, next: preview && tree.destination(preview.id), outgoing, incoming }
}

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Tree } from './tree'

interface Trip {
  to: string
  inward: boolean
  x: number
  y: number
  progress: number
  goal: number
}

function frame(trip: Trip, entering: boolean) {
  const t = entering ? 1 - trip.progress : trip.progress
  const scale = trip.inward === entering ? 1 - t * 0.78 : 1 + t * 2.4
  return {
    transform: `translate(${trip.x * (1 - scale)}px, ${trip.y * (1 - scale)}px) scale(${scale})`,
    opacity: 1 - t,
  }
}

export function useAtlasCamera(tree: Tree) {
  const stage = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState('')
  const current = tree.nodes.get(focus)
  const id = current?.id ?? ''
  const parent = current?.parent ?? ''
  const isFile = Boolean(current?.file)
  const [preview, setPreview] = useState<Trip>()
  const trip = useRef<Trip | undefined>(undefined)
  const raf = useRef(0)

  const move = useCallback(
    (to: string, inward: boolean, x: number, y: number, goal: number) => {
      if (to === id) return
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        if (goal === 1) setFocus(to)
        return
      }
      const prior = trip.current
      if (prior?.goal === 1) return
      trip.current = { to, inward, x, y, progress: prior?.to === to ? prior.progress : 0, goal }
      if (raf.current) return
      let last = performance.now()
      function tick(now: number) {
        const route = trip.current!
        const step = 1 - Math.exp(-Math.max(1, now - last) / (route.goal === 1 ? 60 : 32))
        last = now
        route.progress += (route.goal - route.progress) * step
        if (Math.abs(route.goal - route.progress) > 0.002) {
          setPreview({ ...route })
          raf.current = requestAnimationFrame(tick)
          return
        }
        raf.current = 0
        if (route.goal === 1) setFocus(route.to)
        if (route.goal === 0 || route.goal === 1) {
          trip.current = undefined
          setPreview(undefined)
        } else setPreview({ ...route })
      }
      raf.current = requestAnimationFrame(tick)
    },
    [id],
  )

  const jump = useCallback(
    (to: string) => {
      const tile = stage.current?.querySelector<HTMLElement>(`[data-atlas-node="${to}"]`)?.getBoundingClientRect()
      const box = stage.current?.getBoundingClientRect()
      const x = tile && box ? tile.left + tile.width / 2 - box.left - box.width / 2 : 0
      const y = tile && box ? tile.top + tile.height / 2 - box.top - box.height / 2 : 0
      move(to, !tree.path(id).some((node) => node.parent === to) && !!to, x, y, 1)
    },
    [id, move, tree],
  )

  useEffect(() => {
    const world = stage.current!
    let wheelEnd: ReturnType<typeof setTimeout>
    let amount = 0
    let start = 0
    let into = ''
    let x = 0
    let y = 0
    function begin(left: number, top: number) {
      into = ''
      const box = world.getBoundingClientRect()
      const tiles = world.querySelectorAll<HTMLElement>('[data-atlas-node]')
      let nearest = Infinity
      for (const tile of tiles) {
        const r = tile.getBoundingClientRect()
        const d = Math.hypot(left - r.left - r.width / 2, top - r.top - r.height / 2)
        if (d < nearest) {
          nearest = d
          into = tile.dataset.atlasNode!
          x = r.left + r.width / 2 - box.left - box.width / 2
          y = r.top + r.height / 2 - box.top - box.height / 2
        }
      }
    }
    function zoom(value: number) {
      const inward = value > 0
      const target = inward ? into : parent
      if ((inward && !into) || target === id) {
        settle()
        return
      }
      const committed = Math.abs(value) >= (inward ? 0.29 : 0.34)
      move(target, inward, inward ? x : 0, inward ? y : 0, committed ? 1 : Math.abs(value))
    }
    function settle() {
      const route = trip.current
      if (route && route.goal !== 1) move(route.to, route.inward, route.x, route.y, 0)
    }
    function end() {
      settle()
      start = 0
      amount = 0
    }
    function wheel(event: WheelEvent) {
      if (!event.ctrlKey && !amount) {
        if (isFile || world.scrollHeight > world.clientHeight) return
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
  }, [id, parent, isFile, move])

  useEffect(() => () => cancelAnimationFrame(raf.current), [])
  return { stage, id, jump, next: preview?.to, outgoing: preview && frame(preview, false), incoming: preview && frame(preview, true) }
}

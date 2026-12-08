import { useEffect, useRef } from 'react'
import { motionReduced } from '@/lib/motionReduced'

const PULL_PER_SECOND = 26

// A critically damped spring pulling `height` up to `target`, `ms` later: it
// starts and stops without a jolt and never overshoots, however long the frame.
export function springStep(height: number, velocity: number, target: number, ms: number) {
  const seconds = ms / 1000
  const offset = height - target
  const pull = velocity + PULL_PER_SECOND * offset
  const decay = Math.exp(-PULL_PER_SECOND * seconds)
  const next = target + (offset + pull * seconds) * decay
  return target - next < 0.5
    ? { height: target, velocity: 0 }
    : { height: next, velocity: (velocity - pull * PULL_PER_SECOND * seconds) * decay }
}

// While `active`, the box grows after its only child on a spring, so content
// arriving inside moves what sits below it in a glide instead of a step a line
// tall. The spring drives a cap on the box's height: the box clips what the cap
// has not reached yet, shrinks with its child at once, and stays capped between
// glides so the page around it never measures content that is still to come.
// The cap moves in whole pixels, as a scroller pinned to its end does. Growth
// nobody sees lands without a glide: below the window, or with motion reduced.
export function useEasedHeight(active: boolean) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const outer = box.current
    const inner = outer?.firstElementChild
    if (!active || !outer || !inner || motionReduced()) return
    let spring = { height: Infinity, velocity: 0 }
    let target = 0
    let last = 0
    let frame = 0
    const follow = (now: number) => {
      spring = springStep(spring.height, spring.velocity, target, now - last)
      last = now
      const landed = spring.height === target
      outer.style.maxHeight = `${landed ? target : Math.round(spring.height)}px`
      frame = landed ? 0 : requestAnimationFrame(follow)
    }
    const observer = new ResizeObserver(([entry]) => {
      target = entry.borderBoxSize[0].blockSize
      if (target <= spring.height) {
        cancelAnimationFrame(frame)
        frame = 0
        spring = { height: target, velocity: 0 }
        outer.style.maxHeight = `${target}px`
        return
      }
      if (outer.getBoundingClientRect().bottom > window.innerHeight) spring = { height: target, velocity: 0 }
      if (frame) return
      last = performance.now()
      frame = requestAnimationFrame(follow)
    })
    observer.observe(inner)
    outer.style.overflowY = 'clip'
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      outer.style.maxHeight = ''
      outer.style.overflowY = ''
    }
  }, [active])
  return box
}

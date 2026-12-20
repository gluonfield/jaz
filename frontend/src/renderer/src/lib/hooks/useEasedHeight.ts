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

// How far down `root` a node stands. An image or a frame has no content of its
// own to add: one that grows has loaded, and takes the room it always needed.
function place(node: Element, root: Element) {
  const { top, bottom } = node.getBoundingClientRect()
  return (node.matches('img, iframe') ? bottom : top) - root.getBoundingClientRect().top
}

// The last thing drawn in `root` and all it stands in, from the innermost out:
// some of it may be drawn anew before the next look.
function lastDrawn(root: Element) {
  const path: { node: Element; at: number }[] = []
  for (let node: Element | null = root; node; node = node.lastElementChild) {
    path.unshift({ node, at: place(node, root) })
  }
  return path
}

// While `active`, the box grows after its only child on a spring, so content
// arriving inside moves what sits below it in a glide instead of a step a line
// tall. The spring drives a cap on the box's height: the box shrinks with its
// child at once and stays capped between glides, and its owner clips what the
// cap has not reached yet. The cap moves in whole pixels, as a scroller pinned
// to its end does. Growth nobody sees lands without a glide: below the window,
// or with motion reduced.
//
// With `standing`, only what is added below the last of the content glides.
// Growth above it, such as an image that loads, would push what already stands
// there under the cap, to slide back out, so the cap moves down with it.
//
// A box observed from further out is heard of there a frame after it lands:
// `onResize` runs in the same one.
export function useEasedHeight(active: boolean, { standing = false, onResize }: { standing?: boolean; onResize?: () => void } = {}) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const outer = box.current
    const inner = outer?.firstElementChild
    if (!active || !outer || !inner || motionReduced()) return
    let spring = { height: Infinity, velocity: 0 }
    let target = 0
    let last = 0
    let frame = 0
    let path: ReturnType<typeof lastDrawn> = []
    const pushed = () => {
      const before = path.find(({ node }) => inner.contains(node))
      path = lastDrawn(inner)
      return before ? Math.max(0, place(before.node, inner) - before.at) : 0
    }
    const cap = () => {
      outer.style.maxHeight = `${spring.height === target ? target : Math.round(spring.height)}px`
    }
    const follow = (now: number) => {
      spring = springStep(spring.height, spring.velocity, target, now - last)
      last = now
      cap()
      frame = spring.height === target ? 0 : requestAnimationFrame(follow)
    }
    const observer = new ResizeObserver(([entry]) => {
      target = entry.borderBoxSize[0].blockSize
      if (standing) spring.height += pushed()
      if (target <= spring.height || outer.getBoundingClientRect().bottom > window.innerHeight) {
        cancelAnimationFrame(frame)
        frame = 0
        spring = { height: target, velocity: 0 }
      } else if (!frame) {
        last = performance.now()
        frame = requestAnimationFrame(follow)
      }
      cap()
      onResize?.()
    })
    observer.observe(inner)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      outer.style.maxHeight = ''
    }
  }, [active, standing, onResize])
  return box
}

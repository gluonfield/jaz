import { type RefObject, useCallback, useLayoutEffect, useState } from 'react'

// Marks the message a reply led to, long enough to find it.
function flash(target: HTMLElement) {
  const tint = getComputedStyle(target).getPropertyValue('--color-primary-soft')
  target.animate(
    { borderRadius: ['12px', '12px'], backgroundColor: [tint, 'transparent'], boxShadow: [`0 0 0 6px ${tint}`, '0 0 0 6px transparent'] },
    { duration: 1400, easing: 'ease-out' },
  )
}

// The one way into a message: deep links, the outline rail and reply quotes all
// land here. A jump reveals and scrolls, never focusing the target; only a
// reply's marks it, briefly. While `jumping`, the history renders in full so a
// target outside its window exists.
export function useThreadJump(scrollRef: RefObject<HTMLDivElement | null>, pauseFollowing: () => void) {
  const [jump, setJump] = useState<{ selector: string; marked: boolean }>()
  const scrollTo = useCallback((selector: string) => {
    const target = scrollRef.current?.querySelector<HTMLElement>(selector)
    target?.scrollIntoView({ block: 'center', inline: 'nearest' })
    return target
  }, [scrollRef])
  const jumpTo = useCallback((selector: string, marked: boolean) => {
    pauseFollowing()
    setJump({ selector, marked })
    scrollTo(selector)
  }, [pauseFollowing, scrollTo])
  useLayoutEffect(() => {
    if (!jump) return
    const frame = requestAnimationFrame(() => {
      pauseFollowing()
      const target = scrollTo(jump.selector)
      if (target && jump.marked) flash(target)
    })
    return () => cancelAnimationFrame(frame)
  }, [jump, pauseFollowing, scrollTo])
  return {
    jumping: Boolean(jump),
    toMessage: useCallback((seq: number) => jumpTo(`[data-message-seq="${seq}"]`, false), [jumpTo]),
    toReply: useCallback((id: string) => jumpTo(`[data-reply-anchor="${CSS.escape(id)}"]`, true), [jumpTo]),
  }
}

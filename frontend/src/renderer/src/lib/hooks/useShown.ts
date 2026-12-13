import { type RefObject, useEffect, useState } from 'react'

// useShown reports whether an element is on screen in a visible window.
export function useShown(ref: RefObject<HTMLElement | null>): boolean {
  const [inView, setInView] = useState(true)
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible')
  useEffect(() => {
    const node = ref.current
    if (!node) return
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting))
    observer.observe(node)
    const onVisibility = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [ref])
  return inView && visible
}

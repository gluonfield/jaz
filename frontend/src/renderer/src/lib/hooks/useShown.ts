import { type RefObject, useEffect, useState } from 'react'

// useShown reports whether an element is on screen in a visible window.
export function useShown(ref: RefObject<Element | null>): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const node = ref.current
    if (!node) return
    let inView = false
    const onVisibility = () => setShown(inView && !document.hidden)
    const observer = new IntersectionObserver((entries) => {
      inView = entries[entries.length - 1].intersectionRatio >= 0.001
      onVisibility()
    }, { threshold: 0.001 })
    observer.observe(node)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [ref])
  return shown
}

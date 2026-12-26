import { motion } from 'motion/react'
import { type ReactNode, useContext, useLayoutEffect, useRef } from 'react'
import { SidebarLayout } from '@/lib/sidebar'
import { THREAD_COLUMN_CLASS } from '@/components/session/threadLayout'

export function BottomDock({
  before,
  children,
  compact,
  floating,
  onHeightChange,
}: {
  before?: ReactNode
  children: ReactNode
  // A canvas thread's chat is a narrow column.
  compact?: boolean
  // Over a canvas board: no fade into a thread, and the composer casts a shadow.
  floating?: boolean
  onHeightChange?: (height: number) => void
}) {
  const sidebarLayout = useContext(SidebarLayout)
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !onHeightChange) return
    const update = () => onHeightChange(Math.ceil(el.getBoundingClientRect().height))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [onHeightChange])

  return (
    <div ref={ref} className="pointer-events-none absolute inset-x-0 bottom-0 z-[1] pt-6 pb-5">
      {/* The fade has to finish where the composer starts (pt-6). As a share of
          the dock's height it was still half-transparent at that edge, so the
          last line of the thread got sliced by the composer instead of fading
          out under it. */}
      <div aria-hidden className={`absolute inset-0 -z-10 transition-opacity duration-300 [background:linear-gradient(to_bottom,transparent,var(--color-bg)_24px)] ${floating ? 'opacity-0' : ''}`} />
      <motion.div {...sidebarLayout} className={`pointer-events-none relative ${compact ? 'px-3' : THREAD_COLUMN_CLASS}`}>
        <div className="pointer-events-auto absolute inset-x-0 bottom-full">{before}</div>
        <div className={`pointer-events-auto rounded-composer transition-shadow duration-300 ${floating ? 'shadow-raised' : ''}`}>
          {children}
        </div>
      </motion.div>
    </div>
  )
}

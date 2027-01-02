import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { type CSSProperties, type ReactNode, useCallback, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAnchorRect } from '@/components/ui/popoverEvents'
import { usePlacement } from '@/lib/dom/placement'
import { layoutViewport } from '@/lib/dom/zoom'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'

const surfaces = {
  plan: {
    label: 'Plan steps',
    width: 305,
    inset: 12,
    trigger: 'group min-w-0 rounded-sm',
    panel: 'session-plan-popover rounded-[18px] border',
  },
  runs: {
    label: 'Active subagents',
    width: 420,
    inset: 0,
    trigger: 'shrink-0 rounded-lg px-2 py-1 text-ink transition-colors hover:bg-surface-2 aria-expanded:bg-surface-2 aria-expanded:shadow-sm',
    panel: 'rounded-lg bg-surface shadow-(--shadow-floating)',
  },
}

export function SessionProgressPopover({ variant, triggerContent, children }: {
  variant: keyof typeof surfaces
  triggerContent: ReactNode
  children: ReactNode
}) {
  const surface = surfaces[variant]
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const [expanded, setExpanded] = useState(false)
  const present = useIsPresent()
  const open = expanded && present
  const reduceMotion = useReducedEffectsMotion()
  const close = useCallback(() => {
    if (panel.current?.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true })
    setExpanded(false)
  }, [])
  const focusList = useCallback((node: HTMLUListElement | null) => {
    list.current = node
    node?.focus({ preventScroll: true })
  }, [])
  const anchor = useAnchorRect(open, { anchor: trigger, menu: panel, onClose: close })
  const placement = usePlacement(list, anchor, 'above', 9, 332)
  let overlay: ReactNode

  if (anchor && placement) {
    const { side, top, bottom, maxHeight } = placement
    const viewport = layoutViewport()
    const width = Math.min(surface.width, viewport.width - 16)
    const left = Math.max(8, Math.min(anchor.left - surface.inset, viewport.width - width - 8))
    const tip = Math.max(23, Math.min(anchor.left + Math.min(30, anchor.width / 2) - left, width - 23))
    const style = { top, bottom, left, width, '--plan-tip': `${tip}px` } satisfies CSSProperties & { '--plan-tip': string }
    const tucked = { opacity: 0, y: side === 'above' ? 3 : -3, scale: 0.98 }
    overlay = createPortal(
      <div inert={!open}>
        <AnimatePresence>
          {open && (
            <motion.div
              ref={panel}
              id={id}
              role="dialog"
              aria-label={surface.label}
              data-side={side}
              data-escape-surface=""
              className={`fixed z-modal text-ink [-webkit-app-region:no-drag] ${surface.panel}`}
              style={style}
              initial={reduceMotion ? false : tucked}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={reduceMotion ? undefined : tucked}
              transition={{ type: 'spring', duration: 0.28, bounce: 0.15 }}
            >
              <ul
                ref={focusList}
                tabIndex={-1}
                style={{ maxHeight }}
                className="overflow-y-auto overscroll-contain px-[11px] py-1.5 outline-none"
              >
                {children}
              </ul>
            </motion.div>
          )}
        </AnimatePresence>
      </div>,
      document.body,
    )
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-escape-surface={open ? '' : undefined}
        onClick={() => open ? close() : setExpanded(true)}
        className={`flex cursor-pointer items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink-3 ${surface.trigger}`}
      >
        {triggerContent}
      </button>
      {overlay}
    </>
  )
}

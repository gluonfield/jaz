import { Check, ChevronDown } from 'lucide-react'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { type CSSProperties, type ReactNode, useCallback, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAnchorRect } from '@/components/ui/popoverEvents'
import { usePlacement } from '@/lib/dom/placement'
import { layoutViewport } from '@/lib/dom/zoom'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'
import { type LivePlan, taskStepState } from '@/lib/taskSurface'

export function SessionPlanPopover({ plan, children }: { plan: LivePlan; children: ReactNode }) {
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
    const width = Math.min(305, viewport.width - 16)
    const left = Math.max(8, Math.min(anchor.left - 12, viewport.width - width - 8))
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
              aria-label="Plan steps"
              data-side={side}
              data-escape-surface=""
              className="session-plan-popover fixed z-modal rounded-[18px] border text-ink [-webkit-app-region:no-drag]"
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
                {plan.entries.map((entry, index) => {
                  const state = taskStepState(entry)
                  return (
                    <li
                      key={index}
                      aria-current={state === 'active' ? 'step' : undefined}
                      className="grid min-h-[27px] grid-cols-[14px_minmax(0,1fr)] items-start gap-2 px-[9px] py-1 text-[13px] leading-[19px]"
                    >
                      <span aria-hidden className="grid h-[19px] place-items-center">
                        {state === 'completed' && <Check size={12} strokeWidth={2.3} />}
                        {state === 'active' && <span className="size-1 rounded-full bg-current" />}
                      </span>
                      <span className={`wrap-anywhere ${state === 'active' ? 'live-shimmer font-semibold' : state === 'completed' ? '' : 'text-ink-3'}`}>
                        {state === 'completed' && <span className="sr-only">Completed: </span>}
                        {entry.content}
                      </span>
                    </li>
                  )
                })}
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
        className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink-3"
      >
        {children}
        <span role="status" className="live-shimmer min-w-0 truncate [--live-shimmer-duration:3.5s]">{plan.activeText}</span>
        <ChevronDown size={12} aria-hidden className={`shrink-0 motion-safe:transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {overlay}
    </>
  )
}

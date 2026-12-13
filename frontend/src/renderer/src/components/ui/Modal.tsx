import { X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { IconButton } from '@/components/ui/IconButton'
import {
  consumeEscapeKey,
  createEscapeLayerID,
  isTopEscapeLayer,
  pushEscapeLayer,
} from '@/lib/dom/escapeLayers'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'

const SIZES = {
  sm: 'w-full max-w-md',
  md: 'w-full max-w-lg',
  lg: 'w-full max-w-2xl',
  wide: 'w-full max-w-3xl',
  xl: 'w-full max-w-5xl',
  fit: 'w-fit max-w-5xl',
} as const

// Animate the box itself. Scaling a centred dialog moves it to the new top
// before it resizes, stretching the text and displacing the controls.
function usePanelHeight(ref: RefObject<HTMLDivElement | null>, open: boolean, reduce: boolean) {
  const height = useRef(0)
  const resize = useRef<Animation | null>(null)
  useLayoutEffect(() => {
    height.current = 0
    const panel = ref.current
    if (!open || reduce || !panel) return
    // Nested disclosures and viewport resizes can change the height without
    // re-rendering Modal. Start the next transition from the last painted size.
    const observer = new ResizeObserver(([entry]) => {
      height.current = entry.borderBoxSize[0].blockSize
    })
    observer.observe(panel, { box: 'border-box' })
    return () => observer.disconnect()
  }, [open, reduce, ref])

  useLayoutEffect(() => {
    const panel = ref.current
    const previous = resize.current
    resize.current = null
    // Let an in-flight resize finish during the exit fade.
    if (!open || !panel) return
    const from = previous?.playState === 'running' ? panel.offsetHeight : height.current
    previous?.cancel()
    if (reduce || !from) return
    const to = panel.offsetHeight
    if (Math.abs(to - from) < 1) return
    resize.current = panel.animate({ height: [`${from}px`, `${to}px`] }, { duration: 180, easing: 'ease-out' })
  })
}

export function Modal({
  open,
  onClose,
  title,
  description,
  icon,
  headerAccessory,
  footer,
  children,
  size = 'md',
  chromeless = false,
  className = '',
}: {
  open: boolean
  onClose: () => void
  title: string
  description?: ReactNode
  icon?: ReactNode
  // Sits on the title row, right-aligned before the close button — e.g. a
  // step trail next to the heading.
  headerAccessory?: ReactNode
  footer?: ReactNode
  children: ReactNode
  size?: keyof typeof SIZES
  // Drop the standard header and body padding so the children own the full
  // panel surface (e.g. a full-bleed hero). Close stays as a floating control.
  chromeless?: boolean
  className?: string
}) {
  const reduce = useReducedEffectsMotion()
  const panelRef = useRef<HTMLDivElement>(null)
  usePanelHeight(panelRef, open, reduce)
  const escapeLayerID = useRef<string | null>(null)
  if (!escapeLayerID.current) escapeLayerID.current = createEscapeLayerID('modal')

  // Auto-focus the first field only as the modal opens. Keeping this off the
  // onClose dependency stops re-renders (e.g. typing) from yanking focus back.
  useEffect(() => {
    if (!open) return
    const previouslyFocused = document.activeElement as HTMLElement | null
    const panel = panelRef.current
    const firstField = panel?.querySelector<HTMLElement>('input, textarea, select')
    ;(firstField ?? panel)?.focus()
    return () => previouslyFocused?.focus?.()
  }, [open])

  useEffect(() => {
    if (!open) return
    const layerID = escapeLayerID.current
    if (!layerID) return
    const unregisterLayer = pushEscapeLayer(layerID)
    const onKey = (event: KeyboardEvent) => {
      if (!isTopEscapeLayer(layerID)) return
      if (event.key === 'Escape') {
        // An open transient surface inside the panel (popover menu, mention
        // suggestions) owns Escape — it dismisses itself via its own listener,
        // and the modal only closes on the next press.
        if (panelRef.current?.querySelector('[data-escape-surface]')) return
        consumeEscapeKey(event)
        onClose()
        return
      }
      if (event.key !== 'Tab') return
      const panel = panelRef.current
      if (!panel) return
      const focusable = panel.querySelectorAll<HTMLElement>(
        'a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])',
      )
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      if (event.shiftKey && active === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      unregisterLayer()
    }
  }, [open, onClose])

  return createPortal(
    <AnimatePresence>
      {open ? (
        <motion.div
          className="fixed inset-0 z-modal overflow-y-auto bg-black/40 backdrop-blur-[2px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15, ease: 'easeOut' }}
          onClick={onClose}
        >
          <div className="flex min-h-full items-center justify-center p-4 sm:p-6">
            <motion.div
              ref={panelRef}
              role="dialog"
              aria-modal="true"
              aria-label={title}
              tabIndex={-1}
              onClick={(event) => event.stopPropagation()}
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.98 }}
              transition={{ type: 'spring', stiffness: 460, damping: 34 }}
              className={`relative flex max-h-[calc(100dvh-2rem)] ${SIZES[size]} flex-col overflow-hidden rounded-card bg-bg shadow-raised outline-none sm:max-h-[calc(100dvh-3rem)] ${className}`}
            >
              {chromeless ? (
                <IconButton
                  variant="ghost"
                  size="sm"
                  onClick={onClose}
                  aria-label="Close"
                  className="absolute right-3 top-3 z-10 bg-bg/60 backdrop-blur-sm"
                >
                  <X size={16} />
                </IconButton>
              ) : (
                <header className="flex items-start gap-3 px-5 py-4">
                  {icon ? (
                    <div className="grid size-9 shrink-0 place-items-center rounded-control bg-surface-2 text-ink-2">
                      {icon}
                    </div>
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <h2 className="text-sm font-semibold text-ink">{title}</h2>
                    {description ? (
                      <p className="mt-0.5 text-[13px] text-ink-2">{description}</p>
                    ) : null}
                  </div>
                  {headerAccessory ? (
                    <div className="shrink-0 self-center">{headerAccessory}</div>
                  ) : null}
                  <IconButton
                    variant="ghost"
                    size="sm"
                    onClick={onClose}
                    aria-label="Close"
                    className="-mr-1.5 -mt-1"
                  >
                    <X size={16} />
                  </IconButton>
                </header>
              )}

              <div className={`min-h-0 flex-1 overflow-y-auto ${chromeless ? '' : 'px-5 py-5'}`}>
                {children}
              </div>

              {footer ? (
                <footer className="flex items-center justify-between gap-3 px-5 py-3">
                  {footer}
                </footer>
              ) : null}
            </motion.div>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  )
}

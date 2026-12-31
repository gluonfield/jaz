import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  consumeEscapeKey,
  createEscapeLayerID,
  isTopEscapeLayer,
  pushEscapeLayer,
} from '@/lib/dom/escapeLayers'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'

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
    // re-rendering Dialog. Start the next transition from the last painted size.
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

export type DialogProps = {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
  className?: string
}

export function Dialog({
  open,
  onClose,
  title,
  children,
  className = '',
  backdropClassName = 'bg-black/40 backdrop-blur-[2px]',
}: DialogProps & { backdropClassName?: string }) {
  const reduce = useReducedEffectsMotion()
  const panelRef = useRef<HTMLDivElement>(null)
  usePanelHeight(panelRef, open, reduce)
  const close = useEffectEvent(onClose)

  useEffect(() => {
    const panel = panelRef.current
    if (!open || !panel) return
    const layerID = createEscapeLayerID('modal')
    const unregisterLayer = pushEscapeLayer(layerID)
    const previouslyFocused = document.activeElement
    const visibleControls = (selector: string) =>
      [...panel.querySelectorAll<HTMLElement>(selector)].filter((element) =>
        !element.closest('[inert]') && element.getClientRects().length > 0,
      )
    const target = visibleControls('input:enabled, textarea:enabled, select:enabled')[0] ?? panel
    target.focus()

    const onKey = (event: KeyboardEvent) => {
      if (!isTopEscapeLayer(layerID)) return
      if (event.key === 'Escape') {
        // An open transient surface inside the panel (popover menu, mention
        // suggestions) owns Escape — it dismisses itself via its own listener,
        // and the modal only closes on the next press.
        if (panel.querySelector('[data-escape-surface]')) return
        consumeEscapeKey(event)
        close()
        return
      }
      if (event.key !== 'Tab') return
      const focusable = visibleControls(
        'a[href],button:enabled,input:enabled,textarea:enabled,select:enabled,[tabindex]',
      ).filter((element) => element.tabIndex >= 0)
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === first || active === panel || !panel.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      unregisterLayer()
      if (previouslyFocused instanceof HTMLElement) previouslyFocused.focus()
    }
  }, [open])

  return createPortal(
    <AnimatePresence>
      {open ? (
        <motion.div
          className={`fixed inset-0 z-modal overflow-y-auto ${backdropClassName}`}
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
              className={`relative outline-none ${className}`}
            >
              {children}
            </motion.div>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  )
}

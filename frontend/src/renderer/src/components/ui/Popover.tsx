import { Check, Search } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { type CSSProperties, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePanelHeight, verticalPlacement } from '@/lib/dom/placement'
import { layoutPoint, layoutRect, layoutViewport } from '@/lib/dom/zoom'
import { bindPopoverEvents } from './popoverEvents'

const GAP = 6

// no-drag keeps the panel clickable when it overlaps the titlebar drag region.
// The corners are the rows' pill radius plus the panel's padding.
const menuPanelClass =
  'min-w-[176px] rounded-[20px] bg-surface p-1.5 shadow-(--shadow-floating) [-webkit-app-region:no-drag]'

function sameRect(a: DOMRect | null, b: DOMRect): boolean {
  return a?.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height
}

// A floating menu anchored to its trigger, dismissed on outside-click/Escape.
// The panel is portaled and fixed-positioned to the trigger so it can't be
// clipped by a scroll/overflow ancestor (e.g. a modal body), and opens on the
// side `placement` asks for only while it fits there; the anchor carries
// `data-escape-surface` while open so a host modal lets Escape close the menu
// first instead of closing itself.
export function Popover({
  open,
  onClose,
  trigger,
  children,
  placement = 'above',
  align = 'start',
  followAnchor = false,
}: {
  open: boolean
  onClose: () => void
  trigger: ReactNode
  children: ReactNode
  placement?: 'above' | 'below'
  // 'end' anchors the panel to the trigger's right edge, for triggers near
  // the window's right side.
  align?: 'start' | 'end'
  followAnchor?: boolean
}) {
  const anchorRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const reducedMotion = useReducedMotion()
  const [rect, setRect] = useState<DOMRect | null>(null)
  const [menuWidth, setMenuWidth] = useState(0)
  const menuHeight = usePanelHeight(menuRef, open)
  const wasOpen = useRef(false)
  const updateRect = useCallback(() => {
    const next = anchorRef.current ? layoutRect(anchorRef.current) : null
    setRect((current) => {
      if (!next || sameRect(current, next)) return current
      return next
    })
  }, [])

  useLayoutEffect(() => {
    const shouldUpdate = open && (followAnchor || !wasOpen.current)
    wasOpen.current = open
    if (shouldUpdate) updateRect()
  })

  useLayoutEffect(() => {
    if (open && menuRef.current) setMenuWidth(menuRef.current.offsetWidth)
  }, [open, rect, children])

  useEffect(() => {
    if (!open) return
    return bindPopoverEvents({
      anchor: () => anchorRef.current,
      menu: () => menuRef.current,
      followAnchor,
      onAnchorMove: updateRect,
      onClose,
    })
  }, [followAnchor, onClose, open, updateRect])

  const placed = rect ? verticalPlacement(rect, menuHeight, placement, GAP) : undefined
  const slide = reducedMotion ? 0 : placed?.side === 'below' ? -4 : 4
  const scale = reducedMotion ? 1 : 0.97
  let style: CSSProperties = {}
  if (rect && placed) {
    const { side, ...edges } = placed
    const left = align === 'end' ? rect.right - menuWidth : rect.left
    style = {
      position: 'fixed',
      zIndex: 'calc(var(--z-modal) + 1)',
      transformOrigin: `${side === 'below' ? 'top' : 'bottom'} ${align === 'end' ? 'right' : 'left'}`,
      ...edges,
      overflowY: menuHeight > edges.maxHeight ? 'auto' : undefined,
      left: Math.max(8, Math.min(left, layoutViewport().width - menuWidth - 8)),
    }
  }

  return (
    <div ref={anchorRef} className="relative" data-escape-surface={open ? '' : undefined}>
      {trigger}
      {createPortal(
        <div inert={!open}>
          <AnimatePresence initial={false}>
            {open && rect ? (
              <motion.div
                ref={menuRef}
                data-escape-surface=""
                initial={{ opacity: 0, y: slide, scale }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: slide, scale }}
                transition={{ duration: 0.14, ease: [0.23, 1, 0.32, 1] }}
                style={style}
                className={menuPanelClass}
              >
                {children}
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>,
        document.body,
      )}
    </div>
  )
}

// Like Popover, but anchored to a point and kept inside the viewport, also as
// its content grows. The point is the menu's top left corner, or with `align`
// 'end' its top right. A press on `opener`, the control that opens the menu,
// is left for that control to answer.
export function ContextMenu({
  point,
  align = 'start',
  opener,
  onClose,
  children,
}: {
  point: { x: number; y: number }
  align?: 'start' | 'end'
  opener?: RefObject<Element | null>
  onClose: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const reducedMotion = useReducedMotion()
  // `inset` is how far the anchored edge sits from the viewport edge on its side.
  const [pos, setPos] = useState({ top: point.y, inset: point.x })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const fit = () => {
      const { width, height } = layoutRect(el)
      const vp = layoutViewport()
      const p = layoutPoint(point.x, point.y)
      const margin = 8
      const top = Math.max(margin, Math.min(p.y, vp.height - height - margin))
      const inset = Math.max(margin, Math.min(align === 'end' ? vp.width - p.x : p.x, vp.width - width - margin))
      setPos((pos) => (pos.top === top && pos.inset === inset ? pos : { top, inset }))
    }
    fit()
    const resized = new ResizeObserver(fit)
    resized.observe(el)
    return () => resized.disconnect()
  }, [point, align])

  useEffect(() => {
    const onOutside = (e: Event) => {
      const target = e.target as Node
      if (ref.current?.contains(target) || opener?.current?.contains(target)) return
      onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('touchstart', onOutside)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onOutside, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('touchstart', onOutside)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onOutside, true)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose, opener])

  return createPortal(
    <motion.div
      ref={ref}
      data-escape-surface=""
      initial={{ opacity: 0, scale: reducedMotion ? 1 : 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.12, ease: 'easeOut' }}
      style={{ position: 'fixed', top: pos.top, [align === 'end' ? 'right' : 'left']: pos.inset, zIndex: 'var(--z-modal)', transformOrigin: `top ${align === 'end' ? 'right' : 'left'}` }}
      className={menuPanelClass}
    >
      {children}
    </motion.div>,
    document.body,
  )
}

export function MenuRow({
  autoFocus,
  role,
  selected,
  active,
  disabled,
  trailing,
  large = false,
  onClick,
  children,
}: {
  autoFocus?: boolean
  role?: 'menuitem' | 'menuitemradio' | 'menuitemcheckbox'
  selected?: boolean
  // The row the keyboard is on, in a menu driven from somewhere else.
  active?: boolean
  disabled?: boolean
  trailing?: ReactNode
  // A taller row for menus whose rows lead with a mark, such as workspaces.
  large?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      autoFocus={autoFocus}
      role={role}
      aria-checked={role && role !== 'menuitem' ? Boolean(selected) : undefined}
      disabled={disabled}
      onClick={onClick}
      className={`flex w-full cursor-pointer items-center gap-2 text-left transition-colors duration-150 enabled:hover:bg-surface-2 enabled:hover:text-ink disabled:cursor-default disabled:opacity-50 ${
        selected ? 'text-ink' : 'text-ink-2'
      } ${active ? 'bg-surface-2' : ''} ${large ? 'h-10 rounded-[10px] px-2 text-[14px]' : 'h-7 rounded-full px-2.5 text-[13px]'}`}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {trailing}
      {selected ? <Check size={large ? 15 : 13} className="shrink-0 text-primary" /> : null}
    </button>
  )
}

// The search field at the top of a menu whose rows it narrows.
export function MenuSearch({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="mb-1 flex h-8 items-center gap-2 border-b border-border px-2.5 pb-1">
      <Search size={13} className="shrink-0 text-ink-3" />
      <input
        autoFocus
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={label}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-3"
      />
    </label>
  )
}

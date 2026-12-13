import { Gift } from 'lucide-react'
import { AnimatePresence, MotionConfig, motion, type Variants } from 'motion/react'
import { type CSSProperties, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { type SettingsSection, settingsReference } from '@/components/settings/sections'
import { tabClass, tabTip } from '@/components/sidebar/tabStyle'
import { Button } from '@/components/ui/Button'
import { menuPanelClass } from '@/components/ui/Popover'
import { bindPopoverEvents } from '@/components/ui/popoverEvents'
import { layoutRect, layoutViewport } from '@/lib/dom/zoom'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'
import { dismissNotes, notesUnseen } from '@/lib/whatsNew'

declare const __JAZ_RELEASE__: { version: string; notes: string[] }

const GAP = 10
const MARGIN = 8
// The icon arrives once the window has settled, and leaves after its panel has folded into it.
const ARRIVE = 1
const LEAVE = 0.2

// A workspace switch remounts the rail; the icon arrives once per window.
let arrived = false

// Beside the rail button, resting on the window's bottom margin, with the button's centre as the point it grows from.
function placeBeside(button: HTMLElement): CSSProperties {
  const rect = layoutRect(button)
  const drop = layoutViewport().height - MARGIN - rect.top - rect.height / 2
  return {
    left: rect.right + GAP,
    bottom: MARGIN,
    maxHeight: `calc(100% - ${2 * MARGIN}px)`,
    transformOrigin: `${-GAP - rect.width / 2}px calc(100% - ${drop}px)`,
  }
}

const icon: Variants = {
  hidden: { opacity: 0, scale: 0.3, y: 10, filter: 'blur(6px)' },
  shown: { opacity: 1, scale: 1, y: 0, filter: 'blur(0px)', transition: { type: 'spring', duration: 0.7, bounce: 0.5, delay: ARRIVE } },
  gone: {
    opacity: [1, 1, 0],
    scale: [1, 1.2, 0.2],
    rotate: [0, -10, 30],
    filter: 'blur(4px)',
    transition: { delay: LEAVE, duration: 0.4, times: [0, 0.35, 1], ease: 'easeInOut' },
  },
}
const glow: Variants = {
  hidden: { opacity: 0, scale: 0.4 },
  shown: { opacity: [0, 0.35, 0], scale: [0.4, 1.5], transition: { delay: ARRIVE, duration: 0.9, ease: 'easeOut' } },
  gone: { opacity: [0, 0.3, 0], scale: [0.6, 1.6], transition: { delay: LEAVE + 0.1, duration: 0.45, ease: 'easeOut' } },
}
const gift: Variants = {
  hidden: { rotate: 0 },
  shown: { rotate: [0, -16, 12, -7, 0], transition: { delay: ARRIVE + 0.3, duration: 0.7, ease: 'easeInOut' } },
}
const dot: Variants = {
  hidden: { scale: 0 },
  shown: { scale: 1, transition: { type: 'spring', duration: 0.5, bounce: 0.6, delay: ARRIVE + 0.45 } },
  gone: { scale: 0, transition: { duration: 0.15 } },
}
const ring: Variants = {
  hidden: { opacity: 0, scale: 1 },
  shown: { opacity: [0, 0.7, 0], scale: [1, 3.6], transition: { delay: ARRIVE + 0.6, duration: 0.9, times: [0, 0.1, 1], ease: 'easeOut', repeat: 1, repeatDelay: 0.3 } },
}
// The panel grows out of the icon and folds back into it.
const panel: Variants = {
  closed: { opacity: 0, scale: 0.35, filter: 'blur(8px)' },
  open: {
    opacity: 1,
    scale: 1,
    filter: 'blur(0px)',
    transition: { type: 'spring', duration: 0.5, bounce: 0.22, opacity: { duration: 0.18 }, delayChildren: 0.1, staggerChildren: 0.045 },
  },
  folded: {
    opacity: [1, 1, 0],
    scale: 0.2,
    filter: 'blur(6px)',
    transition: { duration: LEAVE + 0.12, times: [0, 0.5, 1], ease: 'easeInOut' },
  },
}
const line: Variants = {
  closed: { opacity: 0, y: 10, filter: 'blur(4px)' },
  open: { opacity: 1, y: 0, filter: 'blur(0px)', transition: { type: 'spring', duration: 0.45, bounce: 0 } },
}

// A note's text, with the Settings page it names as a link to that page.
function Note({ text, onOpenSettings }: { text: string; onOpenSettings: (section: SettingsSection) => void }) {
  const page = settingsReference(text)
  if (!page) return text
  return (
    <>
      {page.before}
      <button type="button" className="chat-prose-link font-medium" onClick={() => onOpenSettings(page.section)}>
        {page.name}
      </button>
      {page.after}
    </>
  )
}

// After an update, a rail icon that opens the release's notes until they are dismissed.
export function WhatsNew({ onOpenSettings }: { onOpenSettings: (section: SettingsSection) => void }) {
  const { version, notes } = __JAZ_RELEASE__
  const reduce = useReducedEffectsMotion()
  const [unseen, setUnseen] = useState(() => notesUnseen(localStorage, notes))
  const [place, setPlace] = useState<CSSProperties | null>(null)
  const open = place !== null
  const button = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDivElement>(null)

  useEffect(() => () => {
    arrived = true
  }, [])

  useEffect(() => {
    if (!open) return
    dialog.current?.focus()
    return bindPopoverEvents({
      anchor: () => button.current,
      menu: () => dialog.current,
      followAnchor: true,
      onAnchorMove: () => setPlace(button.current && placeBeside(button.current)),
      onClose: () => setPlace(null),
    })
  }, [open])

  const openSettings = (section: SettingsSection) => {
    setPlace(null)
    onOpenSettings(section)
  }
  const dismiss = () => {
    dismissNotes(localStorage, notes)
    setPlace(null)
    setUnseen(false)
  }

  return (
    <MotionConfig reducedMotion={reduce ? 'always' : 'never'}>
      <AnimatePresence>
        {unseen ? (
          <motion.div
            className="relative"
            initial={arrived ? false : 'hidden'}
            animate="shown"
            exit="gone"
          >
            <motion.span aria-hidden variants={glow} className="pointer-events-none absolute inset-0 rounded-full bg-[oklch(0.72_calc(0.04+0.12*var(--tint))_var(--hue))] blur-[6px]" />
            <motion.button
              ref={button}
              type="button"
              variants={icon}
              aria-label="What’s new"
              aria-haspopup="dialog"
              aria-expanded={open}
              {...(open ? null : tabTip('What’s new'))}
              onClick={(event) => setPlace(open ? null : placeBeside(event.currentTarget))}
              className={tabClass(open)}
            >
              <motion.span variants={gift} className="grid">
                <Gift aria-hidden />
              </motion.span>
              <motion.span aria-hidden variants={ring} className="absolute right-1 top-1 size-1.5 rounded-full border border-primary" />
              <motion.span aria-hidden variants={dot} className="absolute right-1 top-1 size-1.5 rounded-full bg-primary" />
            </motion.button>
          </motion.div>
        ) : null}
      </AnimatePresence>
      {createPortal(
        <AnimatePresence>
          {place ? (
            <motion.div
              ref={dialog}
              role="dialog"
              aria-label="What’s new"
              tabIndex={-1}
              data-escape-surface=""
              variants={panel}
              initial="closed"
              animate="open"
              exit="folded"
              style={place}
              className={`${menuPanelClass} fixed z-[calc(var(--z-modal)+1)] overflow-y-auto outline-none`}
            >
              <div className="w-[336px] px-2.5 pt-2.5 pb-1">
                <motion.p variants={line} className="text-[12px] leading-4 text-ink-3">Updated to {version}</motion.p>
                <motion.h2 variants={line} className="mt-0.5 text-[15px] font-semibold leading-5 text-ink">What’s new</motion.h2>
                <ul className="mt-3 flex flex-col gap-2.5 text-[13px] leading-[19px] text-ink">
                  {notes.map((note) => (
                    <motion.li key={note} variants={line} className="flex gap-2.5">
                      <span aria-hidden className="mt-[7.5px] size-1 shrink-0 rounded-full bg-ink-3" />
                      <span className="text-pretty">
                        <Note text={note} onOpenSettings={openSettings} />
                      </span>
                    </motion.li>
                  ))}
                </ul>
                <div className="mt-3.5 flex justify-end">
                  <Button size="sm" variant="soft" variants={line} onClick={dismiss}>
                    Dismiss
                  </Button>
                </div>
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>,
        document.body,
      )}
    </MotionConfig>
  )
}

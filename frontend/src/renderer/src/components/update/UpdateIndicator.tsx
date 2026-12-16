import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import type { UpdateStatus } from '@shared/update'
import { TAB_CLASS, tabTip } from '@/components/sidebar/tabStyle'
import { clientRuntime } from '@/lib/clientRuntime'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'

type VisibleStatus = Exclude<UpdateStatus, { state: 'idle' }>

// Glyphs drawn inside the ring, on the rail icons' 24-unit grid.
const DOWN = 'M12 8v8m-4-4 4 4 4-4'
const RESTART = 'M16.95 12a4.95 4.95 0 1 1-4.95-4.95c1.39 0 2.71.55 3.71 1.51l1.24 1.24m0-2.75v2.75h-2.75'
const ALERT = 'M12 8v4m0 4h.01'

// `arc` is how much of the ring is drawn, out of 100; a spinning arc has no known progress.
type Look = { label: string; detail?: string; glyph: string; arc: number; spin?: boolean; tone?: 'ready' | 'failed' }

function look(status: VisibleStatus): Look {
  const name = 'version' in status && status.version ? `Jaz ${status.version}` : 'the update'
  switch (status.state) {
    case 'checking':
      return { label: 'Checking for updates', glyph: DOWN, arc: 28, spin: true }
    case 'available':
      return { label: `Downloading ${name}`, glyph: DOWN, arc: 28, spin: true }
    case 'downloading': {
      const percent = Math.round(status.percent)
      return { label: `Downloading ${name} · ${percent}%`, glyph: DOWN, arc: percent }
    }
    case 'downloaded':
      return status.error
        ? { label: 'Restart failed', detail: `${status.error}\nClick to try again`, glyph: ALERT, arc: 100, tone: 'failed' }
        : { label: `Restart to install ${name}`, glyph: RESTART, arc: 100, tone: 'ready' }
    case 'installing':
      return { label: 'Restarting Jaz…', glyph: RESTART, arc: 28, spin: true, tone: 'ready' }
    case 'error':
      return { label: 'Update failed', detail: `${status.message}\nClick to dismiss`, glyph: ALERT, arc: 100, tone: 'failed' }
  }
}

// The update's progress as a rail icon above Settings: a ring that fills while
// Jaz downloads, then a restart arrow that installs the update when clicked.
export function UpdateIndicator() {
  const [status, setStatus] = useState<UpdateStatus>({ state: 'idle' })
  const [dismissed, setDismissed] = useState<UpdateStatus>()
  const reduce = useReducedEffectsMotion()

  useEffect(() => {
    if (!clientRuntime.getUpdateStatus || !clientRuntime.onUpdateStatus) return
    let mounted = true
    let received = false
    const dispose = clientRuntime.onUpdateStatus((next) => {
      received = true
      setStatus(next)
    })
    void clientRuntime.getUpdateStatus().then((next) => {
      if (mounted && !received) setStatus(next)
    })
    return () => {
      mounted = false
      dispose()
    }
  }, [])

  async function install(): Promise<void> {
    if (status.state !== 'downloaded' || !clientRuntime.installUpdate) return
    const ready = status
    setStatus({ state: 'installing', version: ready.version })
    try {
      const result = await clientRuntime.installUpdate()
      if (!result.ok) setStatus({ ...ready, error: result.error ?? 'Could not restart Jaz.' })
    } catch (err) {
      setStatus({ ...ready, error: err instanceof Error ? err.message : String(err) })
    }
  }

  if (!clientRuntime.capabilities.updates) return null
  const shown = status.state !== 'idle' && status !== dismissed ? status : null
  const view = shown ? look(shown) : null
  const action = shown?.state === 'downloaded' ? () => void install() : shown?.state === 'error' ? () => setDismissed(shown) : undefined
  const spin = !!view?.spin && !reduce
  const arc = view?.spin && reduce ? 0 : view?.arc ?? 0

  return (
    <MotionConfig reducedMotion={reduce ? 'always' : 'never'}>
      <AnimatePresence>
        {view ? (
          <motion.div
            initial={{ opacity: 0, scale: 0.5 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.5 }}
            transition={{ type: 'spring', duration: 0.45, bounce: 0.35 }}
          >
            <button
              type="button"
              aria-label={view.label}
              aria-disabled={!action}
              aria-busy={shown?.state === 'installing'}
              {...tabTip([view.label, view.detail].filter(Boolean).join('\n'))}
              onClick={action}
              className={`${TAB_CLASS} ${view.tone === 'failed' ? 'text-danger' : view.tone === 'ready' ? 'text-primary' : 'text-ink-2'} ${
                action ? 'hover:bg-list-hover' : ''
              }`}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <circle cx="12" cy="12" r="10" className="opacity-25" />
                <g transform="rotate(-90 12 12)">
                  <circle
                    cx="12"
                    cy="12"
                    r="10"
                    pathLength={100}
                    strokeDasharray="100"
                    strokeDashoffset={100 - arc}
                    className={`origin-center [transform-box:fill-box] ${view.tone === 'failed' ? 'stroke-danger' : 'stroke-primary'} ${arc ? '' : 'opacity-0'} ${
                      reduce ? '' : 'transition-[stroke-dashoffset,stroke,opacity] duration-500 ease-out'
                    } ${spin ? 'animate-spin' : ''}`}
                  />
                </g>
                <AnimatePresence initial={false}>
                  <motion.path
                    key={view.glyph}
                    d={view.glyph}
                    initial={{ opacity: 0, scale: 0.4 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.4 }}
                    transition={{ type: 'spring', duration: 0.4, bounce: 0.3 }}
                  />
                </AnimatePresence>
              </svg>
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </MotionConfig>
  )
}

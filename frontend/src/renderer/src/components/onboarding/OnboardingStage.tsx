import { LoaderCircle } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { type ReactNode, useRef } from 'react'
import { useHorizon } from '@/components/launch/Horizon'
import { Button } from '@/components/ui/Button'
import { STEPS, STEP_COPY, type SetupStep } from './OnboardingSteps'

// Setup is one card of one size, held by the launch stage's frame of light,
// which is lit as far round as setup has got. Only the header and body change
// with the step; a body taller than the card scrolls inside it.
export function OnboardingStage({ step, children, footer }: { step: SetupStep; children: ReactNode; footer: ReactNode }) {
  const card = useRef<HTMLDivElement>(null)
  const position = STEPS.indexOf(step) + 1
  useHorizon(card, position / STEPS.length)

  return (
    <div ref={card} className="flex h-full max-h-[440px] w-full max-w-[480px] flex-col overflow-hidden rounded-card bg-bg">
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={step}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15, ease: 'easeOut' }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <header className="flex items-start gap-3 px-5 pb-3 pt-5">
            <div className="min-w-0 flex-1">
              <h1 className="text-sm font-semibold text-ink">{STEP_COPY[step].title}</h1>
              <p className="mt-0.5 truncate text-[13px] text-ink-2">{STEP_COPY[step].subtitle}</p>
            </div>
            <p className="shrink-0 text-[12px] leading-5 tabular-nums text-ink-3">
              {position} of {STEPS.length}
            </p>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-1">{children}</div>
        </motion.div>
      </AnimatePresence>
      {footer}
    </div>
  )
}

// Back on the left from the second step on, the one primary action on the
// right: the same two anchors on every step.
export function OnboardingFooter({
  nextLabel,
  nextDisabled,
  busy,
  error,
  onBack,
  onNext,
}: {
  nextLabel: string
  nextDisabled: boolean
  busy: boolean
  error?: string
  onBack?: () => void
  onNext: () => void
}) {
  return (
    <footer className="shrink-0 px-5 pb-4 pt-3">
      {error ? <p role="alert" className="mb-2 text-pretty text-[12px] text-danger">{error}</p> : null}
      <div className="flex items-center justify-between">
        <Button variant="ghost" onClick={onBack} className={`-ml-3 ${onBack ? '' : 'invisible'}`}>
          Back
        </Button>
        <Button variant="primary" disabled={nextDisabled || busy} onClick={onNext}>
          {busy ? <LoaderCircle size={14} className="animate-spin" /> : null}
          {nextLabel}
        </Button>
      </div>
    </footer>
  )
}

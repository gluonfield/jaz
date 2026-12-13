import { LoaderCircle } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import type { ReactNode } from 'react'
import { SceneryArt } from '@/components/home/scenery/SceneryArt'
import { Button } from '@/components/ui/Button'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'
import { STEPS, STEP_TITLES, type SetupStep } from './OnboardingSteps'

// How far along the column a step's tick sits, from the window's left edge.
const along = (index: number) => `calc(50% - var(--column) / 2 + var(--column) * ${index / (STEPS.length - 1)})`

// Keep setup mounted under the launch animation so a failed launch
// returns to the same step. Without a passage, show a loader instead.
export function OnboardingStage({
  step,
  launching,
  covered,
  children,
  footer,
}: {
  step: SetupStep
  launching: boolean
  covered: boolean
  children: ReactNode
  footer: ReactNode
}) {
  const reduced = useReducedEffectsMotion()
  const scenery = step === 'scenery'
  const position = STEPS.indexOf(step)
  const cleared = launching && !covered
  return (
    <div className="app-chrome relative h-full [--column:min(520px,100%_-_40px)]">
      {cleared ? (
        <div
          role="status"
          aria-label="Launching"
          className="absolute inset-0 grid place-items-center text-ink-2 transition-opacity delay-150 duration-300 starting:opacity-0"
        >
          <LoaderCircle size={24} className="animate-spin" />
        </div>
      ) : null}
      <div
        inert={launching}
        className={`flex h-full flex-col transition-opacity duration-200 ${scenery ? 'pt-[52px]' : ''} ${cleared ? 'opacity-0' : ''}`}
      >
        <div className="relative mt-auto h-14 shrink-0">
          <div className="relative mx-auto h-full w-(--column) overflow-hidden">
            <motion.h1
              key={step}
              initial={reduced ? false : { y: '150%', opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              transition={{ duration: 0.5, ease: [0.3, 0.7, 0.2, 1] }}
              className="absolute bottom-[13px] left-0 text-[28px] font-semibold leading-none tracking-[-0.03em] text-ink"
            >
              {STEP_TITLES[step]}
            </motion.h1>
          </div>
          <div
            role="progressbar"
            aria-label="Setup"
            aria-valuemin={1}
            aria-valuemax={STEPS.length}
            aria-valuenow={position + 1}
            className="absolute inset-x-0 bottom-0 h-px bg-ink/[0.13]"
          >
            <span
              className="absolute bottom-0 left-0 h-0.5 bg-primary transition-[width] duration-[550ms] ease-[cubic-bezier(0.3,0.7,0.2,1)] dark:shadow-[0_0_12px_var(--color-primary)]"
              style={{ width: along(position) }}
            />
            {STEPS.map((name, index) => (
              <span
                key={name}
                className={`absolute top-1/2 size-[7px] -translate-1/2 rounded-full transition-colors duration-300 ${
                  index <= position ? 'bg-primary' : 'bg-[color-mix(in_oklab,var(--color-ink)_26%,var(--color-surface))]'
                }`}
                style={{ left: along(index) }}
              />
            ))}
          </div>
        </div>
        <div
          key={scenery ? 'scenery' : 'setup'}
          className={`overflow-y-auto ${scenery ? 'h-[232px] max-h-1/2 shrink-0 pt-6' : 'h-[324px] pt-12'}`}
        >
          <AnimatePresence mode="wait">
            <motion.div
              key={step}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15, ease: 'easeOut' }}
              className="mx-auto w-(--column)"
            >
              {children}
            </motion.div>
          </AnimatePresence>
        </div>
        <div className="mx-auto mb-auto w-(--column)">{footer}</div>
        {scenery && <SceneryArt />}
      </div>
    </div>
  )
}

// A step's quiet list: two columns of rows, a hairline above every row but
// the first two.
export const TWO_COLUMNS = 'grid grid-cols-2 items-start gap-x-9 *:border-t *:border-ink/10 [&>:nth-child(-n+2)]:border-t-0'

// Back on the left from the second step on, the one primary action on the
// right: the same two anchors on every step.
export function OnboardingFooter({
  nextLabel,
  nextDisabled,
  error,
  onBack,
  onNext,
}: {
  nextLabel: string
  nextDisabled: boolean
  error?: string
  onBack?: () => void
  onNext: () => void
}) {
  return (
    <footer className="pb-5 pt-4">
      {error ? <p role="alert" className="mb-2 text-pretty text-[12px] text-danger">{error}</p> : null}
      <div className="flex items-center justify-between">
        <Button variant="ghost" onClick={onBack} className={`-ml-3 ${onBack ? '' : 'invisible'}`}>
          Back
        </Button>
        <Button variant="primary" disabled={nextDisabled} onClick={onNext}>
          {nextLabel}
        </Button>
      </div>
    </footer>
  )
}

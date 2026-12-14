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
  const cleared = launching && !covered
  return (
    <div className="app-chrome h-full [container-type:size]">
      {cleared ? (
        <div
          role="status"
          aria-label="Launching"
          className="absolute inset-0 grid place-items-center text-ink-2 transition-opacity delay-150 duration-300 starting:opacity-0"
        >
          <LoaderCircle size={24} className="animate-spin" />
        </div>
      ) : null}
      <div inert={launching} className={`h-full transition-opacity duration-200 ${cleared ? 'opacity-0' : ''}`}>
        <SetupContent step={step} footer={footer}>
          {children}
        </SetupContent>
      </div>
    </div>
  )
}

function SetupContent({ step, children, footer }: { step: SetupStep; children: ReactNode; footer: ReactNode }) {
  const reduced = useReducedEffectsMotion()
  const position = STEPS.indexOf(step)
  return (
    <div className="flex h-full flex-col justify-center [--column:min(520px,100%_-_40px)]">
      <AnimatePresence initial={false}>
        {step === 'scenery' && (
          <motion.div
            className="absolute inset-0 -z-10 overflow-hidden bg-bg"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? 0 : 0.32, ease: 'easeOut' }}
          >
            <SceneryArt />
          </motion.div>
        )}
      </AnimatePresence>
      <div className="relative h-14 shrink-0">
        <div className="mx-auto flex h-full w-(--column) items-end justify-between gap-3 overflow-hidden pb-[13px]">
          <motion.h1
            key={step}
            initial={reduced ? false : { y: '150%', opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ duration: 0.5, ease: [0.3, 0.7, 0.2, 1] }}
            className="text-[clamp(18px,5cqw,28px)] font-semibold leading-none tracking-[-0.03em] text-ink"
          >
            {STEP_TITLES[step]}
          </motion.h1>
          <span className="shrink-0 text-[13px] tabular-nums text-ink-2">
            Step {position + 1} of {STEPS.length}
          </span>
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
            className={`absolute bottom-0 left-0 h-0.5 bg-primary ${reduced ? '' : 'transition-[width] duration-[550ms]'} ease-[cubic-bezier(0.3,0.7,0.2,1)] dark:shadow-[0_0_12px_var(--color-primary)]`}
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
      <div className="h-[324px] overflow-y-auto">
        <AnimatePresence mode="wait">
          <motion.div
            key={step}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? 0 : 0.15, ease: 'easeOut' }}
            className={`mx-auto w-(--column) ${step === 'scenery' ? 'pt-3' : 'pt-12'}`}
          >
            {children}
          </motion.div>
        </AnimatePresence>
      </div>
      <div className="mx-auto w-(--column) pb-5">{footer}</div>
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
    <footer className="pt-4">
      {error ? <p role="alert" className="mb-2 text-pretty text-[12px] text-danger">{error}</p> : null}
      <div className="flex items-center justify-between">
        <Button variant="ghost" onClick={onBack} className={`bg-surface ring-1 ring-border ${onBack ? '' : 'invisible'}`}>
          Back
        </Button>
        <Button variant="primary" disabled={nextDisabled} onClick={onNext}>
          {nextLabel}
        </Button>
      </div>
    </footer>
  )
}

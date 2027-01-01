import { LoaderCircle, Square, X } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import type { useDictation } from '@/lib/hooks/useDictation'
import { DictationWaveform } from '@/components/session/DictationWaveform'
import { SendButton } from '@/components/session/SendButton'

const labels = {
  starting: 'Starting dictation…',
  downloading: 'Downloading speech model…',
  recording: 'Listening…',
  transcribing: 'Transcribing…',
}

const EASE = [0.22, 1, 0.36, 1] as const

function splitWordReveal(previous: string, current: string): { settled: string; fresh: string } {
  if (!current) return { settled: '', fresh: '' }
  if (!previous) return { settled: '', fresh: current }
  const prevWords = previous.split(/\s+/)
  const currWords = current.split(/\s+/)
  let same = 0
  while (same < prevWords.length && same < currWords.length && prevWords[same] === currWords[same]) {
    same++
  }
  if (same === 0) return { settled: '', fresh: current }
  if (same >= currWords.length) return { settled: current, fresh: '' }
  return {
    settled: currWords.slice(0, same).join(' '),
    fresh: currWords.slice(same).join(' '),
  }
}

export function DictationControls({
  dictation,
  canSend,
  queue,
  size = 'md',
  surface = 'composer',
}: {
  dictation: ReturnType<typeof useDictation>
  canSend: boolean
  queue: boolean
  size?: 'md' | 'lg'
  surface?: 'composer' | 'launcher'
}) {
  const previewRef = useRef<HTMLDivElement>(null)
  const reducedMotion = useReducedMotion()
  const phase = dictation.phase
  const preview = dictation.partialText.trim()
  const [reveal, setReveal] = useState(() => ({ text: preview, settled: preview, fresh: '', seq: 0 }))
  if (reveal.text !== preview) {
    const next = splitWordReveal(reveal.text, preview)
    setReveal({ text: preview, settled: next.settled, fresh: next.fresh, seq: reveal.seq + 1 })
  }

  useEffect(() => {
    const el = previewRef.current
    if (el) {
      el.scrollTop = el.scrollHeight
    }
  }, [preview])

  if (!phase) {
    return null
  }
  const recording = phase === 'recording'
  const launcher = surface === 'launcher'
  // Match each host's resting height, button size, trailing gap, and text
  // metrics so entering/exiting dictation has zero height jump when empty.
  const buttonSize = launcher ? 'md' : size
  const rowHeight = launcher ? 'h-10' : size === 'lg' ? 'h-9' : 'h-8'
  const gap = launcher ? 'gap-1.5' : 'gap-1'
  const previewPadding = launcher ? 'px-1.5 pt-1.5 pb-0.5' : 'px-2 py-[5px]'
  const previewText = launcher
    ? 'min-h-[23px] max-h-[115px] text-[15.5px] leading-[23px] tracking-[-0.008em]'
    : 'max-h-[88px] text-sm leading-[22px]'
  const showPreview = launcher || Boolean(preview)

  return (
    <motion.div
      className={`flex min-h-0 flex-col ${gap}`}
      data-escape-surface
      initial={reducedMotion ? false : { opacity: 0, scale: 0.985 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={reducedMotion ? { duration: 0 } : { duration: 0.18, ease: EASE }}
    >
      {showPreview ? (
        <div className={previewPadding}>
          <div
            ref={previewRef}
            className={`min-h-0 overflow-y-auto break-words text-ink ${previewText}`}
            aria-live="polite"
          >
            {reveal.settled ? <span>{reveal.settled}</span> : null}
            {reveal.settled && reveal.fresh ? ' ' : null}
            {reveal.fresh ? (
              <span key={reveal.seq} className={reducedMotion ? undefined : 'dictation-word-reveal'}>
                {reveal.fresh}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
      <div className={`flex ${rowHeight} shrink-0 items-center gap-2`}>
        <IconButton
          size={buttonSize}
          className="relative after:absolute after:-inset-0.5"
          aria-label="Cancel dictation"
          aria-keyshortcuts="Escape"
          title="Cancel dictation"
          onClick={dictation.cancel}
        >
          <X size={16} />
        </IconButton>
        <div className="flex min-w-0 flex-1 items-center justify-center gap-2" role="status" aria-live="polite">
          <AnimatePresence mode="wait" initial={false}>
            {recording ? (
              <motion.div
                key="recording"
                className="flex min-w-0 flex-1 items-center gap-2"
                initial={reducedMotion ? false : { opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={reducedMotion ? undefined : { opacity: 0, scale: 0.98 }}
                transition={reducedMotion ? { duration: 0 } : { duration: 0.16, ease: EASE }}
              >
                <span className="sr-only">{labels[phase]}</span>
                <span
                  aria-hidden
                  className="size-1.5 shrink-0 rounded-full bg-primary dictation-dot-breathe"
                />
                <DictationWaveform level={dictation.level} />
              </motion.div>
            ) : (
              <motion.span
                key={phase}
                className="live-shimmer dictation-shimmer truncate text-sm font-medium"
                initial={reducedMotion ? false : { opacity: 0, y: 2 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reducedMotion ? undefined : { opacity: 0, y: -2 }}
                transition={reducedMotion ? { duration: 0 } : { duration: 0.16, ease: EASE }}
              >
                {labels[phase]}
              </motion.span>
            )}
          </AnimatePresence>
        </div>
        <div className={`flex shrink-0 items-center ${gap}`}>
          <IconButton
            size={buttonSize}
            className="relative bg-primary-soft text-primary hover:bg-primary-soft/80 disabled:bg-surface-2 disabled:text-ink-3 after:absolute after:-inset-0.5"
            disabled={!recording}
            aria-label="Finish dictation"
            title="Finish dictation"
            onClick={() => void dictation.stop()}
          >
            {recording ? <Square size={12} fill="currentColor" strokeWidth={0} /> : <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" />}
          </IconButton>
          <div className="relative flex shrink-0 items-center justify-center">
            {recording && canSend && !reducedMotion ? (
              <span
                aria-hidden
                className="pointer-events-none absolute inset-0 rounded-full bg-primary/35 dictation-pulse-ring"
              />
            ) : null}
            <SendButton
              size={buttonSize}
              label="Finish and send"
              shortcuts={false}
              disabled={!recording || !canSend}
              onSend={() => void dictation.stop('send')}
              onQueue={queue ? () => void dictation.stop('queue') : undefined}
            />
          </div>
        </div>
      </div>
    </motion.div>
  )
}

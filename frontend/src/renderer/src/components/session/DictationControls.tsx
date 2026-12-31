import { LoaderCircle, Square, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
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
  const phase = dictation.phase
  const preview = dictation.partialText.trim()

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
    <div className={`flex min-h-0 flex-col ${gap}`} data-escape-surface>
      {showPreview ? (
        <div className={previewPadding}>
          <div
            ref={previewRef}
            className={`min-h-0 overflow-y-auto break-words text-ink ${previewText}`}
            aria-live="polite"
          >
            {preview}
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
        <div className="flex min-w-0 flex-1 items-center justify-center" role="status" aria-live="polite">
          <span className={recording ? 'sr-only' : 'truncate text-sm text-ink-3'}>{labels[phase]}</span>
          {recording ? <DictationWaveform level={dictation.level} /> : null}
        </div>
        <div className={`flex shrink-0 items-center ${gap}`}>
          <IconButton
            size={buttonSize}
            className="relative bg-surface-2 after:absolute after:-inset-0.5"
            disabled={!recording}
            aria-label="Finish dictation"
            title="Finish dictation"
            onClick={() => void dictation.stop()}
          >
            {recording ? <Square size={12} fill="currentColor" strokeWidth={0} /> : <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" />}
          </IconButton>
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
  )
}

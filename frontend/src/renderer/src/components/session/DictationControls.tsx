import { LoaderCircle, Square, X } from 'lucide-react'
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
}: {
  dictation: ReturnType<typeof useDictation>
  canSend: boolean
  queue: boolean
}) {
  const phase = dictation.phase
  if (!phase) {
    return null
  }
  const recording = phase === 'recording'
  return (
    <div className="flex h-10 items-center gap-2 [&>button]:relative [&>button]:after:absolute [&>button]:after:-inset-0.5" data-escape-surface>
      <IconButton size="lg" aria-label="Cancel dictation" aria-keyshortcuts="Escape" title="Cancel dictation" onClick={dictation.cancel}>
        <X size={16} />
      </IconButton>
      <div className="flex min-w-0 flex-1 items-center justify-center" role="status" aria-live="polite">
        <span className={recording ? 'sr-only' : 'truncate text-sm text-ink-3'}>{labels[phase]}</span>
        {recording ? <DictationWaveform level={dictation.level} /> : null}
      </div>
      <IconButton size="lg" className="bg-surface-2" disabled={!recording} aria-label="Finish dictation" title="Finish dictation" onClick={() => void dictation.stop()}>
        {recording ? <Square size={12} fill="currentColor" strokeWidth={0} /> : <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" />}
      </IconButton>
      <SendButton
        size="lg"
        label="Finish and send"
        shortcuts={false}
        disabled={!recording || !canSend}
        onSend={() => void dictation.stop('send')}
        onQueue={recording && queue ? () => void dictation.stop('queue') : undefined}
      />
    </div>
  )
}

import type { ReactNode } from 'react'
import { CanvasDots } from '@/components/home/CanvasDots'
import { HomeStage } from '@/components/home/HomeStage'
import { ComposerCard } from '@/components/session/Composer'
import { FileDropScope } from '@/components/ui/FileDrop'
import type { SendMessageHandler } from '@/lib/sendMessage'

export function NewSessionHome({
  creating,
  disabled = false,
  placeholder,
  notice,
  goalAvailable = false,
  model,
  setup,
  banner,
  canvas = false,
  optionsSlot,
  draftStorageKey,
  fileRoot,
  onSend,
  onVoice,
}: {
  creating: boolean
  disabled?: boolean
  placeholder?: string
  notice?: ReactNode
  goalAvailable?: boolean
  /** the agent and model picker, beside send */
  model: ReactNode
  /** where the thread runs and what it is, on a row above the composer */
  setup?: ReactNode
  banner?: ReactNode
  /** a canvas thread is being set up: the page shows the canvas's dots */
  canvas?: boolean
  optionsSlot?: ReactNode
  draftStorageKey?: string
  /** directory the composer's @-mention file picker indexes ('' = workspace root) */
  fileRoot?: string
  onSend: SendMessageHandler
  onVoice?: () => void
}) {
  return (
    <FileDropScope className="isolate h-full">
      <CanvasDots on={canvas} />
      <HomeStage
        setup={
          banner || setup ? (
            <div>
              {banner}
              {setup ? <div inert={creating} className="flex items-center gap-0.5 px-1">{setup}</div> : null}
            </div>
          ) : null
        }
      >
        <ComposerCard
          streaming={creating}
          autoFocus={!disabled}
          placeholder={placeholder ?? 'Ask anything, or hand your assistant a task…'}
          planAvailable
          goalControlVisible
          goalAvailable={goalAvailable}
          disabled={creating || disabled}
          trailingSlot={model}
          size="lg"
          optionsSlot={optionsSlot}
          draftStorageKey={draftStorageKey}
          clearTiming="never"
          fileRoot={fileRoot}
          onSend={onSend}
          onVoice={onVoice}
        />
        {notice}
      </HomeStage>
    </FileDropScope>
  )
}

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
  leftSlot,
  shelf,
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
  leftSlot: ReactNode
  /** setup controls on a tab behind the composer's top edge */
  shelf?: ReactNode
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
    <FileDropScope className="relative isolate h-full">
      <CanvasDots on={canvas} />
      <HomeStage>
        <div>
          {banner}
          {shelf ? (
            <div className="mx-3 -mb-3 flex items-center gap-0.5 rounded-t-[18px] bg-surface-2/60 px-1.5 dark:bg-surface/60 pt-1.5 pb-[18px]">
              {shelf}
            </div>
          ) : null}
          <ComposerCard
            streaming={creating}
            autoFocus={!disabled}
            notice={notice}
            placeholder={placeholder ?? 'Ask anything, or hand your assistant a task…'}
            planAvailable
            goalControlVisible
            goalAvailable={goalAvailable}
            disabled={creating || disabled}
            leftSlot={leftSlot}
            optionsSlot={optionsSlot}
            draftStorageKey={draftStorageKey}
            clearTiming="never"
            fileRoot={fileRoot}
            onSend={onSend}
            onVoice={onVoice}
          />
        </div>
      </HomeStage>
    </FileDropScope>
  )
}

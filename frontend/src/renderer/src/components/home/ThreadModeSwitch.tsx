import { Map as AtlasIcon, MessageSquare } from 'lucide-react'
import type { CreateThread } from '@/lib/api/canonicalThreadTypes'
import { Segmented } from '@/components/ui/Segmented'

function DotsIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" aria-hidden>
      <path d="M5 5h.01M12 5h.01M19 5h.01M5 12h.01M12 12h.01M19 12h.01M5 19h.01M12 19h.01M19 19h.01" />
    </svg>
  )
}

export type ThreadMode = NonNullable<CreateThread['artifact_surface']>

export function ThreadModeSwitch({ mode, disabled, onChange }: { mode: ThreadMode; disabled?: boolean; onChange: (value: ThreadMode) => void }) {
  return (
    <Segmented
      layoutId="thread-mode"
      compact
      value={mode}
      disabled={disabled}
      onChange={onChange}
      options={[
        { value: 'chat', label: 'Chat', icon: <MessageSquare size={14} /> },
        { value: 'canvas', label: 'Canvas', icon: <DotsIcon /> },
        { value: 'atlas', label: 'Atlas', icon: <AtlasIcon size={14} /> },
      ]}
    />
  )
}

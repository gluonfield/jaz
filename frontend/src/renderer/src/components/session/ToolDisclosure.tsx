import type { DisplayToolCall } from './toolPresentation'
import { memo } from 'react'
import { ActivityBlock } from './ActivityBlock'
import type { ActivityEntry } from './timeline'

export const ToolDisclosure = memo(function ToolDisclosure({
  calls,
  active = false,
  reveal = false,
}: {
  calls: DisplayToolCall[]
  active?: boolean
  reveal?: boolean
}) {
  const entries: ActivityEntry[] = calls.map((call, index) => ({
    kind: 'tool',
    call,
    key: `tool-${call.id}-${index}`,
  }))
  return <ActivityBlock entries={entries} active={active} revealTools={reveal ? new Set(entries.map((entry) => entry.key)) : undefined} />
})

import { createContext, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { AssistantAction } from '@shared/assistant'
import { clientRuntime } from '@/lib/clientRuntime'
import { currentConnection } from '@/lib/connection'
import { getAssistantWakeMode } from '@/lib/assistant/settings'

export const AssistantActions = createContext({
  revision: 0,
  take: (): AssistantAction | null => null,
})

export function AssistantTriggers({ children }: { children: ReactNode }) {
  const pending = useRef<AssistantAction | null>(null)
  const [revision, setRevision] = useState(0)
  const take = useCallback(() => {
    const action = pending.current
    pending.current = null
    return action
  }, [])

  useEffect(() => {
    const assistant = clientRuntime.assistant
    if (!assistant) return
    return assistant.onTrigger((action) => {
      pending.current = action
      setRevision((value) => value + 1)
      if (currentConnection().status !== 'connected' &&
          (action.mode === 'voice' || (action.mode === 'default' && getAssistantWakeMode() === 'voice'))) {
        assistant.focusMain()
      }
    })
  }, [])

  return <AssistantActions.Provider value={{ revision, take }}>{children}</AssistantActions.Provider>
}

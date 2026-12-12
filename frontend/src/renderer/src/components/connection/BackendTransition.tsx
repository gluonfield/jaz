import { useEffect, useRef } from 'react'
import { crossLine, type Passage } from '@/components/launch/passage'
import { useBackendChange } from '@/lib/connection'
import { backendName, describeBackend } from '@/lib/connectionDisplay'

// A successful server change picks up from the chooser's jaz wordmark.
// Local appears first in that list, followed by the most recent servers.
export function BackendTransition() {
  const active = useRef<Passage | undefined>(undefined)
  useBackendChange((url) => {
    active.current?.cancel()
    const passage = crossLine({ kind: 'connect', name: backendName(url), distance: describeBackend(url).local ? -1 : 1 })
    active.current = passage
    void passage?.arrive().then(() => {
      if (active.current === passage) active.current = undefined
    })
  })
  useEffect(() => () => active.current?.cancel(), [])
  return null
}

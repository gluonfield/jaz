import { useCallback, useEffect, useRef, useState } from 'react'
import type { DictationAvailability, DictationPhase } from '@shared/dictation'

export type DictationSubmit = 'send' | 'queue'

export function useDictation({
  identity,
  disabled,
  onComplete,
}: {
  identity: string
  disabled: boolean
  onComplete: (text: string, submit?: DictationSubmit) => void
}) {
  const api = typeof window === 'undefined' ? undefined : window.jaz?.dictation
  const [availability, setAvailability] = useState<DictationAvailability>({ available: false, reason: '' })
  const [phase, setPhase] = useState<DictationPhase | null>(null)
  const [level, setLevel] = useState(0)
  const [error, setError] = useState('')
  const session = useRef<{ id: string; identity: string; submit?: DictationSubmit } | null>(null)
  const current = useRef({ identity, disabled, onComplete })
  current.current = { identity, disabled, onComplete }

  const cancel = useCallback(() => {
    const active = session.current
    session.current = null
    setPhase(null)
    if (active) {
      void api?.cancel(active.id).catch(() => {})
    }
  }, [api])

  useEffect(() => {
    if (!api) {
      return
    }
    let mounted = true
    void api.availability().then((value) => {
      if (mounted) {
        setAvailability(value)
      }
    }).catch(() => {
      if (mounted) {
        setAvailability({ available: false, reason: 'Native dictation is unavailable.' })
      }
    })
    const unsubscribe = api.onEvent((id, event) => {
      const active = session.current
      if (!active || active.id !== id || active.identity !== current.current.identity || current.current.disabled) {
        return
      }
      switch (event.type) {
        case 'status':
          setPhase(event.phase)
          break
        case 'level':
          setLevel(event.level)
          break
        case 'complete':
          session.current = null
          setPhase(null)
          if (event.text.trim()) {
            current.current.onComplete(event.text, active.submit)
          } else {
            setError('No speech was detected. Try again.')
          }
          break
        case 'error':
          session.current = null
          setPhase(null)
          setError(event.message)
          break
      }
    })
    return () => {
      mounted = false
      unsubscribe()
      const active = session.current
      session.current = null
      if (active) {
        void api.cancel(active.id).catch(() => {})
      }
    }
  }, [api])

  useEffect(() => {
    cancel()
    setError('')
  }, [identity, disabled, cancel])

  const start = async () => {
    if (!api || !availability.available || disabled || session.current) {
      return
    }
    const active = { id: crypto.randomUUID(), identity }
    session.current = active
    setPhase('starting')
    setLevel(0)
    setError('')
    try {
      await api.start(active.id)
    } catch (error) {
      if (session.current !== active) {
        return
      }
      session.current = null
      setPhase(null)
      setError(error instanceof Error ? error.message : 'Dictation could not start.')
    }
  }

  const stop = async (submit?: DictationSubmit) => {
    const active = session.current
    if (!active || !api || phase !== 'recording') {
      return
    }
    active.submit = submit
    setPhase('transcribing')
    try {
      await api.stop(active.id)
    } catch (error) {
      if (session.current !== active) {
        return
      }
      cancel()
      setError(error instanceof Error ? error.message : 'Dictation could not finish.')
    }
  }

  return { showButton: Boolean(api), availability, phase, level, error, start, stop, cancel, dismissError: () => setError('') }
}

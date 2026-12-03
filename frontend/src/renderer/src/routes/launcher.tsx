import { createFileRoute } from '@tanstack/react-router'
import { ArrowUp, AudioLines, LoaderCircle, Mic, X } from 'lucide-react'
import { type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { DictationControls } from '@/components/session/DictationControls'
import { AgentModelControls, useNewThreadControls, useNewThreadVoice } from '@/components/session/useNewThreadControls'
import { dataURLToFile } from '@/components/ui/fileTransfer'
import { IconButton } from '@/components/ui/IconButton'
import { IconSwap } from '@/components/ui/IconSwap'
import { submitNewSession, type OpeningAttempt } from '@/routes/-newSessionSubmission'
import { createSession } from '@/lib/api/sessions'
import { clientRuntime } from '@/lib/clientRuntime'
import { dictationText } from '@/lib/dictationText'
import { useDictation } from '@/lib/hooks/useDictation'

export const Route = createFileRoute('/launcher')({
  component: LauncherPage,
})

interface Shot {
  id: string
  dataUrl: string
}

interface Selection {
  x: number
  y: number
  w: number
  h: number
}

const DRAG_THRESHOLD = 6

function LauncherPage() {
  const controls = useNewThreadControls()
  const voiceAvailable = useNewThreadVoice()
  const [value, setValue] = useState('')
  const [shots, setShots] = useState<Shot[]>([])
  const [sending, setSending] = useState(false)
  const [capturing, setCapturing] = useState(false)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const dictation = useDictation({
    identity: 'launcher',
    disabled: sending,
    onComplete: (transcript, send) => {
      const start = inputRef.current?.selectionStart ?? value.length
      const end = inputRef.current?.selectionEnd ?? start
      const next = value.slice(0, start) + dictationText(value, start, end, transcript) + value.slice(end)
      setValue(next)
      if (send) submit(next)
    },
  })
  const { cancel: cancelDictation } = dictation

  const focusInput = () => inputRef.current?.focus()

  const reset = useCallback(() => {
    setValue('')
    setShots([])
    setSelection(null)
    setError('')
    cancelDictation()
  }, [cancelDictation])

  useLayoutEffect(() => {
    if (inputRef.current) autosize(inputRef.current)
  }, [value])

  // A dismissed launcher stops listening.
  useEffect(() => {
    const hidden = () => {
      if (document.hidden) cancelDictation()
    }
    document.addEventListener('visibilitychange', hidden)
    return () => document.removeEventListener('visibilitychange', hidden)
  }, [cancelDictation])

  const shown = useEffectEvent(() => {
    reset()
    focusInput()
  })
  useEffect(() => {
    focusInput()
    return clientRuntime.onLauncherShown?.(() => shown())
  }, [])

  const removeShot = (id: string) => setShots((prev) => prev.filter((shot) => shot.id !== id))

  const captureRect = async (rect: { x: number; y: number; width: number; height: number }) => {
    if (!clientRuntime.captureScreenRect) return
    setCapturing(true)
    setError('')
    try {
      const result = await clientRuntime.captureScreenRect(rect)
      if (result.denied) {
        setError('Allow Screen Recording for Jaz in System Settings, then reopen Jaz.')
        return
      }
      if (!result.ok || !result.data) {
        setError("Couldn't capture that region — make sure Screen Recording is allowed.")
        return
      }
      setShots((prev) => [...prev, { id: crypto.randomUUID(), dataUrl: `data:image/png;base64,${result.data}` }])
    } finally {
      setCapturing(false)
      focusInput()
    }
  }

  const onBackdropPointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0 || sending || capturing) return
    const sx = event.clientX
    const sy = event.clientY
    setSelection({ x: sx, y: sy, w: 0, h: 0 })
    const move = (e: PointerEvent) => {
      setSelection({
        x: Math.min(sx, e.clientX),
        y: Math.min(sy, e.clientY),
        w: Math.abs(e.clientX - sx),
        h: Math.abs(e.clientY - sy),
      })
    }
    const up = (e: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setSelection(null)
      const w = Math.abs(e.clientX - sx)
      const h = Math.abs(e.clientY - sy)
      if (w < DRAG_THRESHOLD || h < DRAG_THRESHOLD) {
        clientRuntime.hideLauncher?.()
        return
      }
      void captureRect({ x: Math.min(sx, e.clientX), y: Math.min(sy, e.clientY), width: w, height: h })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const openingAttempt = useRef<OpeningAttempt>(undefined)
  const launch = async (open: () => Promise<void>) => {
    if (sending) return
    if (!controls.runtimeAvailable) {
      setError('Connect an agent in Settings before starting a session.')
      return
    }
    if (controls.reasoningBlocked) {
      setError(controls.reasoningStatus === 'error'
        ? 'Model capabilities are unavailable. Try again in a moment.'
        : 'Model capabilities are still loading. Try again in a moment.')
      return
    }
    setSending(true)
    setError('')
    try {
      await open()
      clientRuntime.hideLauncher?.()
      reset()
    } catch (err) {
      setError(`Couldn't start a session: ${(err as Error).message}`)
    } finally {
      setSending(false)
    }
  }

  const submit = (draft = value) => {
    const text = draft.trim()
    if (!text) return
    void launch(async () => {
      const files = await Promise.all(shots.map((shot) => dataURLToFile(shot.dataUrl, 'screenshot.png')))
      await submitNewSession(controls.sessionConfig(text), text, { files }, ({ sessionId }) => {
        clientRuntime.openInMain?.(`/sessions/${sessionId}`)
      }, openingAttempt)
    })
  }

  const startVoice = () => void launch(async () => {
    const session = await createSession(controls.sessionConfig())
    clientRuntime.openInMain?.(`/sessions/${session.id}`, { startVoice: true })
  })

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      clientRuntime.hideLauncher?.()
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      if (dictation.phase) void dictation.stop()
      else submit()
    }
  }

  const typed = value.trim() !== ''
  const voice = voiceAvailable && !typed
  const shownError = error || dictation.error

  return (
    <div className="relative h-full w-full">
      <div className="absolute inset-0 cursor-crosshair" onPointerDown={onBackdropPointerDown} />
      {selection ? (
        <div
          className="pointer-events-none absolute rounded-[3px] border-2 border-primary bg-primary/10"
          style={{ left: selection.x, top: selection.y, width: selection.w, height: selection.h }}
        />
      ) : null}

      <div className="absolute bottom-[12%] left-1/2 w-[720px] max-w-[calc(100vw-2rem)] -translate-x-1/2">
        <div
          className="flex flex-col gap-1 rounded-[26px] bg-surface p-2 shadow-[var(--shadow-floating),0_24px_64px_-16px_rgb(0_0_0/0.35)]"
          onKeyDownCapture={(event) => {
            if (dictation.phase && event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              dictation.cancel()
            }
          }}
        >
          <div className="relative flex items-end gap-1">
            <textarea
              ref={inputRef}
              rows={1}
              value={value}
              readOnly={dictation.phase !== null}
              onChange={(event) => {
                setValue(event.target.value)
                setError('')
                dictation.dismissError()
              }}
              onKeyDown={onKeyDown}
              placeholder="What can I help you with today?"
              className="max-h-32 min-w-0 flex-1 resize-none bg-transparent py-2 pl-3 text-[15px] leading-6 text-ink placeholder:text-ink-3 focus:outline-none"
            />
            <div className="flex h-10 shrink-0 items-center gap-1" inert={dictation.phase !== null}>
              {dictation.showButton ? (
                <IconButton
                  size="lg"
                  aria-label="Dictate"
                  title={dictation.availability.available ? 'Dictate' : dictation.availability.reason || 'Checking dictation availability…'}
                  disabled={sending || !dictation.availability.available}
                  onClick={() => {
                    focusInput()
                    void dictation.start()
                  }}
                >
                  <Mic size={18} />
                </IconButton>
              ) : null}
              <IconButton
                variant="primary"
                size="lg"
                aria-label={voice ? 'Voice mode' : 'Send message'}
                aria-keyshortcuts={voice ? undefined : 'Enter'}
                title={voice ? 'Voice mode' : 'Send message'}
                disabled={sending || (!voice && !typed)}
                onClick={voice ? startVoice : () => submit()}
              >
                {sending ? (
                  <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" />
                ) : (
                  <IconSwap id={voice ? 'voice' : 'send'}>{voice ? <AudioLines size={18} /> : <ArrowUp size={18} />}</IconSwap>
                )}
              </IconButton>
            </div>
            {dictation.phase ? (
              <div className="absolute inset-0 flex flex-col justify-end bg-surface">
                <DictationControls dictation={dictation} canSend={!sending} queue={false} />
              </div>
            ) : null}
          </div>

          {shots.length > 0 ? (
            <div className="flex flex-wrap gap-2 px-3 py-1">
              {shots.map((shot) => (
                <div key={shot.id} className="relative">
                  <img
                    src={shot.dataUrl}
                    alt="Captured screenshot"
                    className="h-14 w-20 rounded-lg object-cover ring-1 ring-border/60"
                  />
                  <button
                    type="button"
                    aria-label="Remove screenshot"
                    onClick={() => removeShot(shot.id)}
                    className="absolute -top-1.5 -right-1.5 grid size-5 cursor-pointer place-items-center rounded-full bg-ink text-bg shadow-sm transition-colors hover:bg-ink/80"
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          {shownError ? (
            <p className="px-3 text-[13px] text-danger" role="alert">
              {shownError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-1.5">
            <AgentModelControls controls={controls} placement="above" disabled={sending} />
            <span className="ml-auto pr-2 text-[12px] text-ink-3">drag to screenshot · ↩ send · esc dismiss</span>
          </div>
        </div>
      </div>
    </div>
  )
}

function autosize(el: HTMLTextAreaElement): void {
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 128)}px`
}

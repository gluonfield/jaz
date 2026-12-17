import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ArrowUp, AudioLines, LoaderCircle, Mic, X } from 'lucide-react'
import { type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { LauncherTargets } from '@/components/launcher/LauncherTargets'
import { DictationControls } from '@/components/session/DictationControls'
import { AgentModelControls, useNewThreadControls, useNewThreadVoice } from '@/components/session/useNewThreadControls'
import { dataURLToFile } from '@/components/ui/fileTransfer'
import { IconButton } from '@/components/ui/IconButton'
import { IconSwap } from '@/components/ui/IconSwap'
import { submitNewSession, type OpeningAttempt } from '@/routes/-newSessionSubmission'
import { botsQuery } from '@/lib/api/bots'
import { createSession } from '@/lib/api/sessions'
import { useEffectsEnabled } from '@/lib/appearance'
import { clientRuntime } from '@/lib/clientRuntime'
import { dictationText } from '@/lib/dictationText'
import { useDictation } from '@/lib/hooks/useDictation'
import { appendSessionPrompt } from '@/lib/sessionPrompt'

export const Route = createFileRoute('/launcher')({
  component: LauncherPage,
})

interface Selection {
  x: number
  y: number
  w: number
  h: number
}

interface Capture {
  id: string
  src: string
  file: File
}

const DRAG_THRESHOLD = 6

function LauncherPage() {
  const controls = useNewThreadControls()
  const voiceAvailable = useNewThreadVoice()
  const effects = useEffectsEnabled()
  const bots = useQuery({ ...botsQuery, select: (list) => list.filter((bot) => bot.kind === 'bot') }).data ?? []
  const [targetId, setTargetId] = useState<string>()
  const target = bots.find((bot) => bot.id === targetId)
  const [value, setValue] = useState('')
  const [captures, setCaptures] = useState<Capture[]>([])
  const [sending, setSending] = useState(false)
  const [capturing, setCapturing] = useState(false)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [error, setError] = useState('')
  const cardRef = useRef<HTMLDivElement>(null)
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
    setTargetId(undefined)
    setCaptures([])
    setSelection(null)
    setError('')
    cancelDictation()
  }, [cancelDictation])

  useLayoutEffect(() => {
    if (inputRef.current) autosize(inputRef.current)
  }, [value])

  // The card's frosted glass is a native window under this one that follows
  // the card's box; with effects off the card is opaque and the glass hides.
  useLayoutEffect(() => {
    const card = cardRef.current!
    const report = () => {
      const { x, y, width, height } = card.getBoundingClientRect()
      clientRuntime.placeLauncherGlass?.(effects ? { x, y, width, height } : null)
    }
    const observer = new ResizeObserver(report)
    observer.observe(card)
    window.addEventListener('resize', report)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', report)
    }
  }, [effects])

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

  // Escape stops dictation, or else dismisses from any control; open menus
  // and dialogs take it first.
  const escape = useEffectEvent(() => {
    if (dictation.phase) dictation.cancel()
    else clientRuntime.hideLauncher?.()
  })
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') escape()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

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
      const src = `data:image/png;base64,${result.data}`
      const file = await dataURLToFile(src, 'screenshot.png')
      setCaptures((prev) => [...prev, { id: crypto.randomUUID(), src, file }])
    } finally {
      setCapturing(false)
      focusInput()
    }
  }

  const onBackdropPointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0 || sending || capturing) return
    const sx = event.clientX
    const sy = event.clientY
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
    if (!target && !controls.runtimeAvailable) {
      setError('Connect an agent in Settings before starting a session.')
      return
    }
    if (!target && controls.reasoningBlocked) {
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
      setError(`Couldn't ${target ? `reach ${target.name}` : 'start a session'}: ${(err as Error).message}`)
    } finally {
      setSending(false)
    }
  }

  const submit = (draft = value) => {
    const text = draft.trim()
    if (!text) return
    void launch(async () => {
      const files = captures.map((capture) => capture.file)
      if (target) {
        await appendSessionPrompt(target.id, text, { files })
        clientRuntime.openInMain?.(`/bots/${target.id}`)
        return
      }
      await submitNewSession(controls.sessionConfig(), text, { files }, ({ sessionId }) => {
        clientRuntime.openInMain?.(`/sessions/${sessionId}`)
      }, openingAttempt)
    })
  }

  const startVoice = () => void launch(async () => {
    if (target) {
      clientRuntime.openInMain?.(`/bots/${target.id}`, { startVoice: true })
      return
    }
    const session = await createSession(controls.sessionConfig())
    clientRuntime.openInMain?.(`/sessions/${session.id}`, { startVoice: true })
  })

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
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
          className="pointer-events-none absolute rounded-[2px] shadow-[0_0_0_1px_rgb(255_255_255/0.9),0_0_0_100vmax_rgb(0_0_0/0.22)] transition-shadow duration-150 ease-out starting:shadow-[0_0_0_1px_rgb(255_255_255/0),0_0_0_100vmax_rgb(0_0_0/0)]"
          style={{ left: selection.x, top: selection.y, width: selection.w, height: selection.h }}
        />
      ) : null}

      <div
        ref={cardRef}
        className={`absolute bottom-[12%] left-1/2 flex w-[560px] max-w-[calc(100vw-2rem)] -translate-x-1/2 cursor-text flex-col rounded-2xl p-3 ${effects ? '' : 'bg-surface shadow-[0_0_0_0.5px_rgb(0_0_0/0.12),0_24px_56px_-16px_rgb(0_0_0/0.34)]'}`}
        onClick={(event) => {
          // The model menu portals out of the card, but its clicks still bubble here.
          const target = event.target as Element
          if (event.currentTarget.contains(target) && !target.closest('button, textarea')) focusInput()
        }}
      >
        {captures.length ? (
          <div className="flex gap-2 px-0.5 pt-0.5 pb-2.5">
            {captures.map((capture) => (
              <figure key={capture.id} className="relative m-0 h-[62px] w-[88px]">
                <img src={capture.src} alt="Screenshot" className="size-full rounded-[9px] object-cover object-left-top shadow-[0_0_0_0.5px_rgb(0_0_0/0.14),0_2px_6px_rgb(0_0_0/0.14)]" />
                <button
                  type="button"
                  className="absolute -top-1.5 -right-1.5 grid size-[18px] place-items-center rounded-full bg-ink/80 text-bg ring-[1.5px] ring-bg transition-transform duration-150 after:absolute after:-inset-1.5 active:scale-[0.96]"
                  aria-label="Remove screenshot"
                  title="Remove screenshot"
                  onClick={() => setCaptures((prev) => prev.filter((item) => item.id !== capture.id))}
                >
                  <X size={10} strokeWidth={3} />
                </button>
              </figure>
            ))}
          </div>
        ) : null}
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
          placeholder="Ask anything, or drag to capture the screen"
          className="max-h-32 resize-none bg-transparent px-1.5 pt-1.5 pb-0.5 text-[15.5px] leading-[23px] tracking-[-0.008em] text-ink placeholder:text-ink-3 focus:outline-none"
        />
        {shownError ? (
          <p className="px-1.5 pt-1 text-[13px] text-danger" role="alert">
            {shownError}
          </p>
        ) : null}
        <div className="mt-1.5 flex h-10 items-center justify-between gap-2">
          {dictation.phase ? (
            <div className="min-w-0 flex-1">
              <DictationControls dictation={dictation} canSend={!sending} queue={false} />
            </div>
          ) : (
            <>
              <div className="flex min-w-0 items-center">
                {/* A bot brings its own model, so the model pill folds away. */}
                <div inert={Boolean(target)} className={`grid min-w-0 transition-[grid-template-columns,opacity] duration-200 ease-out ${target ? 'grid-cols-[0fr] opacity-0' : 'grid-cols-[1fr]'}`}>
                  <div className="flex min-w-0 items-center overflow-hidden [&_.model-picker]:h-[30px] [&_.model-picker]:bg-white/55 [&_.model-picker]:text-[13px] [&_.model-picker]:text-ink [&_.model-picker]:shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.06)] dark:[&_.model-picker]:bg-white/8 dark:[&_.model-picker]:shadow-[inset_0_0_0_0.5px_rgb(255_255_255/0.08)]">
                    <AgentModelControls controls={controls} placement="above" disabled={sending} />
                  </div>
                </div>
                <LauncherTargets
                  bots={bots}
                  target={target}
                  agent={controls.agentItems.find((item) => item.id === controls.runtime)?.logoAgent || controls.runtime}
                  onTarget={(bot) => setTargetId(bot?.id)}
                  onDone={focusInput}
                  disabled={sending}
                />
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {dictation.showButton ? (
                  <IconButton
                    className="relative after:absolute after:-inset-1"
                    aria-label="Dictate"
                    title={dictation.availability.available ? 'Dictate' : dictation.availability.reason || 'Checking dictation availability…'}
                    disabled={sending || !dictation.availability.available}
                    onClick={() => {
                      focusInput()
                      void dictation.start()
                    }}
                  >
                    <Mic size={16} />
                  </IconButton>
                ) : null}
                <IconButton
                  variant="primary"
                  className="relative after:absolute after:-inset-1"
                  aria-label={voice ? 'Voice mode' : 'Send message'}
                  aria-keyshortcuts={voice ? undefined : 'Enter'}
                  title={voice ? 'Voice mode' : 'Send message'}
                  disabled={sending || (!voice && !typed)}
                  onClick={voice ? startVoice : () => submit()}
                >
                  {sending ? (
                    <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" />
                  ) : (
                    <IconSwap id={voice ? 'voice' : 'send'}>{voice ? <AudioLines size={16} /> : <ArrowUp size={16} />}</IconSwap>
                  )}
                </IconButton>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function autosize(el: HTMLTextAreaElement): void {
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 128)}px`
}

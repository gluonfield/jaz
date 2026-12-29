import { X } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { openExternal } from '@/lib/clientRuntime'
import { googlePasskeyDestination } from '@shared/preview'

export function usePasskeyRecovery(webContentsId: number | null, url: string, title?: string, onHandoff?: () => void) {
  const origin = URL.parse(url)?.origin
  const [handoff, setHandoff] = useState<{ origin?: string; destination: string }>()
  const restart = handoff?.origin === origin ? handoff?.destination : undefined
  const [dismissed, setDismissed] = useState<string>()
  const pending = useRef(new Map<number, string>())
  const opened = useEffectEvent((destination: string) => {
    setHandoff({ origin, destination })
    onHandoff?.()
  })
  const active = Boolean(url)
  useEffect(() => {
    if (!active) return
    // The page can request credentials before DOM ready supplies the webview ID.
    if (webContentsId !== null) {
      const destination = pending.current.get(webContentsId)
      if (destination) opened(destination)
      pending.current.clear()
    }
    return window.jaz?.onBrowserPasskeyFallback?.((id, destination) => {
      if (webContentsId === null) pending.current.set(id, destination)
      else if (id === webContentsId) opened(destination)
    })
  }, [active, webContentsId])

  const google = googlePasskeyDestination(url, title)
  const open = google ? () => {
    openExternal(google)
    if (window.jaz?.browserProfiles) setHandoff({ origin, destination: google })
  } : undefined
  const offer = window.jaz?.browserPasskeyFallback && google && dismissed !== url
  const dismiss = () => {
    setHandoff(undefined)
    setDismissed(url)
  }
  return { restart, open, dismiss, offer: Boolean(offer) }
}

export function BrowserPasskeyNotice({ restart, onAction, onDismiss }: {
  restart?: string
  onAction: () => void
  onDismiss: () => void
}) {
  return (
    <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border bg-surface/80 px-3 py-2 text-[12px] text-ink-2">
      <span className="min-w-0 flex-[1_1_15rem] text-pretty [overflow-wrap:anywhere]">
        {restart
          ? `Finish signing in to ${new URL(restart).host} in Chrome, Edge or Firefox. Quit that browser, then import cookies from the same profile.`
          : 'Choose “Try another way” on Google to use a password or security key here. For a passkey, sign in with Chrome, Edge or Firefox, then return to Jaz.'}
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Button size="sm" variant="soft" onClick={onAction}>
          {restart ? 'Import cookies' : 'Open & Import Cookies'}
        </Button>
        <IconButton size="xs" aria-label="Dismiss passkey notice" title="Dismiss" onClick={onDismiss}>
          <X size={13} />
        </IconButton>
      </div>
    </div>
  )
}

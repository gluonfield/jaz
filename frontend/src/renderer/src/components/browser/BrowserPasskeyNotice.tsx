import { X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { isMacDesktop, openExternal } from '@/lib/clientRuntime'
import { googlePasskeyDestination } from '@shared/preview'

export function usePasskeyRecovery(url: string, title?: string) {
  const origin = URL.parse(url)?.origin
  const [pending, setPending] = useState<{ origin: string; destination: string }>()
  const [dismissed, setDismissed] = useState<string>()
  const restart = pending && pending.origin === origin ? pending.destination : undefined
  const handoff = (destination: string) => {
    if (origin) setPending({ origin, destination })
  }
  const google = googlePasskeyDestination(url, title)
  const open = google ? () => {
    openExternal(google)
    if (window.jaz?.browserProfiles) handoff(google)
  } : undefined
  const offer = window.jaz?.browserPasskeyFallback && google && dismissed !== url
  const dismiss = () => {
    setPending(undefined)
    setDismissed(url)
  }
  return { restart, handoff, open, dismiss, offer: Boolean(offer) }
}

export function BrowserPasskeyNotice({ restart, onAction, onDismiss }: {
  restart?: string
  onAction: () => void
  onDismiss: () => void
}) {
  const browsers = isMacDesktop ? 'Chrome, Edge or Firefox' : 'Firefox'
  return (
    <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border bg-surface/80 px-3 py-2 text-[12px] text-ink-2">
      <span className="min-w-0 flex-[1_1_15rem] text-pretty [overflow-wrap:anywhere]">
        {restart
          ? `Finish signing in to ${new URL(restart).host} in ${browsers}. Quit that browser, then import cookies from the same profile.`
          : `Choose “Try another way” on Google to use a password or security key here. For a passkey, sign in with ${browsers}, then return to Jaz.`}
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

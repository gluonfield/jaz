import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { openExternal } from '@/lib/clientRuntime'
import { googlePasskeyDestination } from '@shared/preview'

export function BrowserPasskeyNotice({
  webContentsId,
  url,
  title,
  onOpenImport,
}: {
  webContentsId: number | null
  url: string
  title?: string
  onOpenImport: () => void
}) {
  const [visible, setVisible] = useState<boolean>()
  const pendingIds = useRef(new Set<number>())
  useEffect(() => {
    // A page can request credentials before the webview reports its ID at DOM ready.
    const pending = pendingIds.current
    if (webContentsId !== null) {
      if (pending.has(webContentsId)) setVisible(true)
      pending.clear()
    }
    return window.jaz?.onBrowserPasskeyFallback((id) => {
      if (webContentsId === null) pending.add(id)
      else if (id === webContentsId) setVisible(true)
    })
  }, [webContentsId])

  const googleDestination = window.jaz?.browserPasskeyFallback && googlePasskeyDestination(url, title)
  if (!(visible ?? googleDestination)) return null
  return (
    <div role="status" className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border bg-surface/80 px-3 py-1.5 text-[12px] text-ink-2">
      <span className="min-w-0 flex-1">
        {googleDestination
          ? 'Use a security key here, or sign in with Touch ID in your browser and import cookies.'
          : 'After signing in, import cookies from Chrome, Edge or Firefox and reload the site.'}
      </span>
      <div className="flex shrink-0 items-center gap-1.5">
        {window.jaz?.browserProfiles ? (
          <Button size="sm" variant="secondary" className="h-6 px-2" onClick={onOpenImport}>
            Import cookies
          </Button>
        ) : null}
        {googleDestination ? (
          <Button size="sm" variant="secondary" className="h-6 px-2" onClick={() => openExternal(googleDestination)}>
            Open Google sign-in in browser
          </Button>
        ) : null}
        <IconButton
          size="2xs"
          aria-label="Dismiss passkey notice"
          title="Dismiss"
          onClick={() => setVisible(false)}
        >
          <X size={12} />
        </IconButton>
      </div>
    </div>
  )
}

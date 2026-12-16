import { X } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { openExternal } from '@/lib/clientRuntime'
import { googlePasskeyDestination } from '@shared/preview'

function pageKey(url: string): string {
  const page = URL.parse(url)
  return page ? page.origin + page.pathname : url
}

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
  const currentKey = url ? pageKey(url) : ''
  const [notice, setNotice] = useState<{ key: string; dismissed: boolean } | null>(null)
  const pendingIds = useRef(new Set<number>())

  const handleFallback = useEffectEvent((id: number) => {
    if (webContentsId === null) {
      pendingIds.current.add(id)
      return
    }
    if (webContentsId === id && currentKey) {
      setNotice({ key: currentKey, dismissed: false })
    }
  })

  useEffect(() => {
    const onFallback = window.jaz?.onBrowserPasskeyFallback
    if (!onFallback) {
      return
    }
    return onFallback(handleFallback)
  }, [])

  useEffect(() => {
    if (webContentsId === null) {
      return
    }
    const matched = pendingIds.current.has(webContentsId)
    pendingIds.current.clear()
    if (matched && currentKey) {
      setNotice({ key: currentKey, dismissed: false })
    }
  }, [webContentsId, currentKey])

  useEffect(() => {
    setNotice((prev) => (prev?.key === currentKey ? prev : null))
  }, [currentKey])

  if (!url) {
    return null
  }
  const googleDestination = googlePasskeyDestination(url, title)
  const active = notice?.key === currentKey ? !notice.dismissed : Boolean(googleDestination)
  if (!active) {
    return null
  }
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
          onClick={() => setNotice({ key: currentKey, dismissed: true })}
        >
          <X size={12} />
        </IconButton>
      </div>
    </div>
  )
}

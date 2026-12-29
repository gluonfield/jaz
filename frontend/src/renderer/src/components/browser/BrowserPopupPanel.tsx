import { ArrowLeft, ArrowRight, Globe, RotateCw, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { BrowserPasskeyNotice } from '@/components/browser/BrowserPasskeyNotice'
import { SidePanelShell } from '@/components/session/SidePanelShell'
import { IconButton } from '@/components/ui/IconButton'
import { modalDialogOpen } from '@/lib/dom/modal'
import type { BrowserPopup } from '@shared/browserPopup'

export function BrowserPopupPanel({ popup, visible, onClose }: {
  popup: BrowserPopup
  visible: boolean
  onClose: () => void
}) {
  const [dismissed, setDismissed] = useState(false)
  const slot = useRef<HTMLDivElement>(null)
  const { id, origin, canGoBack, canGoForward } = popup
  const api = window.jaz!.browserPopups
  useLayoutEffect(() => {
    const element = slot.current
    if (!visible || !element) return
    // Native children paint above the DOM. Track the moving panel anchor and
    // withdraw the view when another Jaz surface covers the slot.
    let frame: number
    let previous = ''
    const place = () => {
      const { x, y, width, height, right, bottom } = element.getBoundingClientRect()
      const shown = width > 0 && height > 0 && !modalDialogOpen() &&
        document.elementFromPoint(x + width / 2, y + height / 2) === element &&
        !Array.from(document.querySelectorAll('body > [data-escape-surface], body > div > [data-escape-surface]')).some((menu) => {
          const rect = menu.getBoundingClientRect()
          return rect.right > x && rect.bottom > y && rect.left < right && rect.top < bottom
        })
      const position = shown ? [x, y, width, height, window.devicePixelRatio].join() : ''
      if (position !== previous) {
        previous = position
        api.command(id, shown ? { x, y, width, height } : null)
      }
      frame = requestAnimationFrame(place)
    }
    place()
    return () => {
      cancelAnimationFrame(frame)
      api.command(id, null)
    }
  }, [api, id, visible])
  return (
    <SidePanelShell className={visible ? 'pointer-events-auto' : 'pointer-events-none'}>
      <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-border px-1.5">
        <IconButton size="sm" aria-label="Back" disabled={!canGoBack} onClick={() => api.command(id, 'back')}><ArrowLeft size={14} /></IconButton>
        <IconButton size="sm" aria-label="Forward" disabled={!canGoForward} onClick={() => api.command(id, 'forward')}><ArrowRight size={14} /></IconButton>
        <IconButton size="sm" aria-label="Reload" onClick={() => api.command(id, 'reload')}><RotateCw size={14} /></IconButton>
        <div className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-bg/60 px-2 ring-1 ring-border/70">
          <Globe size={13} className="shrink-0 text-ink-3" aria-hidden />
          <span dir="ltr" className="min-w-0 overflow-x-auto whitespace-nowrap font-mono text-[12px] text-ink [scrollbar-width:none]">{origin}</span>
        </div>
        <IconButton size="sm" aria-label="Close popup" title="Close popup" onClick={onClose}><X size={14} /></IconButton>
      </div>
      {popup.googleChallenge && window.jaz?.browserPasskeyFallback && !dismissed ? (
        <BrowserPasskeyNotice onAction={() => api.command(id, 'passkey')} onDismiss={() => setDismissed(true)} />
      ) : null}
      <div ref={slot} data-browser-popup={id} className="min-h-0 flex-1 bg-bg" />
    </SidePanelShell>
  )
}

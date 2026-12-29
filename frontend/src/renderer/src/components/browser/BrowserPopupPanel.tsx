import { ArrowLeft, ArrowRight, Globe, RotateCw, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { BrowserPasskeyNotice } from '@/components/browser/BrowserPasskeyNotice'
import { SidePanelShell } from '@/components/session/SidePanelShell'
import { IconButton } from '@/components/ui/IconButton'
import { modalDialogOpen } from '@/lib/dom/modal'
import type { BrowserPopup } from '@shared/browserPages'

function covered(element: HTMLElement, rect: DOMRect) {
  const { x, y, width, height, right, bottom } = rect
  if (!width || !height || modalDialogOpen()) return true
  if (document.elementFromPoint(x + width / 2, y + height / 2) !== element) return true
  for (const menu of document.querySelectorAll('[data-escape-surface]')) {
    const bounds = menu.getBoundingClientRect()
    if (bounds.right > x && bounds.bottom > y && bounds.left < right && bounds.top < bottom) return true
  }
  return false
}

export function BrowserPopupPanel({ popup }: { popup: BrowserPopup & { id: number } }) {
  const [dismissed, setDismissed] = useState(false)
  const slot = useRef<HTMLDivElement>(null)
  const { id, origin, canGoBack, canGoForward } = popup
  const api = window.jaz!.browserPages
  useLayoutEffect(() => {
    const element = slot.current
    if (!element) return
    // Native children paint above the DOM. Track the moving panel anchor and
    // withdraw the view when another Jaz surface covers the slot.
    let frame: number
    let previous = ''
    let measured = ''
    const overlays = new MutationObserver(() => { measured = '' })
    overlays.observe(document.body, { subtree: true, childList: true, attributeFilter: ['aria-modal', 'role', 'data-escape-surface'] })
    const place = () => {
      frame = requestAnimationFrame(place)
      const rect = element.getBoundingClientRect()
      const { x, y, width, height } = rect
      const position = [x, y, width, height, window.devicePixelRatio].join()
      if (position === measured) return
      measured = position
      const next = covered(element, rect) ? '' : position
      if (next === previous) return
      previous = next
      api.command(id, next ? { x, y, width, height } : 'hide')
    }
    place()
    return () => {
      overlays.disconnect()
      cancelAnimationFrame(frame)
      api.command(id, 'hide')
    }
  }, [api, id])
  return (
    <SidePanelShell className="pointer-events-auto">
      <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-border px-1.5">
        <IconButton size="sm" aria-label="Back" disabled={!canGoBack} onClick={() => api.command(id, 'back')}><ArrowLeft size={14} /></IconButton>
        <IconButton size="sm" aria-label="Forward" disabled={!canGoForward} onClick={() => api.command(id, 'forward')}><ArrowRight size={14} /></IconButton>
        <IconButton size="sm" aria-label="Reload" onClick={() => api.command(id, 'reload')}><RotateCw size={14} /></IconButton>
        <div className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-bg/60 px-2 ring-1 ring-border/70">
          <Globe size={13} className="shrink-0 text-ink-3" aria-hidden />
          <span dir="ltr" className="min-w-0 overflow-x-auto whitespace-nowrap font-mono text-[12px] text-ink [scrollbar-width:none]">{origin}</span>
        </div>
        <IconButton size="sm" aria-label="Close popup" title="Close popup" onClick={() => api.command(id, 'close')}><X size={14} /></IconButton>
      </div>
      {popup.googleChallenge && window.jaz?.browserPasskeyFallback && !dismissed ? (
        <BrowserPasskeyNotice onAction={() => api.command(id, 'passkey')} onDismiss={() => setDismissed(true)} />
      ) : null}
      <div ref={slot} data-browser-popup={id} className="min-h-0 flex-1 bg-bg" />
    </SidePanelShell>
  )
}

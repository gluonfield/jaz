import { Maximize2, Minimize2 } from 'lucide-react'
import { type ReactNode, useCallback, useRef, useState } from 'react'
import { HorizontalResizeHandle } from '@/components/ui/HorizontalResizeHandle'
import { IconButton } from '@/components/ui/IconButton'
import { IconSwap } from '@/components/ui/IconSwap'
import { modalDialogOpen } from '@/lib/dom/modal'
import { useWindowEvent } from '@/lib/hooks/useWindowEvent'

const CHAT_PREF_KEY = 'jaz.canvasChat'
const CHAT_WIDTH_KEY = 'jaz.canvasChatWidth'

// A board thread can hide its chat, leaving only the composer over a
// full-width board. The choice holds across boards, like the
// sidebar's, but the chat comes back while the agent waits on the user.
export function useBoardChat(enabled: boolean, waiting: boolean, isMobile: boolean, setDockHeight: (height: number) => void) {
  const [open, setOpen] = useState(() => localStorage.getItem(CHAT_PREF_KEY) !== 'hidden')
  const [preferredWidth, setPreferredWidth] = useState(() => {
    const saved = Number(localStorage.getItem(CHAT_WIDTH_KEY))
    return Number.isFinite(saved) && saved > 0 ? saved : 360
  })
  const [containerWidth, setContainerWidth] = useState<number>()
  const [resizing, setResizing] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const containerRef = useCallback((element: HTMLDivElement | null) => {
    container.current = element
    if (!element) {
      return
    }
    const observer = new ResizeObserver(([entry]) => setContainerWidth(Math.round(entry.contentRect.width)))
    observer.observe(element)
    return () => {
      container.current = null
      observer.disconnect()
    }
  }, [])
  const minWidth = Math.min(280, containerWidth ?? 280)
  const maxWidth = Math.max(minWidth, Math.min(720, (containerWidth ?? 960) - 240))
  const width = isMobile ? Math.min(360, containerWidth ?? 360) : Math.min(maxWidth, Math.max(minWidth, preferredWidth))
  const resize = useCallback((next: number) => {
    setPreferredWidth(next)
    localStorage.setItem(CHAT_WIDTH_KEY, String(next))
  }, [])
  const shown = !enabled || open || waiting
  const measureDock = useCallback((height: number) => {
    setDockHeight(height)
    container.current?.style.setProperty('--dock', shown ? '0px' : `${height}px`)
  }, [setDockHeight, shown])
  const toggle = useCallback(() => {
    localStorage.setItem(CHAT_PREF_KEY, shown ? 'hidden' : 'open')
    setOpen(!shown)
  }, [shown])
  useWindowEvent('keydown', (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.code !== 'Backslash' || event.defaultPrevented || modalDialogOpen()) return
    event.preventDefault()
    toggle()
  }, enabled)
  return { shown, toggle, width, minWidth, maxWidth, resize, resizing, setResizing, containerRef, measureDock, isMobile }
}

type BoardChat = ReturnType<typeof useBoardChat>

export function ChatColumn({ chat, floatingClass, children }: { chat?: BoardChat; floatingClass?: string; children: ReactNode }) {
  if (!chat) return <div className="relative h-full min-w-0 flex-1">{children}</div>
  const floating = !chat.shown && floatingClass
  return (
    <div
      style={floating ? undefined : { width: chat.width }}
      className={`canvas-chat-card absolute bottom-2 left-2 top-[calc(var(--titlebar-height,0px)+0.5rem)] z-10 min-w-0 ${chat.shown ? 'shown' : 'pointer-events-none'} ${floating || ''}`}
    >
      {chat.shown && !chat.isMobile && (
        <HorizontalResizeHandle
          label="Resize board chat"
          side="right"
          width={chat.width}
          minWidth={chat.minWidth}
          maxWidth={chat.maxWidth}
          disabled={false}
          onResizeStart={() => chat.setResizing(true)}
          onResize={chat.resize}
          onResizeEnd={() => chat.setResizing(false)}
        />
      )}
      {children}
    </div>
  )
}

export function BoardChatToggle({ chat }: { chat: BoardChat }) {
  const label = chat.shown ? 'Hide chat' : 'Show chat'
  return (
    <IconButton variant="ghost" size="md" aria-label={label} aria-keyshortcuts={'Meta+\\'} title={label} onClick={chat.toggle}>
      <IconSwap id={label}>{chat.shown ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</IconSwap>
    </IconButton>
  )
}

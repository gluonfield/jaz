import { useEffect, useMemo, useRef, useState } from 'react'
import { buildAppSandboxDocument } from '@/lib/appBridge'
import { useArtifactThemeCSS } from '@/lib/hooks/useArtifactThemeCSS'
import { isWebLink } from '@/lib/publicShare'

const MIN_HEIGHT = 180

interface FrameMessage {
  type?: string
  height?: number
  href?: string
  id?: string
}

// HTML from a public link, run where it reaches nothing of Jaz: an opaque
// origin, with the theme and sizing every artifact is written against. The
// frame may report its height and ask to open a web link. Storage, AI, tool
// and desktop calls are refused, so an app that uses them keeps running.
export function PublicFrame({ title, code, fill = false }: { title: string; code: string; fill?: boolean }) {
  const theme = useArtifactThemeCSS()
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(280)
  const doc = useMemo(() => buildAppSandboxDocument(title, code, theme, [], []), [title, code, theme])

  useEffect(() => {
    const onMessage = (event: MessageEvent<FrameMessage | null>) => {
      const source = frame.current?.contentWindow
      if (!source || event.source !== source) return
      const message = event.data
      if (message?.type === 'jaz:artifact-height' && Number.isFinite(message.height)) {
        setHeight(Math.max(MIN_HEIGHT, Math.ceil(message.height!)))
      }
      if (message?.type === 'jaz:artifact-link' && isWebLink(message.href)) {
        window.open(message.href, '_blank', 'noopener,noreferrer')
      }
      if (message?.type === 'jaz:app-bridge-request') {
        source.postMessage({ type: 'jaz:app-bridge-response', id: message.id, error: 'Not available in a shared view' }, '*')
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  return (
    <iframe
      ref={frame}
      title={title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={doc}
      style={fill ? undefined : { height }}
      className={`block w-full border-0 bg-transparent ${fill ? 'h-full' : ''}`}
    />
  )
}

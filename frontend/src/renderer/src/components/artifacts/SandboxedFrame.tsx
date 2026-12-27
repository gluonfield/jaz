import { createContext, useContext, useEffect, useEffectEvent, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { artifactErrorForDisplay, canOpenFrameLink, isWebLink } from '@/lib/artifacts'

// Create the URL in the opaque origin so the page never has a URL on the app's origin.
const loader = `<!doctype html><meta name="referrer" content="no-referrer"><script>
  addEventListener('message', ({ source, data }) => {
    if (source === parent && data instanceof Blob) location.replace(URL.createObjectURL(data))
  })
</script>`

export interface ArtifactMessage {
  type?: string
  height?: number
  message?: string
  text?: string
  files?: unknown[]
  href?: string
  name?: string
  title?: string
  state?: unknown
  id?: string
  path?: string
  wheel?: unknown
  data?: unknown
}

export const FrameBridge = createContext<{
  hostScript: string
  receive: (frame: HTMLIFrameElement, message: ArtifactMessage) => void
} | undefined>(undefined)

export function SandboxedFrame({ document, ref, onLoad, onOpenLink, onMessage, onError, ...props }: {
  document: string | Blob
  ref?: RefObject<HTMLIFrameElement | null>
  title: string
  style?: CSSProperties
  className: string
  onLoad?: () => void
  onOpenLink?: (href: string) => boolean
  onMessage?: (message: ArtifactMessage) => void
  onError?: (error: string) => void
}) {
  const bridge = useContext(FrameBridge)
  const ownRef = useRef<HTMLIFrameElement>(null)
  const frame = ref ?? ownRef
  const sent = useRef(-1)
  // Never inherit focus, queued messages or the loader of the previous document.
  const [current, setCurrent] = useState({ document, revision: 0, error: '' })
  if (current.document !== document) setCurrent({ document, revision: current.revision + 1, error: '' })

  const receive = useEffectEvent(({ source, data }: MessageEvent<ArtifactMessage>) => {
    if (!frame.current || source !== frame.current.contentWindow || !data) return
    if (data.type === 'jaz:artifact-link' && typeof data.href === 'string') {
      if (!canOpenFrameLink(frame.current)) return
      if (!onOpenLink?.(data.href) && isWebLink(data.href)) window.open(data.href, '_blank', 'noopener,noreferrer')
    } else if (data.type === 'jaz:artifact-error' && typeof data.message === 'string') {
      const error = artifactErrorForDisplay(data.message)
      if (!error) return
      if (onError) onError(error)
      else setCurrent({ ...current, error })
    } else {
      bridge?.receive(frame.current, data)
      onMessage?.(data)
    }
  })
  useEffect(() => {
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [])

  if (current.error) return <pre className="m-0 whitespace-pre-wrap bg-danger-soft px-3 py-2 font-mono text-[12px] text-danger">{current.error}</pre>
  return <iframe
    key={current.revision}
    {...props}
    ref={frame}
    sandbox="allow-scripts allow-forms"
    referrerPolicy="no-referrer"
    srcDoc={typeof document === 'string' ? document : loader}
    onLoad={({ currentTarget }) => {
      if (typeof document !== 'string' && sent.current !== current.revision) {
        sent.current = current.revision
        currentTarget.contentWindow?.postMessage(document, '*')
      } else {
        onLoad?.()
      }
    }}
  />
}

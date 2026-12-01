import { useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectStatusCanvas } from '@/lib/api/projects'
import { useArtifactThemeCSS } from '@/lib/hooks/useArtifactThemeCSS'
import { buildStatusCanvasDocument } from '@/lib/projectOverview'

const MIN_HEIGHT = 96
const MAX_HEIGHT = 560

type CanvasMessage = { sp?: string; height?: number; href?: string }

// The coordinator's status canvas, sandboxed. Its document is rebuilt only
// when the coordinator writes a new revision or the theme changes; live
// progress reaches it by message, so it never reloads for a count.
export function StatusCanvasFrame({ canvas, progress }: { canvas: ProjectStatusCanvas; progress: Record<string, string> }) {
  const navigate = useNavigate()
  const theme = useArtifactThemeCSS()
  const frame = useRef<HTMLIFrameElement>(null)
  const doc = useMemo(() => buildStatusCanvasDocument(canvas.html, theme), [canvas.html, theme])
  const [loaded, setLoaded] = useState('')
  const [height, setHeight] = useState(240)
  const entries = JSON.stringify(progress)
  const post = useCallback(() => {
    frame.current?.contentWindow?.postMessage({ sp: 'thread-progress', entries: JSON.parse(entries) as unknown }, '*')
  }, [entries])
  useEffect(post, [post])

  useEffect(() => {
    const onMessage = (event: MessageEvent<CanvasMessage>) => {
      if (event.source !== frame.current?.contentWindow) return
      const { sp, height: next, href = '' } = event.data ?? {}
      if (sp === 'height' && typeof next === 'number') setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, next)))
      if (sp !== 'open') return
      const thread = /^#thread[/:](.+)$/.exec(href)?.[1]
      if (thread) void navigate({ to: '/sessions/$sessionId', params: { sessionId: decodeURIComponent(thread) } })
      else if (/^https?:\/\//i.test(href)) window.open(href, '_blank', 'noopener,noreferrer')
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [navigate])

  return (
    <div className="relative">
      <iframe
        ref={frame}
        title={canvas.title || 'Project status'}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={doc}
        onLoad={() => {
          setLoaded(doc)
          post()
        }}
        style={{ height }}
        className="block w-full border-0 bg-transparent"
      />
      <div
        aria-hidden
        className={`pointer-events-none absolute inset-0 bg-bg ${loaded === doc ? 'opacity-0 transition-opacity duration-150 ease-in-out' : 'opacity-100'}`}
      />
    </div>
  )
}

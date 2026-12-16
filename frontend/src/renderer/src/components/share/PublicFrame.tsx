import { useEffect, useMemo, useRef, useState } from 'react'
import { ARTIFACT_START_HEIGHT, artifactFrameHeight } from '@/lib/artifacts'
import { useArtifactTheme } from '@/lib/hooks/useArtifactThemeCSS'
import { isWebLink } from '@/lib/publicShare'

// HTML from a public link, loaded straight from Cloud, which serves it under an
// opaque origin that reaches no network but its own bundle. The frame's name
// carries this page's theme, which the artifact host inside applies before the
// document's own styles. Unless it fills its box, it grows to its content as in
// the app.
export function PublicFrame({ title, src, fill = false }: { title: string; src: string; fill?: boolean }) {
  const theme = useArtifactTheme()
  const name = useMemo(() => JSON.stringify({ 'jaz-theme': theme }), [theme])
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(ARTIFACT_START_HEIGHT)
  useEffect(() => {
    const listen = ({ source, data }: MessageEvent) => {
      if (source !== frame.current?.contentWindow) return
      if (data?.type === 'jaz:artifact-height') setHeight(artifactFrameHeight(data.height))
      if (data?.type === 'jaz:artifact-link' && isWebLink(data.href)) window.open(data.href, '_blank', 'noopener,noreferrer')
    }
    window.addEventListener('message', listen)
    return () => window.removeEventListener('message', listen)
  }, [])
  return (
    <iframe
      key={name}
      ref={frame}
      name={name}
      title={title}
      src={src}
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      loading="lazy"
      style={fill ? undefined : { height }}
      className={`block w-full border-0 bg-transparent ${fill ? 'h-full' : ''}`}
    />
  )
}

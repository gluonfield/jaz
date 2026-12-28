import { useEffect, useMemo, useState } from 'react'
import { artifactThemeCSS, readArtifactTheme, type ArtifactTheme } from '@/lib/artifactDocument'

const readTheme = () => JSON.stringify(readArtifactTheme())

// Sandboxed documents cannot read the app's CSS variables, so the host passes
// the current theme in, read again when the root's theme class or style
// changes. An unchanged theme keeps its identity, so frames do not rebuild.
export function useArtifactTheme(): ArtifactTheme {
  const [theme, setTheme] = useState(readTheme)
  useEffect(() => {
    const update = () => setTheme(readTheme())
    update()
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] })
    return () => observer.disconnect()
  }, [])
  return useMemo(() => JSON.parse(theme) as ArtifactTheme, [theme])
}

export function useArtifactThemeCSS(): string {
  const theme = useArtifactTheme()
  return useMemo(() => artifactThemeCSS(theme), [theme])
}

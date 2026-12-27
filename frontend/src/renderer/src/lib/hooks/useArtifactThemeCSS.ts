import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { artifactThemeCSS, readArtifactTheme, type ArtifactTheme } from '@/lib/artifactDocument'

export const ArtifactThemeRoot = createContext<HTMLElement | null>(null)

// Sandboxed documents cannot read the app's CSS variables, so the host passes
// the current theme in, read again when the root's theme class or style
// changes. An unchanged theme keeps its identity, so frames do not rebuild.
export function useArtifactTheme(): ArtifactTheme {
  const root = useContext(ArtifactThemeRoot) ?? document.documentElement
  const [theme, setTheme] = useState(() => JSON.stringify(readArtifactTheme(root)))
  useEffect(() => {
    const update = () => setTheme(JSON.stringify(readArtifactTheme(root)))
    update()
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] })
    return () => observer.disconnect()
  }, [root])
  return useMemo(() => JSON.parse(theme) as ArtifactTheme, [theme])
}

export function useArtifactThemeCSS(): string {
  const theme = useArtifactTheme()
  return useMemo(() => artifactThemeCSS(theme), [theme])
}

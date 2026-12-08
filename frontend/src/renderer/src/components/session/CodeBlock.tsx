import { useContext, useMemo, type ComponentProps } from 'react'
import type { ExtraProps } from 'react-markdown'
import { CodeCard, fencedCode } from '@/components/session/CodeCard'
import { MarkdownArtifact, MarkdownArtifactContext } from '@/components/session/MarkdownArtifact'
import { MapBlock } from '@/components/maps/MapBlock'
import { parseMapFence } from '@/lib/maps'

// Replaces react-markdown's default <pre> for fenced code blocks: a map or an
// artifact fence shows what it describes, and any other fence its code. Inline
// `code` is untouched (it never renders inside a <pre>).
export function CodeBlock({ node, children }: ComponentProps<'pre'> & ExtraProps) {
  const code = fencedCode(node)
  const fence = code?.language.toLowerCase()
  const text = code?.text ?? ''
  const artifacts = useContext(MarkdownArtifactContext)
  const map = useMemo(() => (fence === 'jaz-map' ? parseMapFence(text) : undefined), [fence, text])

  if (!code) return <pre>{children}</pre>
  if (map) return artifacts.mode === 'preview' ? <p className="text-sm text-ink-3">{map.title} · Map</p> : <MapBlock map={map} />
  if (fence === 'jaz-artifact' && artifacts.mode !== 'source') return <MarkdownArtifact {...artifacts} code={text} title={code.meta || 'Interactive artifact'} />
  return <CodeCard language={code.language} text={text} />
}

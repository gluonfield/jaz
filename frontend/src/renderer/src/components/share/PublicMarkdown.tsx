import { Image as ImageIcon } from 'lucide-react'
import { memo, useContext, type ComponentProps } from 'react'
import Markdown, { type Components, type ExtraProps, type Options } from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { CodeCard, fencedCode } from '@/components/session/CodeCard'
import { MarkdownImageLinkContext } from '@/components/session/MarkdownImage'
import { MarkdownTable } from '@/components/session/MarkdownTable'
import { PublicFrame } from '@/components/share/PublicFrame'
import { parseMapFence } from '@/lib/maps'
import { remarkMathDelimiters } from '@/lib/markdownMath'
import { isWebLink } from '@/lib/publicShare'

const REMARK_PLUGINS = [remarkGfm, [remarkMath, { singleDollarTextMath: false }], remarkMathDelimiters] satisfies Options['remarkPlugins']
const REHYPE_PLUGINS = [[rehypeKatex, { trust: false }]] satisfies Options['rehypePlugins']

// A link to the web opens in a new tab. Anything else pointed into the
// workspace it was written in, so it reads as plain text.
function PublicLink({ node: _node, href, children, ...props }: ComponentProps<'a'> & ExtraProps) {
  if (!isWebLink(href)) return <>{children}</>
  return (
    <a {...props} href={href} target="_blank" rel="noopener noreferrer nofollow" className="chat-prose-link">
      <MarkdownImageLinkContext value={true}>{children}</MarkdownImageLinkContext>
    </a>
  )
}

// Nothing loads from another site until the reader asks: an image is a link to it.
function PublicImage({ src, alt }: ComponentProps<'img'> & ExtraProps) {
  const linked = useContext(MarkdownImageLinkContext)
  const label = alt || 'Image'
  if (linked || !isWebLink(src)) return <>{label}</>
  return (
    <a href={src} target="_blank" rel="noopener noreferrer nofollow" className="chat-prose-link">
      <ImageIcon aria-hidden="true" className="chat-prose-link-icon" size={13} strokeWidth={1.7} />
      {label}
    </a>
  )
}

function PublicCodeBlock({ node, children }: ComponentProps<'pre'> & ExtraProps) {
  const code = fencedCode(node)
  if (!code) return <pre>{children}</pre>
  const fence = code.language.toLowerCase()
  if (fence === 'jaz-artifact') return <PublicFrame title={code.meta || 'Interactive artifact'} code={code.text} />
  const map = fence === 'jaz-map' ? parseMapFence(code.text) : undefined
  if (map) return <p className="text-sm text-ink-3">{map.title} · Map</p>
  return <CodeCard language={code.language} text={code.text} />
}

const COMPONENTS: Components = { a: PublicLink, img: PublicImage, pre: PublicCodeBlock, table: MarkdownTable }

// Markdown as a public link shows it: the same prose, code, tables and math as
// in a thread, with nothing that opens a file, a thread or another site by itself.
export const PublicMarkdown = memo(function PublicMarkdown({ text, className = 'chat-prose' }: { text: string; className?: string }) {
  return (
    <div className={className}>
      <Markdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS} components={COMPONENTS}>{text}</Markdown>
    </div>
  )
})

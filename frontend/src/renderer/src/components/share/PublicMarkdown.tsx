import { Image as ImageIcon } from 'lucide-react'
import { memo, useContext, type ComponentProps } from 'react'
import Markdown, { type Components, type ExtraProps, type Options } from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { CodeCard, fencedCode } from '@/components/session/CodeCard'
import { MarkdownImageLinkContext } from '@/components/session/MarkdownImage'
import { MarkdownTable } from '@/components/session/MarkdownTable'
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

type FenceProps = ComponentProps<'pre'> & ExtraProps

// A map stands as its title: its tiles would load from another site.
function PublicCodeBlock({ node, children }: FenceProps) {
  const code = fencedCode(node)
  if (!code) return <pre>{children}</pre>
  const map = code.language.toLowerCase() === 'jaz-map' ? parseMapFence(code.text) : undefined
  if (map) return <p className="text-sm text-ink-3">{map.title} · Map</p>
  return <CodeCard language={code.language} text={code.text} />
}

// A document's artifact stands as its title too. It has no address on Cloud to
// be framed from, and HTML runs here only from one.
function PublicDocumentBlock(props: FenceProps) {
  const code = fencedCode(props.node)
  if (code?.language.toLowerCase() !== 'jaz-artifact') return <PublicCodeBlock {...props} />
  return <p className="text-sm text-ink-3">{code.meta ? `${code.meta} · ` : ''}Interactive artifact</p>
}

const COMPONENTS: Components = { a: PublicLink, img: PublicImage, pre: PublicCodeBlock, table: MarkdownTable }
const DOCUMENT_COMPONENTS: Components = { ...COMPONENTS, pre: PublicDocumentBlock }

// Markdown as a public link shows it: the same prose, code, tables and math as
// in the workspace, with nothing that opens a file, a thread or another site by
// itself. A thread message shows an artifact fence as the code it is.
export const PublicMarkdown = memo(function PublicMarkdown({ text, asDocument = false }: { text: string; asDocument?: boolean }) {
  return (
    <div className={asDocument ? 'file-prose' : 'chat-prose'}>
      <Markdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS} components={asDocument ? DOCUMENT_COMPONENTS : COMPONENTS}>{text}</Markdown>
    </div>
  )
})

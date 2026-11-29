import { memo } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

const REMARK_PLUGINS = [remarkGfm]

// Markdown read as plain text for one-line previews: every element is
// unwrapped to its text, so `**Deal**` reads Deal and a mention reads @Name.
export const MarkdownText = memo(function MarkdownText({ text }: { text: string }) {
  return <Markdown remarkPlugins={REMARK_PLUGINS} allowedElements={[]} unwrapDisallowed>{text}</Markdown>
})

import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { sessionFileQuery } from '@/lib/api/sessions'
import { markdownDocumentTitle } from '@/lib/markdownDocuments'
import type { FileReference } from '@shared/fileReader'

export function MarkdownDocumentCard({ sessionId, cloudRunId, file, label, onOpen, renderContent }: {
  sessionId: string
  cloudRunId?: string
  file: FileReference
  label: string
  onOpen: (file: FileReference) => void
  renderContent: (content: string, path: string) => ReactNode
}) {
  const { data, status } = useQuery(sessionFileQuery(sessionId, file.path, cloudRunId))
  const content = data?.binary ? '' : data?.content ?? ''
  const title = markdownDocumentTitle(content, file.path, label)
  let preview: ReactNode
  if (status === 'pending') preview = 'Loading document…'
  else if (status === 'error' || data.binary) preview = 'Preview unavailable. Open the document to try again.'
  else if (content) preview = renderContent(content.slice(0, 3000), data.path)
  else preview = 'Empty document.'
  return (
    <div className="markdown-document-card">
      <div className="markdown-document-preview" aria-hidden inert>{preview}</div>
      <button type="button" aria-label={`Open ${title}`} className="absolute inset-0 cursor-pointer rounded-[inherit]" onClick={() => onOpen(file)} />
    </div>
  )
}

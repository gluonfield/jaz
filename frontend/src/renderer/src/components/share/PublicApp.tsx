import { useQuery } from '@tanstack/react-query'
import { PublicFrame } from '@/components/share/PublicFrame'
import { PublicMarkdown } from '@/components/share/PublicMarkdown'
import { EmptyState } from '@/components/ui/EmptyState'
import { isFullHTMLDocument } from '@/lib/artifacts'
import { fetchPublicShareText, publicAppContentPath, type PublicShareApp } from '@/lib/publicShare'

// A shared app, laid out as it is when opened in the workspace: a document
// reads in a column, a full page takes the window, and a fragment sits in a
// centred column at its own height.
export function PublicApp({ token, title, app }: { token: string; title: string; app: PublicShareApp }) {
  const path = publicAppContentPath(token, app)
  const content = useQuery({
    queryKey: [path],
    queryFn: ({ signal }) => fetchPublicShareText(path!, signal),
    enabled: path !== null,
  })
  if (path === null || content.isError) return <EmptyState title="This app can’t be shown" />
  if (content.data === undefined) return null
  if (app.kind === 'document' && /\.(md|markdown)$/i.test(app.entry_path)) {
    return <div className="mx-auto box-content max-w-[780px] px-5 pb-20 sm:px-10"><PublicMarkdown text={content.data} className="file-prose" /></div>
  }
  if (isFullHTMLDocument(content.data)) return <PublicFrame title={title} code={content.data} fill />
  return <div className="mx-auto box-content max-w-[880px] px-5 pt-4 pb-20 sm:px-10"><PublicFrame title={title} code={content.data} /></div>
}

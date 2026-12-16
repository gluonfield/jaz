import { useQuery } from '@tanstack/react-query'
import { PublicFrame } from '@/components/share/PublicFrame'
import { PublicMarkdown } from '@/components/share/PublicMarkdown'
import { EmptyState } from '@/components/ui/EmptyState'
import { fetchPublicShareText, type PublicShareApp } from '@/lib/publicShare'

// A shared app laid out as the app lays it out: a whole page takes the window,
// and a document or a fragment reads in a column.
export function PublicApp({ title, app }: { title: string; app: PublicShareApp }) {
  if (app.kind === 'document' && /\.(md|markdown)$/i.test(app.entry_path)) return <PublicDocument path={app.content_url} />
  if (app.page) return <PublicFrame title={title} src={app.content_url} fill />
  return (
    <div className="@container">
      <div className="mx-auto box-content max-w-[880px] px-5 py-6 @3xl:px-10 @3xl:py-9">
        <PublicFrame title={title} src={app.content_url} />
      </div>
    </div>
  )
}

function PublicDocument({ path }: { path: string }) {
  const text = useQuery({ queryKey: [path], queryFn: ({ signal }) => fetchPublicShareText(path, signal) })
  if (text.isError) return <EmptyState title="This document didn’t load" />
  if (text.data === undefined) return null
  return <div className="mx-auto box-content max-w-[780px] px-5 pb-20 sm:px-10"><PublicMarkdown text={text.data} asDocument /></div>
}

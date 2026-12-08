import { useQuery } from '@tanstack/react-query'
import { PublicFrame } from '@/components/share/PublicFrame'
import { PublicMarkdown } from '@/components/share/PublicMarkdown'
import { EmptyState } from '@/components/ui/EmptyState'
import { fetchPublicShareText, type PublicShareApp } from '@/lib/publicShare'

// A shared app: a document reads in a column, and anything else takes the window.
export function PublicApp({ title, app }: { title: string; app: PublicShareApp }) {
  if (app.kind === 'document' && /\.(md|markdown)$/i.test(app.entry_path)) return <PublicDocument path={app.content_url} />
  return <PublicFrame title={title} src={app.content_url} className="h-full" />
}

function PublicDocument({ path }: { path: string }) {
  const text = useQuery({ queryKey: [path], queryFn: ({ signal }) => fetchPublicShareText(path, signal) })
  if (text.isError) return <EmptyState title="This document didn’t load" />
  if (text.data === undefined) return null
  return <div className="mx-auto box-content max-w-[780px] px-5 pb-20 sm:px-10"><PublicMarkdown text={text.data} asDocument /></div>
}

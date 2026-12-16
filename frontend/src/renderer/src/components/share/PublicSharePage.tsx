import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { THREAD_COLUMN_CLASS } from '@/components/session/threadLayout'
import { PublicApp } from '@/components/share/PublicApp'
import { PublicThread } from '@/components/share/PublicThread'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { Skeleton } from '@/components/ui/Skeleton'
import { displayTitle } from '@/lib/format/title'
import { fetchPublicShare, type PublicShare } from '@/lib/publicShare'

// The page a public link opens: one thread or app to read, and nothing of the
// workspace it came from.
export function PublicSharePage({ token }: { token: string }) {
  const share = useQuery({ queryKey: ['public-share', token], queryFn: ({ signal }) => fetchPublicShare(token, signal).then(wearOwnerColors) })
  const found = share.data
  const title = found ? displayTitle(found.title) : ''
  useEffect(() => {
    if (title) document.title = `${title} · Jaz`
  }, [title])

  return (
    <div className="flex h-full flex-col bg-bg select-text">
      <header className="flex h-12 shrink-0 items-center gap-3 px-4">
        <a href="/" aria-label="Jaz" title="Jaz" className="shrink-0 rounded-[7px]">
          <img src="/favicon.png" alt="" className="size-6 rounded-[7px] ring-1 ring-border" />
        </a>
        {found ? (
          <>
            <h1 className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink-2">{title}</h1>
            <span className="shrink-0 text-[12px] text-ink-3 max-sm:hidden">
              Shared {new Date(found.shared_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}
            </span>
          </>
        ) : null}
      </header>
      <main className="scrollbar-quiet min-h-0 flex-1 overflow-y-auto">
        {found ? (
          found.kind === 'thread'
            ? <PublicThread token={token} thread={found.thread} />
            : <PublicApp title={title} app={found.app} />
        ) : found === null ? (
          <EmptyState title="This link is no longer available">
            Its owner may have stopped sharing it, or the address is incomplete.
          </EmptyState>
        ) : share.isError ? (
          <EmptyState title="This page didn’t load">
            <Button variant="soft" className="mt-1" onClick={() => void share.refetch()}>Try again</Button>
          </EmptyState>
        ) : (
          <div className={`${THREAD_COLUMN_CLASS} flex flex-col gap-3 pt-6`} aria-busy="true">
            <Skeleton className="ml-auto h-10 w-2/5" />
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-4 w-3/5" />
          </div>
        )}
      </main>
    </div>
  )
}

// The page takes the owner's colours before it draws anything in them; light
// or dark stays the reader's own.
function wearOwnerColors(share: PublicShare | null): PublicShare | null {
  if (share?.appearance) {
    const root = document.documentElement.style
    root.setProperty('--hue', String(share.appearance.hue))
    root.setProperty('--tint', String(share.appearance.tint))
  }
  return share
}

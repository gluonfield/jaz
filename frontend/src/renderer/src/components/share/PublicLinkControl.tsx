import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { Skeleton } from '@/components/ui/Skeleton'
import { useToast } from '@/components/ui/toast'
import {
  publicShareQuery,
  publishPublicShare,
  revokePublicShare,
  type PublicShareStatus,
  type PublicShareTarget,
} from '@/lib/api/publicShares'
import { ApiError } from '@/lib/api/response'
import { openExternal } from '@/lib/clientRuntime'
import { fullTime } from '@/lib/format/time'
import { useCopyAction } from '@/lib/useCopyAction'

// The owner's side of a public link: make one, copy it, bring it up to date,
// take it away. `changedAt` is when the thread or app last changed; a link
// made before then still shows the earlier version.
export function PublicLinkControl({ target, changedAt }: { target: PublicShareTarget; changedAt: string }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const options = publicShareQuery(target)
  const { data: share, error } = useQuery(options)
  const settle = (status: PublicShareStatus) => queryClient.setQueryData(options.queryKey, status)
  // Cloud refuses a thread's update when its link was changed elsewhere
  // meanwhile, so what the link is now is read again.
  const fail = (failure: Error) => {
    const superseded = target.kind === 'thread' && failure instanceof ApiError && failure.status === 409
    toast(superseded ? 'This link was just changed somewhere else, so nothing was updated' : failure.message, 'danger')
    void queryClient.invalidateQueries({ queryKey: options.queryKey })
  }
  const publish = useMutation({ mutationFn: () => publishPublicShare(target), onSuccess: settle, onError: fail })
  const revoke = useMutation({
    mutationFn: () => revokePublicShare(target),
    onSuccess: () => {
      settle({ active: false })
      toast('Public link removed')
    },
    onError: fail,
  })
  const busy = publish.isPending || revoke.isPending
  const what = target.kind === 'thread' ? 'chat' : 'app'
  const outdated = share?.active === true && new Date(changedAt) > new Date(share.updated_at)

  return (
    <section aria-label="Public link" className="text-[13px]">
      <h3 className="font-medium text-ink">Public link</h3>
      {!share ? (
        error ? <p className="mt-1 text-[12.5px] text-danger">{error.message}</p> : <Skeleton className="mt-2 h-8" />
      ) : share.active ? (
        <>
          <PublicLinkField url={share.url} />
          {outdated ? (
            <p className="mt-2 text-[12.5px] text-ink-2">
              The link shows this {what} as it was on {fullTime(share.updated_at)}.
            </p>
          ) : null}
          <div className="mt-2.5 flex items-center justify-between gap-1.5">
            <Button variant="danger" size="sm" className="-ml-2.5" disabled={busy} onClick={() => revoke.mutate()}>
              Stop sharing
            </Button>
            {outdated ? (
              <Button variant="soft" size="sm" disabled={busy} onClick={() => publish.mutate()}>
                {publish.isPending ? 'Updating…' : 'Update link'}
              </Button>
            ) : null}
          </div>
        </>
      ) : (
        <>
          <p className="mt-1 text-[12.5px] text-ink-2">
            Anyone with the link can read this {what} as it is now, without signing in.
          </p>
          <Button variant="soft" size="sm" className="mt-2.5" disabled={busy} onClick={() => publish.mutate()}>
            {publish.isPending ? 'Creating…' : 'Create link'}
          </Button>
        </>
      )}
    </section>
  )
}

function PublicLinkField({ url }: { url: string }) {
  const { copied, copy } = useCopyAction(url)
  return (
    <div className="mt-2 flex items-center gap-1.5">
      <div className="flex h-8 min-w-0 flex-1 items-center rounded-control bg-bg pr-1 pl-2.5 ring-1 ring-border">
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-2 select-all">{url.replace(/^https?:\/\//, '')}</span>
        <IconButton size="xs" aria-label="Open link" title="Open link" onClick={() => openExternal(url)}>
          <ExternalLink size={13} />
        </IconButton>
      </div>
      <Button variant="primary" className="min-w-[84px]" onClick={() => void copy()}>
        {copied ? 'Copied' : 'Copy link'}
      </Button>
    </div>
  )
}

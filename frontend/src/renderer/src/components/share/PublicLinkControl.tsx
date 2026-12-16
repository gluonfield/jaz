import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Globe } from 'lucide-react'
import { CopyToggleIcon } from '@/components/ui/CopyToggleIcon'
import { IconButton } from '@/components/ui/IconButton'
import { Switch } from '@/components/ui/Switch'
import { useToast } from '@/components/ui/toast'
import {
  publicShareQuery,
  publishPublicShare,
  revokePublicShare,
  type PublicShareStatus,
  type PublicShareTarget,
} from '@/lib/api/publicShares'
import { ApiError } from '@/lib/api/response'
import { shortDate } from '@/lib/format/time'
import { pageAppearance } from '@/lib/publicShare'
import { useCopyAction } from '@/lib/useCopyAction'

// The owner's side of a public link: a switch that makes or removes it, the
// link to copy, and an update while it shows an earlier version. `changedAt` is
// when the thread or app last changed.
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
  const publish = useMutation({ mutationFn: () => publishPublicShare(target, pageAppearance()), onSuccess: settle, onError: fail })
  const revoke = useMutation({ mutationFn: () => revokePublicShare(target), onSuccess: () => settle({ active: false }), onError: fail })
  const busy = !share || publish.isPending || revoke.isPending
  const on = publish.isPending || (share?.active === true && !revoke.isPending)

  return (
    <section aria-label="Public link" className="text-[13px]">
      <div className="flex items-center gap-3">
        <Globe size={16} className="shrink-0 text-ink-2" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="font-medium text-ink">Public link</div>
          <div className={`text-[12px] ${error ? 'text-danger' : 'text-ink-3'}`}>{error ? error.message : 'Anyone on the web with the link'}</div>
        </div>
        <Switch aria-label="Public link" checked={on} disabled={busy} onChange={(next) => (next ? publish.mutate() : revoke.mutate())} />
      </div>
      {share?.active ? (
        <div className="mt-2.5 pl-7">
          <PublicLinkField url={share.url} />
          {new Date(changedAt) > new Date(share.updated_at) ? (
            <p className="mt-1.5 text-[12px] text-ink-3">
              Shows the {shortDate(share.updated_at)} version ·{' '}
              <button type="button" disabled={busy} onClick={() => publish.mutate()} className="link-line cursor-pointer font-medium text-ink-2 disabled:cursor-default">
                {publish.isPending ? 'Updating…' : 'Update'}
              </button>
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

function PublicLinkField({ url }: { url: string }) {
  const { copied, copy } = useCopyAction(url)
  return (
    <div className="flex h-8 items-center gap-1 rounded-control bg-surface pr-1 pl-2.5 ring-1 ring-border">
      <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-2 select-all">{url.replace(/^https?:\/\//, '')}</span>
      <IconButton size="xs" className="group" aria-label={copied ? 'Copied' : 'Copy link'} title="Copy link" onClick={() => void copy()}>
        <CopyToggleIcon copied={copied} />
      </IconButton>
    </div>
  )
}

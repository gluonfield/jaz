import { useQuery } from '@tanstack/react-query'
import { Globe, Share } from 'lucide-react'
import { useState } from 'react'
import { PublicLinkControl } from '@/components/share/PublicLinkControl'
import { IconButton } from '@/components/ui/IconButton'
import { Popover } from '@/components/ui/Popover'
import { publicShareQuery, type PublicShareTarget } from '@/lib/api/publicShares'
import { useCanSharePublicly } from '@/lib/cloudSession'

// A Cloud thread's public link, for its owner. While a link exists the button
// says so, since the thread is then readable outside the workspace.
export function ThreadShareButton({ id, ownerUserId, changedAt }: { id: string; ownerUserId?: string; changedAt: string }) {
  const available = useCanSharePublicly(ownerUserId)
  const [open, setOpen] = useState(false)
  const target: PublicShareTarget = { kind: 'thread', id }
  const shared = useQuery({ ...publicShareQuery(target), enabled: available }).data?.active === true
  if (!available) return null
  const toggle = () => setOpen((value) => !value)
  return (
    <Popover
      open={open}
      onClose={() => setOpen(false)}
      placement="below"
      align="end"
      trigger={shared ? (
        <button
          type="button"
          aria-expanded={open}
          title="Anyone with the link can read this chat"
          onClick={toggle}
          className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full bg-primary-soft px-2.5 text-[12px] font-medium text-primary transition-colors duration-150 hover:bg-primary-soft/80"
        >
          <Globe size={13} />
          Public
        </button>
      ) : (
        <IconButton size="sm" aria-label="Share" title="Share" aria-expanded={open} onClick={toggle}>
          <Share size={15} />
        </IconButton>
      )}
    >
      <div className="w-[min(340px,calc(100vw-2rem))] px-2 py-1.5">
        <PublicLinkControl target={target} changedAt={changedAt} />
      </div>
    </Popover>
  )
}

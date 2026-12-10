import { LoaderCircle } from 'lucide-react'
import type { ACPAdapterStatus, ACPManagedToolStatus } from '@/lib/api/types'
import { formatBytes } from '@/lib/format/bytes'

const stageLabels = {
  queued: 'Waiting to download',
  downloading: 'Downloading',
  verifying: 'Verifying download',
  installing: 'Installing',
}

export function ACPInstallProgress({ agent, installation }: {
  agent: string
  installation?: ACPAdapterStatus | ACPManagedToolStatus
}) {
  const active = installation?.state === 'downloading' ? installation : undefined
  const adapter = active && 'adapter' in active ? active : undefined
  const stage = adapter?.stage ?? (adapter ? 'downloading' : active ? 'installing' : 'queued')
  const label = active ? stageLabels[stage] : 'Preparing installation'
  const received = adapter?.bytes_downloaded ?? 0
  const total = adapter?.bytes_total
  const percent = total ? Math.min(100, adapter.progress_percent ?? Math.floor(received / total * 100)) : undefined
  return (
    <div aria-label={`${agent} installation`} className="space-y-1.5 text-[12px] text-ink-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span role="status" className="inline-flex items-center gap-1.5 font-medium">
          <LoaderCircle aria-hidden size={13} className="shrink-0 text-primary motion-safe:animate-spin" />
          {label}…
        </span>
        {total || received ? (
          <span className="tabular-nums text-ink-3">
            {formatBytes(received)}{total ? ` / ${formatBytes(total)} · ${percent}%` : ''}
          </span>
        ) : null}
      </div>
      <div role="progressbar" aria-label={`${agent}: ${label}`} aria-valuenow={stage === 'downloading' ? percent : undefined} className="h-1 overflow-hidden rounded-full bg-border">
        {stage !== 'downloading' || percent === undefined ? (
          <div className="h-full rounded-full bg-primary/40 motion-safe:animate-pulse" />
        ) : (
          <div className="h-full origin-left rounded-full bg-primary motion-safe:transition-transform motion-safe:duration-300" style={{ transform: `scaleX(${percent / 100})` }} />
        )}
      </div>
    </div>
  )
}

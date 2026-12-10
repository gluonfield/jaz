import { LoaderCircle } from 'lucide-react'
import type { ACPAdapterStatus } from '@/lib/api/types'
import { formatBytes } from '@/lib/format/bytes'

const stageLabels = {
  downloading: 'Downloading',
  verifying: 'Verifying download',
  installing: 'Installing',
}

export function ACPInstallProgress({ agent, adapter, toolDownloading }: {
  agent: string
  adapter?: ACPAdapterStatus
  toolDownloading?: boolean
}) {
  const active = adapter?.state === 'downloading' ? adapter : undefined
  const stage = active ? stageLabels[active.stage ?? 'downloading'] : toolDownloading ? 'Installing' : 'Preparing installation'
  const received = active?.bytes_downloaded ?? 0
  const total = active?.bytes_total
  const percent = total ? Math.max(0, Math.min(100, active.progress_percent ?? Math.floor(received / total * 100))) : undefined
  const progress = stage === stageLabels.downloading ? percent : undefined
  return (
    <div aria-label={`${agent} installation`} className="space-y-1.5 text-[12px] text-ink-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span role="status" className="inline-flex items-center gap-1.5 font-medium">
          <LoaderCircle aria-hidden size={13} className="shrink-0 text-primary motion-safe:animate-spin" />
          {stage}…
        </span>
        {active && (total || received) ? (
          <span className="tabular-nums text-ink-3">
            {formatBytes(received)}{total ? ` / ${formatBytes(total)} · ${percent}%` : ''}
          </span>
        ) : null}
      </div>
      <div role="progressbar" aria-label={`${agent}: ${stage}`} aria-valuenow={progress} className="h-1 overflow-hidden rounded-full bg-border">
        {progress === undefined ? (
          <div className="h-full rounded-full bg-primary/40 motion-safe:animate-pulse" />
        ) : (
          <div className="h-full origin-left rounded-full bg-primary motion-safe:transition-transform motion-safe:duration-300" style={{ transform: `scaleX(${progress / 100})` }} />
        )}
      </div>
    </div>
  )
}

import type { EnvironmentStatus, EnvironmentStatusTone } from '@/lib/cloudEnvironments'

const DOT: Record<EnvironmentStatusTone, string> = {
  idle: 'bg-ink-3/40',
  working: 'animate-pulse bg-ink-3',
  ok: 'bg-ok',
  danger: 'bg-danger',
}

export function EnvironmentStatusLine({ status, className = '' }: { status: EnvironmentStatus; className?: string }) {
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 ${className}`} title={status.detail}>
      <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${DOT[status.tone]}`} />
      <span className="truncate">{status.label}</span>
    </span>
  )
}

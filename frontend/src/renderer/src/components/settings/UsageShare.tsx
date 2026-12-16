import { formatTokens } from '@/lib/format/tokens'

export type ShareItem = { key: string; label: string; color: string; total: number }

export function ShareLegend({ items }: { items: ShareItem[] }) {
  const grand = items.reduce((sum, item) => sum + item.total, 0)
  return (
    <ul className="flex flex-wrap gap-x-7 gap-y-2 text-[13px] tabular-nums">
      {items.map((item) => (
        <li key={item.key} className="flex items-center gap-2 whitespace-nowrap">
          <span className="size-2 shrink-0 rounded-[2px]" style={{ background: item.color }} />
          <span className="text-ink-2">{item.label}</span>
          <span className="text-ink">{formatTokens(item.total)}</span>
          <span className="text-ink-3">{sharePercent(item.total, grand)}</span>
        </li>
      ))}
    </ul>
  )
}

export function ShareBar({ items }: { items: ShareItem[] }) {
  return (
    <div className="flex h-2 gap-0.5 overflow-hidden rounded-full">
      {items.map((item) => (
        <span key={item.key} style={{ flex: `${item.total} 1 0`, background: item.color }} />
      ))}
    </div>
  )
}

function sharePercent(total: number, grand: number): string {
  const percent = (total / grand) * 100
  return percent < 1 ? '<1%' : `${Math.round(percent)}%`
}

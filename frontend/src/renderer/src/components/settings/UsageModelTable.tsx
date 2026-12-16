import type { UsageTotals } from '@/lib/api/types'
import { agentLabel } from '@/lib/agentLabel'
import { formatTokens } from '@/lib/format/tokens'
import { formatUsd, type PricedModel } from '@/lib/usageCost'
import { inputTokens, totalUsageTokens } from '@/lib/usageDaily'

const COLUMNS: { label: string; value: (usage: UsageTotals) => number; strong?: boolean }[] = [
  { label: 'Input', value: inputTokens },
  { label: 'Cache read', value: (usage) => usage.cached_input_tokens ?? 0 },
  { label: 'Cache write', value: (usage) => usage.cached_write_tokens ?? 0 },
  { label: 'Output', value: (usage) => usage.output_tokens ?? 0 },
  { label: 'Total', value: totalUsageTokens, strong: true },
]

// Columns with nothing in them for the period, cost included, stay hidden.
export function ModelTable({ rows }: { rows: PricedModel[] }) {
  const columns = COLUMNS.filter((column) => rows.some(({ model }) => column.value(model.usage) > 0))
  const priced = rows.some(({ cost }) => cost != null)
  const head = 'pb-2 pl-6 text-right font-normal whitespace-nowrap'
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px] tabular-nums">
        <thead>
          <tr className="text-[12px] text-ink-3">
            <th scope="col" className="pb-2 text-left font-normal">Model</th>
            {columns.map((column) => (
              <th key={column.label} scope="col" className={head}>{column.label}</th>
            ))}
            {priced ? <th scope="col" className={head}>Est. cost</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ model, label, cost }) => (
            <tr key={`${model.agent}:${model.model_provider}:${model.model}`} className="border-t border-border">
              <th scope="row" className="py-2 text-left font-normal whitespace-nowrap">
                <div className="text-ink">{label}</div>
                <div className="text-[12px] text-ink-3">{agentLabel(model.agent)}</div>
              </th>
              {columns.map((column) => (
                <td key={column.label} className={`py-2 pl-6 text-right ${column.strong ? 'text-ink' : 'text-ink-2'}`}>
                  <Amount text={column.value(model.usage) > 0 ? formatTokens(column.value(model.usage)) : null} />
                </td>
              ))}
              {priced ? (
                <td className="py-2 pl-6 text-right text-ink">
                  <Amount text={cost == null ? null : formatUsd(cost)} />
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Amount({ text }: { text: string | null }) {
  return text ?? <span className="text-ink-3/60">—</span>
}

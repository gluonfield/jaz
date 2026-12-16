import type { ShareItem } from '@/components/settings/UsageShare'
import type { UsageTotals } from '@/lib/api/types'
import { formatTokens } from '@/lib/format/tokens'
import { USAGE_OTHER_COLOR, USAGE_SERIES_COLORS } from '@/lib/usageColors'
import { formatUsd, type PricedModel } from '@/lib/usageCost'
import { inputTokens, totalUsageTokens } from '@/lib/usageDaily'

// Each coding agent keeps one colour across periods.
const AGENTS: Record<string, { label: string; color: string }> = {
  codex: { label: 'Codex', color: USAGE_SERIES_COLORS[0] },
  claude: { label: 'Claude', color: USAGE_SERIES_COLORS[1] },
  opencode: { label: 'OpenCode', color: USAGE_SERIES_COLORS[2] },
  antigravity: { label: 'Antigravity', color: USAGE_SERIES_COLORS[3] },
  grok: { label: 'Grok', color: USAGE_SERIES_COLORS[4] },
  jaz: { label: 'Jaz', color: USAGE_SERIES_COLORS[5] },
}

const COLUMNS: { label: string; value: (usage: UsageTotals) => number; strong?: boolean }[] = [
  { label: 'Input', value: inputTokens },
  { label: 'Cache read', value: (usage) => usage.cached_input_tokens ?? 0 },
  { label: 'Cache write', value: (usage) => usage.cached_write_tokens ?? 0 },
  { label: 'Output', value: (usage) => usage.output_tokens ?? 0 },
  { label: 'Total', value: totalUsageTokens, strong: true },
]

function agent(name = ''): { label: string; color: string } {
  return AGENTS[name] ?? { label: name || 'Unknown agent', color: USAGE_OTHER_COLOR }
}

export function agentShare(rows: PricedModel[]): ShareItem[] {
  const totals = new Map<string, number>()
  for (const { model } of rows) {
    totals.set(model.agent ?? '', (totals.get(model.agent ?? '') ?? 0) + totalUsageTokens(model.usage))
  }
  return [...totals]
    .filter(([, total]) => total > 0)
    .map(([key, total]) => ({ key, total, ...agent(key) }))
    .sort((left, right) => right.total - left.total)
}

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
                <div className="text-[12px] text-ink-3">{agent(model.agent).label}</div>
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

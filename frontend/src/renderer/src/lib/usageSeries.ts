import { agentLabel } from '@/lib/agentLabel'
import { totalUsageTokens, type UsageCategoryTotals, type UsageModelTotals } from '@/lib/usageDaily'

// One slice of a usage breakdown: a bar segment, a legend entry, a tooltip row.
export type UsageSeries = { key: string; label: string; color: string; total: number }

// The theme's chart colours in their fixed order. Each activity and agent keeps
// one colour whatever its rank, so a slice looks the same in every period.
const COLORS = [1, 2, 3, 4, 5, 6].map((slot) => `var(--color-chart-${slot})`)
const OTHER = 'var(--color-ink-3)'

const ACTIVITIES: Record<string, { label: string; color: string }> = {
  chat: { label: 'Chat', color: COLORS[0] },
  bot: { label: 'Bot', color: COLORS[1] },
  loop_run: { label: 'Loops', color: COLORS[2] },
  memory_search: { label: 'Memory Search', color: COLORS[3] },
  memory_dream: { label: 'Memory Dream', color: COLORS[4] },
  memory_source: { label: 'Memory Capture', color: COLORS[5] },
  browser_task: { label: 'Legacy Browser Agent', color: OTHER },
}

const AGENT_COLORS: Record<string, string> = {
  codex: COLORS[0],
  claude: COLORS[1],
  opencode: COLORS[2],
  antigravity: COLORS[3],
  grok: COLORS[4],
  jaz: COLORS[5],
}

export function activitySeries(categories: UsageCategoryTotals[]): UsageSeries[] {
  return categories
    .map(({ category, usage }) => ({
      key: category,
      total: totalUsageTokens(usage),
      ...(ACTIVITIES[category] ?? { label: category.charAt(0).toUpperCase() + category.slice(1), color: OTHER }),
    }))
    .filter((series) => series.total > 0)
}

export function agentSeries(models: UsageModelTotals[]): UsageSeries[] {
  const totals = new Map<string, number>()
  for (const { agent = '', usage } of models) {
    totals.set(agent, (totals.get(agent) ?? 0) + totalUsageTokens(usage))
  }
  return [...totals]
    .filter(([, total]) => total > 0)
    .map(([agent, total]) => ({ key: agent, total, label: agentLabel(agent), color: AGENT_COLORS[agent] ?? OTHER }))
    .sort((left, right) => right.total - left.total)
}

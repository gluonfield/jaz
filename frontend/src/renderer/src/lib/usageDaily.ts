import type { DailyUsage, UsageTotals } from '@/lib/api/types'

export type UsageCategoryTotals = {
  category: string
  usage: UsageTotals
}

export type UsageUnit = 'day' | 'week' | 'month'

export type UsageBucket = {
  start: string
  end: string
  usage: UsageTotals
  categories: UsageCategoryTotals[]
  models: UsageModelTotals[]
}

export type UsageModelTotals = {
  agent?: string
  model_provider?: string
  model?: string
  usage: UsageTotals
}

// Ranges up to two months chart each day; longer ones chart calendar weeks
// from Monday, and beyond 62 weeks, calendar months, so a chart never holds
// more than about 62 bars.
export function usageUnit(dayCount: number): UsageUnit {
  if (dayCount <= 62) return 'day'
  return dayCount <= 62 * 7 ? 'week' : 'month'
}

export function usageBuckets(days: DailyUsage[], unit: UsageUnit): UsageBucket[] {
  const groups = new Map<string, DailyUsage[]>()
  for (const day of days) {
    const key = bucketKey(day.date, unit)
    const group = groups.get(key)
    if (group) group.push(day)
    else groups.set(key, [day])
  }
  return [...groups.values()].map((group) => ({
    start: group[0].date,
    end: group[group.length - 1].date,
    usage: sumUsage(group),
    categories: sumCategoryUsage(group),
    models: sumModelUsage(group),
  }))
}

function bucketKey(date: string, unit: UsageUnit): string {
  if (unit === 'day') return date
  if (unit === 'month') return date.slice(0, 7)
  const day = parseUsageDate(date)
  return addDays(day, -((day.getUTCDay() + 6) % 7)).toISOString().slice(0, 10)
}

// The chart's top gridline: the first 1, 2, 3, 4, 5, 6 or 8 × 10ⁿ at or above
// the peak, so the top and midline read as round numbers with little headroom.
export function usageAxisMax(peak: number): number {
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(2, peak)))
  return magnitude * ([1, 2, 3, 4, 5, 6, 8].find((multiple) => multiple * magnitude >= peak) ?? 10)
}

export function sumUsage(days: DailyUsage[]): UsageTotals {
  const total = days.reduce<UsageTotals>((total, day) => addUsageTotals(total, day.usage), {})
  total.input_output_tokens = totalUsageTokens(total)
  return total
}

export function sumModelUsage(days: DailyUsage[]): UsageModelTotals[] {
  return sumUsageGroups(
    days.flatMap((day) => day.models ?? []),
    modelUsageKey,
    (model) => ({
      agent: model.agent,
      model_provider: model.model_provider,
      model: model.model,
      usage: {},
    }),
    (left, right) => modelUsageKey(left).localeCompare(modelUsageKey(right)),
  )
}

export function sumCategoryUsage(days: DailyUsage[]): UsageCategoryTotals[] {
  return sumUsageGroups(
    days.flatMap((day) => day.categories ?? []),
    (category) => category.category,
    (category) => ({ category: category.category, usage: {} }),
    (left, right) => left.category.localeCompare(right.category),
  )
}

// sumUsageGroups groups rows by key, accumulates their usage into a fresh
// aggregate per group, and ranks the result by total tokens (ties broken by
// the caller). The model and category breakdowns are the same shape over
// different identities, so they share it.
function sumUsageGroups<R extends { usage: UsageTotals }, T extends { usage: UsageTotals }>(
  rows: R[],
  keyOf: (row: R) => string,
  blank: (row: R) => T,
  tiebreak: (left: T, right: T) => number,
): T[] {
  const groups = new Map<string, T>()
  for (const row of rows) {
    const key = keyOf(row)
    let group = groups.get(key)
    if (!group) {
      group = blank(row)
      groups.set(key, group)
    }
    addUsageTotals(group.usage, row.usage)
  }
  const out = [...groups.values()]
  for (const group of out) {
    group.usage.input_output_tokens = totalUsageTokens(group.usage)
  }
  return out.sort((left, right) => {
    const diff = totalUsageTokens(right.usage) - totalUsageTokens(left.usage)
    return diff !== 0 ? diff : tiebreak(left, right)
  })
}

// Every token the thread has ever sent that cache did not replay. The backend
// stores input inclusive of cache, so cache reads come back out; cache writes
// are new content and stay. Accumulates per turn, so it only ever grows —
// compaction shrinks context, never this.
export function inputTokens(usage: UsageTotals): number {
  return Math.max(0, (usage.input_tokens ?? 0) - (usage.cached_input_tokens ?? 0))
}

// The slice billed at the plain input rate, with cache reads and writes priced
// on their own lines. Cost math only — never show this as "input".
export function fullRateInputTokens(usage: UsageTotals): number {
  return Math.max(0, inputTokens(usage) - (usage.cached_write_tokens ?? 0))
}

export function totalUsageTokens(usage: UsageTotals): number {
  return inputTokens(usage) + (usage.output_tokens ?? 0)
}

export function formatUsageDate(date: string, parts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }): string {
  return parseUsageDate(date).toLocaleDateString(undefined, { ...parts, timeZone: 'UTC' })
}

export function addUsageTotals(total: UsageTotals, usage: UsageTotals): UsageTotals {
  total.input_tokens = (total.input_tokens ?? 0) + (usage.input_tokens ?? 0)
  total.cached_input_tokens = (total.cached_input_tokens ?? 0) + (usage.cached_input_tokens ?? 0)
  total.cached_write_tokens = (total.cached_write_tokens ?? 0) + (usage.cached_write_tokens ?? 0)
  total.output_tokens = (total.output_tokens ?? 0) + (usage.output_tokens ?? 0)
  total.reasoning_output_tokens =
    (total.reasoning_output_tokens ?? 0) + (usage.reasoning_output_tokens ?? 0)
  return total
}

function modelUsageKey(model: UsageModelTotals): string {
  return [model.agent ?? '', model.model_provider ?? '', model.model ?? ''].join('\u0000')
}

function parseUsageDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`)
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date)
  next.setUTCDate(next.getUTCDate() + days)
  return next
}

export function usageDateKey(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

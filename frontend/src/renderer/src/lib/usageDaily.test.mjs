import { expect, test } from 'bun:test'
import { fullRateInputTokens, inputTokens, sumCategoryUsage, sumModelUsage, sumUsage, totalUsageTokens, usageAxisMax, usageBuckets, usageUnit } from './usageDaily'

// The backend stores input inclusive of cache (normalizeInclusiveInput), so
// these three turns are what a real Claude thread accumulates.
const firstTurn = { input_tokens: 23_514, cached_input_tokens: 0, cached_write_tokens: 17_424, output_tokens: 15 }
const laterTurn = { input_tokens: 22_113, cached_input_tokens: 22_000, cached_write_tokens: 103, output_tokens: 119 }
const cumulative = {
  input_tokens: firstTurn.input_tokens + laterTurn.input_tokens,
  cached_input_tokens: firstTurn.cached_input_tokens + laterTurn.cached_input_tokens,
  cached_write_tokens: firstTurn.cached_write_tokens + laterTurn.cached_write_tokens,
  output_tokens: firstTurn.output_tokens + laterTurn.output_tokens,
}

test('input is every token sent that was not replayed from cache', () => {
  expect(inputTokens(firstTurn)).toBe(23_514)
  expect(inputTokens(laterTurn)).toBe(113)
  expect(inputTokens(cumulative)).toBe(23_627)
})

test('input only grows as turns accumulate', () => {
  expect(inputTokens(cumulative)).toBe(inputTokens(firstTurn) + inputTokens(laterTurn))
  expect(inputTokens(cumulative)).toBeGreaterThan(inputTokens(firstTurn))
})

test('activity totals count new input and output, excluding cache reads', () => {
  for (const usage of [firstTurn, laterTurn, cumulative]) {
    expect(inputTokens(usage) + usage.output_tokens).toBe(totalUsageTokens(usage))
  }
})

test('daily, model, and activity breakdowns rank work consistently despite different cache hit rates', () => {
  const chat = { input_tokens: 579_178, cached_input_tokens: 519_424, output_tokens: 3_711 }
  const search = { input_tokens: 1_000_000, cached_input_tokens: 999_000, output_tokens: 200 }
  const days = [
    { date: '2026-09-09', usage: chat, categories: [{ category: 'chat', usage: chat }], models: [{ model: 'chat', usage: chat }] },
    { date: '2026-09-10', usage: search, categories: [{ category: 'memory_search', usage: search }], models: [{ model: 'search', usage: search }] },
  ]
  expect(sumUsage(days).input_output_tokens).toBe(64_665)
  expect(sumCategoryUsage(days).map((row) => [row.category, row.usage.input_output_tokens])).toEqual([
    ['chat', 63_465],
    ['memory_search', 1_200],
  ])
  expect(sumModelUsage(days).map((row) => [row.model, row.usage.input_output_tokens])).toEqual([
    ['chat', 63_465],
    ['search', 1_200],
  ])
})

test('cost splits input into the full-rate slice and the cache write it paid for', () => {
  expect(fullRateInputTokens(firstTurn)).toBe(6_090)
  expect(fullRateInputTokens(laterTurn)).toBe(10)
  for (const usage of [firstTurn, laterTurn, cumulative]) {
    expect(fullRateInputTokens(usage) + usage.cached_write_tokens).toBe(inputTokens(usage))
  }
})


test('every range charts at most 63 bars and keeps its total', () => {
  for (const count of [1, 7, 30, 62, 63, 180, 365, 434, 435, 1_800]) {
    const days = Array.from({ length: count }, (_, index) => ({
      date: new Date(Date.UTC(2021, 0, 1 + index)).toISOString().slice(0, 10),
      usage: { input_tokens: 10, output_tokens: 1 },
    }))
    const buckets = usageBuckets(days, usageUnit(count))
    expect(buckets.length).toBeLessThanOrEqual(63)
    expect(buckets.reduce((sum, bucket) => sum + totalUsageTokens(bucket.usage), 0)).toBe(count * 11)
  }
  expect([62, 63, 434, 435].map(usageUnit)).toEqual(['day', 'week', 'week', 'month'])
})

test('chart axis tops out at the next round number with less than double headroom', () => {
  expect([0, 850, 1_000_000, 9_500_000, 43_280_000, 210_000_000].map(usageAxisMax)).toEqual([1, 1_000, 1_000_000, 10_000_000, 50_000_000, 300_000_000])
  for (let peak = 1; peak < 1e9; peak = Math.ceil(peak * 1.37)) {
    expect(usageAxisMax(peak)).toBeGreaterThanOrEqual(peak)
    expect(usageAxisMax(peak)).toBeLessThan(peak * 2)
  }
})

test('weeks start on Monday and months on the 1st across historical timezone changes', () => {
  const result = globalThis.Bun.spawnSync({
    cmd: [globalThis.process.execPath, '-e', `
      import { usageBuckets, formatUsageDate } from ${JSON.stringify(new globalThis.URL('./usageDaily.ts', import.meta.url).pathname)}
      const days = ['2011-12-25', '2011-12-26', '2011-12-29', '2011-12-30', '2011-12-31', '2012-01-01', '2012-01-02', '2012-01-03'].map((date) => ({ date, usage: { output_tokens: 1 } }))
      const ranges = (unit) => usageBuckets(days, unit).map((bucket) => [bucket.start, bucket.end, bucket.usage.output_tokens])
      process.stdout.write(JSON.stringify({ weeks: ranges('week'), months: ranges('month'), label: formatUsageDate('2011-12-30') }))
    `],
    env: { ...globalThis.process.env, TZ: 'Pacific/Apia' },
    timeout: 5000,
  })
  expect(result.exitCode).toBe(0)
  const actual = JSON.parse(new globalThis.TextDecoder().decode(result.stdout))
  expect(actual.weeks).toEqual([
    ['2011-12-25', '2011-12-25', 1],
    ['2011-12-26', '2012-01-01', 5],
    ['2012-01-02', '2012-01-03', 2],
  ])
  expect(actual.months).toEqual([
    ['2011-12-25', '2011-12-31', 5],
    ['2012-01-01', '2012-01-03', 3],
  ])
  expect(actual.label).toContain('30')
})

import { expect, test } from 'bun:test'
import { buildPricingIndex, priceModels } from './usageCost'

test('historical Codex usage keeps its price and label after the model leaves the picker', () => {
  const pricing = buildPricingIndex([{
    value: 'openai/gpt-6.1-sol',
    pricing: { input: 0.000002, output: 0.00001, cacheRead: 0, cacheWrite: 0 },
  }])
  const usage = { input_tokens: 500000, output_tokens: 100000 }
  const { rows, summary } = priceModels([
    { agent: 'codex', model: 'gpt-6.1-sol', usage },
    { agent: 'opencode', model: 'openrouter/openai/gpt-6.1-sol', usage },
    { agent: 'codex', model: 'gpt-6.1-sol/high', usage },
    { agent: 'opencode', model: 'openai/gpt-6.1-sol:free', usage },
    { agent: 'codex', model: 'gpt-unknown', usage },
    { agent: 'opencode', model: 'other/gpt-6.1-sol', usage },
  ], pricing)
  expect(rows.slice(0, 3).map((row) => row.label)).toEqual(['GPT-6.1 Sol', 'GPT-6.1 Sol', 'GPT-6.1 Sol'])
  expect(summary).toEqual({ total: 6, priced: 3, unpriced: 3 })
})

test('Claude usage prices canonical and dated models outside the current picker', () => {
  const pricing = buildPricingIndex([
    { value: 'anthropic/claude-opus-5.6', pricing: { input: 0.000004, output: 0.00002, cacheRead: 0, cacheWrite: 0 } },
    { value: 'anthropic/claude-sonnet-4.5', pricing: { input: 0.000003, output: 0.000015, cacheRead: 0, cacheWrite: 0 } },
    { value: 'anthropic/claude-fable-5', pricing: { input: 0.00001, output: 0.00005, cacheRead: 0, cacheWrite: 0 } },
  ])
  const usage = { input_tokens: 1_000_000, output_tokens: 0 }
  const { rows, summary } = priceModels([
    { agent: 'claude', model: 'claude-opus-5-6', usage },
    { agent: 'claude', model: 'claude-sonnet-4-5-20250929', usage },
    { agent: 'opencode', model: 'openrouter/anthropic/Claude-Sonnet-4-5@20250929', usage },
    { agent: 'claude', model: 'claude-fable-5[1m]', usage },
    { agent: 'opencode', model: 'openrouter/anthropic/claude-sonnet-4.5', usage },
    { agent: 'opencode', model: 'other/claude-sonnet-4.5', usage },
  ], pricing)
  expect(rows.map((row) => row.cost)).toEqual([4, 3, 3, 10, 3, null])
  expect(summary).toEqual({ total: 23, priced: 5, unpriced: 1 })
})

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

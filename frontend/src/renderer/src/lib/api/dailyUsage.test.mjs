import { afterEach, expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import { fixture, replace, restoreCloudApiGlobals } from './cloudTestFixture'

afterEach(restoreCloudApiGlobals)

test('all time on a server from before it charts that server’s year from the first day of use', async () => {
  const { api } = fixture()
  api.setApiServerMode('local')
  api.setApiBaseUrl('http://127.0.0.1:5299')
  const history = Array.from({ length: 400 }, (_, index) => ({
    date: new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10),
    usage: index < 390 ? {} : { input_tokens: 5, output_tokens: 1 },
  }))
  const requests = []
  // The older server's contract: days must be a positive integer, capped at a year.
  replace('fetch', async (url) => {
    const days = new URL(url).searchParams.get('days')
    requests.push(days)
    return /^[1-9]\d*$/.test(days)
      ? Response.json({ days: history.slice(-Math.min(Number(days), 365)) })
      : Response.json({ error: 'days must be a positive integer' }, { status: 400 })
  })
  const days = await new QueryClient().fetchQuery(api.dailyUsageQuery({ days: 'all' }))
  expect(requests).toEqual(['all', '365'])
  expect(days).toEqual(history.slice(390))
})

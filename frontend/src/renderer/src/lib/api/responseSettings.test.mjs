import { afterEach, expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import { fixture, replace, restoreCloudApiGlobals } from './cloudTestFixture'

afterEach(restoreCloudApiGlobals)

test('verbosity saves target the displayed workspace and survive a late refresh', async () => {
  const { api } = fixture()
  const origin = 'http://127.0.0.1:5299'
  api.setApiBaseUrl(origin)
  api.setApiServerMode('local')
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const local = api.responseSettings('local', 'local')
  const cloud = api.responseSettings('account', 'attached')
  const slow = Promise.withResolvers()
  const started = Promise.withResolvers()
  const firstSave = Promise.withResolvers()
  const requests = []
  replace('fetch', async (url, init) => {
    expect(String(url)).toBe(origin + '/v1/settings/response')
    const workspace = new Headers(init.headers).get('X-Jaz-Cloud-Workspace')
    requests.push([init.method ?? 'GET', workspace])
    if (init.method === 'PUT') {
      const body = JSON.parse(init.body)
      if (body.response_verbosity === 'balanced') {
        started.resolve()
        await firstSave.promise
      }
      return Response.json(body)
    }
    if (workspace === 'attached') return slow.promise
    return Response.json({ response_verbosity: 'concise' })
  })
  await client.fetchQuery(local.query)
  const refresh = client.prefetchQuery(cloud.query)
  api.setApiWorkspaceID('another-workspace')
  const save = (value) => client.getMutationCache().build(client, cloud.save).execute(value)
  const first = save('balanced')
  const last = save('detailed')
  await started.promise
  expect(requests).toEqual([['GET', 'local'], ['GET', 'attached'], ['PUT', 'attached']])
  firstSave.resolve()
  await Promise.all([first, last])
  slow.resolve(Response.json({ response_verbosity: 'balanced' }))
  await refresh
  expect(requests.slice(3)).toEqual([['PUT', 'attached']])
  expect(client.getQueryData(local.query.queryKey)).toEqual({ response_verbosity: 'concise' })
  expect(client.getQueryData(cloud.query.queryKey)).toEqual({ response_verbosity: 'detailed' })
  client.clear()
})

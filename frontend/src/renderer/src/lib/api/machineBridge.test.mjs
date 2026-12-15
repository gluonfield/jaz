import { afterEach, expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import { fixture, replace, restoreCloudApiGlobals } from './cloudTestFixture'

afterEach(restoreCloudApiGlobals)

function setupApi() {
  const { api } = fixture()
  api.setApiServerMode('local')
  api.setApiBaseUrl('http://127.0.0.1:5299')
  api.setApiAuthToken('http://127.0.0.1:5299', 'local-secret')
  return api
}

const scope = { account: 'first', workspaceID: 'workspace-a' }

test('the machine and folder grant cache belongs to the displayed account', async () => {
  const api = setupApi()
  api.setApiWorkspaceID('workspace-b')
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  const requests = []
  replace('fetch', async (url, init) => {
    const headers = new Headers(init.headers)
    const target = new URL(url)
    requests.push([init.method ?? 'GET', target.pathname, headers.get('X-Jaz-Cloud-Workspace')])
    return target.pathname.endsWith('/folder')
      ? Response.json({ grant_id: 'repo', mode: 'rw', path: target.searchParams.get('path') })
      : Response.json({ device_id: 'mac-a', config: { enabled: true } })
  })
  const second = { ...scope, account: 'second' }
  const status = await client.fetchQuery(api.machineBridgeQuery(scope))
  const folder = await client.fetchQuery(api.machineFolderQuery(scope, '/work'))
  expect(status.device_id).toBe('mac-a')
  expect(folder.grant_id).toBe('repo')
  expect(client.getQueryData(api.machineBridgeQuery(second).queryKey)).toBeUndefined()
  expect(client.getQueryData(api.machineFolderQuery(second, '/work').queryKey)).toBeUndefined()
  const mutation = client.getMutationCache().build(client, api.machineBridgeMutation(scope))
  await mutation.execute({ directory: folder.path })
  expect(client.getQueryData(api.machineFolderQuery(scope, '/work').queryKey)).toBeUndefined()
  expect(client.getQueryData(api.machineBridgeQuery(second).queryKey)).toBeUndefined()
  expect(requests).toEqual([
    ['GET', '/v1/cloud/machine-bridge', 'workspace-a'],
    ['GET', '/v1/cloud/machine-bridge/folder', 'workspace-a'],
    ['PATCH', '/v1/cloud/machine-bridge', 'workspace-a'],
  ])
  client.clear()
})

test('machineBridgeQuery fetches status and normalizes nullable fields', async () => {
  const api = setupApi()
  let seenAuth = ''
  replace('fetch', async (url, init) => {
    expect(String(url)).toBe('http://127.0.0.1:5299/v1/cloud/machine-bridge')
    seenAuth = new Headers(init?.headers).get('Authorization') ?? ''
    return Response.json({
      device_id: 'jaz-abc123',
      connected: true,
      cloud_url: 'https://cloud.jaz.example',
      config: {
        enabled: true,
        display_name: 'Studio Mac',
        grants: null,
        allow_exec: false,
      },
    })
  })

  const status = await api.machineBridgeQuery(scope).queryFn({})
  expect(seenAuth).toBe('Bearer local-secret')
  expect(status).toEqual({
    device_id: 'jaz-abc123',
    connected: true,
    cloud_url: 'https://cloud.jaz.example',
    last_connected_at: null,
    last_error: '',
    missing_folders: [],
    config: {
      enabled: true,
      display_name: 'Studio Mac',
      grants: [],
      allow_exec: false,
    },
  })
})

test('saving machine settings cancels stale grant reads and propagates validation errors', async () => {
  const api = setupApi()
  const requests = []
  const client = new QueryClient()
  const update = (config) => client.getMutationCache().build(client, api.machineBridgeMutation(scope)).execute(config)
  const stale = Promise.withResolvers()
  replace('fetch', async (url, init) => {
    if (!init?.body) return stale.promise
    const body = JSON.parse(String(init?.body ?? '{}'))
    expect(new Headers(init?.headers).get('X-Jaz-Cloud-Workspace')).toBe('workspace-a')
    requests.push({ url: String(url), method: init?.method, body })
    if (body.grants?.[0]?.root_path === '/missing') {
      return Response.json({ error: 'invalid_request: folder "/missing": no such file or directory' }, { status: 400 })
    }
    return Response.json({
      device_id: 'jaz-abc123',
      connected: true,
      cloud_url: 'https://cloud.jaz.example',
      last_connected_at: '2026-11-23T12:00:00Z',
      config: body,
    })
  })

  const query = api.machineBridgeQuery(scope)
  const pending = client.fetchQuery(query).catch(() => undefined)
  const saved = await update({
    enabled: true,
    display_name: 'Office Mac',
    allow_exec: true,
    grants: [{ id: 'work', root_path: '/Users/dev/work', mode: 'rw' }],
  })
  expect(requests[0]).toEqual({
    url: 'http://127.0.0.1:5299/v1/cloud/machine-bridge',
    method: 'PUT',
    body: {
      enabled: true,
      display_name: 'Office Mac',
      allow_exec: true,
      grants: [{ id: 'work', root_path: '/Users/dev/work', mode: 'rw' }],
    },
  })
  stale.resolve(Response.json({ config: { enabled: true, grants: [{ id: 'revoked' }] } }))
  await pending
  expect(client.getQueryData(query.queryKey)).toEqual(saved)
  expect(saved.config.allow_exec).toBe(true)
  expect(saved.last_connected_at).toBe('2026-11-23T12:00:00Z')

  await expect(update({
    enabled: true,
    display_name: 'Office Mac',
    allow_exec: false,
    grants: [{ id: 'bad', root_path: '/missing', mode: 'ro' }],
  })).rejects.toThrow('folder "/missing"')
  client.clear()
})

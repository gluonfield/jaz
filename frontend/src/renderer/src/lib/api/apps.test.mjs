import { expect, spyOn, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import { appPreviewQuery, appsQuery, saveApp, savedApp } from '@/lib/api/apps'

const thread = 'thread-1'
const report = { title: 'Report', kind: 'document', entry: 'index.md', markdown: '# Report', source_thread_id: thread, source_key: '/work/report.md' }

// A library that adds an app for every POST, as a server without its own guard would.
function library() {
  const apps = []
  const requests = []
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
    const { pathname } = new URL(url)
    const method = init.method ?? 'GET'
    const id = pathname.split('/')[3]
    requests.push(`${method} ${pathname}`)
    if (method === 'GET') return Response.json({ apps })
    const body = JSON.parse(init.body)
    let app = apps.find((candidate) => candidate.id === id)
    if (!app) apps.push(app = { id: `app-${apps.length + 1}`, status: 'active' })
    Object.assign(app, body)
    return Response.json({ app })
  })
  return { apps, requests, fetch }
}

test('a saved document is found by its thread and path, and saving it again updates that app', async () => {
  const { apps, requests, fetch } = library()
  const client = new QueryClient()
  const list = appsQuery({ scope: 'mine', sourceThreadId: thread })
  const saved = async () => {
    await client.invalidateQueries(list)
    return savedApp(await client.fetchQuery(list), thread, report.source_key)
  }
  try {
    expect(await saved()).toBeUndefined()

    const first = await saveApp(report)
    expect(requests.at(-1)).toBe('POST /v1/apps')
    const app = await saved()
    expect(app.id).toBe(first.id)
    expect(savedApp([app], 'thread-2', report.source_key)).toBeUndefined()
    expect(savedApp([app], thread, '/work/other.md')).toBeUndefined()

    const updated = await saveApp({ ...report, markdown: '# Report\n\nEdited.' }, app.id)
    expect(requests.at(-1)).toBe(`PUT /v1/apps/${app.id}`)
    expect(updated.markdown).toBe('# Report\n\nEdited.')
    expect(apps).toHaveLength(1)
    expect((await saved()).id).toBe(app.id)
  } finally {
    client.clear()
    fetch.mockRestore()
  }
})

test('a preview does not cache a newer bundle under the requested digest', async () => {
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({
    ticket: 'current',
    app_id: 'app-1',
    bundle_sha256: 'new-digest',
    entry_path: 'index.html',
  }))
  const client = new QueryClient()
  const preview = appPreviewQuery({ id: 'app-1', bundle_sha256: 'old-digest', updated_at: '' })
  try {
    await expect(client.fetchQuery(preview)).rejects.toThrow('This app changed')
    expect(client.getQueryData(preview.queryKey)).toBeUndefined()
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally {
    client.clear()
    fetch.mockRestore()
  }
})

test('saving an oversized page stops before decoding it for the artifact API', async () => {
  const html = new Blob([new Uint8Array(11 << 20)])
  const decode = spyOn(html, 'text')
  await expect(saveApp({ title: 'Large', kind: 'artifact', entry: 'index.html', html })).rejects.toThrow('10 MiB')
  expect(decode).not.toHaveBeenCalled()
})

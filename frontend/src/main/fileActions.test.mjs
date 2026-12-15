import { afterAll, beforeEach, expect, mock, test } from 'bun:test'
import { serve } from 'bun'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

if (process.env.JAZ_FILE_ACTIONS_TEST_CHILD === '1') {
  const runs = fileURLToPath(new URL('../../../runs/', import.meta.url))
  mkdirSync(runs, { recursive: true })
  const directory = mkdtempSync(join(runs, 'file-actions-test-'))
  process.env.TMPDIR = directory
  process.env.TEMP = directory
  process.env.TMP = directory
  const target = join(directory, 'report.md')
  writeFileSync(target, '# Report')
  const handlers = new Map()
  const revealed = []
  const requests = []
  let probe = 'local'
  let fileStatus = 200
  let replaceConnection = false
  let redirects = 0
  const other = serve({ port: 0, fetch: () => {
    redirects += 1
    return new Response('unexpected')
  } })
  const backend = serve({ port: 0, async fetch(request) {
    requests.push(request)
    if (request.headers.get('Authorization') !== 'Bearer device-token') return new Response(null, { status: 401 })
    const url = new URL(request.url)
    if (replaceConnection === true || (replaceConnection === 'file' && url.pathname.endsWith('/file'))) active = { ...active, revision: active.revision + 1 }
    const probeID = /^\/v1\/local\/file-reveal-proof\/([0-9a-f]{32})$/.exec(url.pathname)?.[1]
    if (probeID) {
      if (probe === 'redirect') return Response.redirect(other.url)
      if (probe !== 'local') return new Response('another machine')
      const secret = await readFile(join(directory, 'jaz-file-access-' + probeID, 'probe'))
      return new Response(createHash('sha256').update(secret).digest('hex'))
    }
    if (url.pathname !== '/v1/sessions/thread/file') return new Response(null, { status: 404 })
    if (fileStatus !== 200) return Response.json({
      code: fileStatus === 400 ? 'outside_session_roots' : 'not_found',
    }, { status: fileStatus })
    return Response.json({ path: target })
  } })
  let active
  mock.module('electron', () => ({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    shell: { showItemInFolder: (path) => revealed.push(path) },
  }))
  const { installFileActions } = await import('./fileActions')
  installFileActions({
    authorize: (event) => {
      if (!event.trusted) throw new Error('Untrusted renderer')
      return { document: 1 }
    },
    current: () => active,
  })
  const invoke = (action, path = target, event = { trusted: true }, url = active.url) => handlers.get('jaz:file-actions')(event, action, url, 'thread', path)
  beforeEach(() => {
    active = { phase: 'connected', revision: 1, url: backend.url.origin, session: { token: 'device-token' } }
    probe = 'local'
    fileStatus = 200
    replaceConnection = false
    revealed.length = 0
    requests.length = 0
  })
  afterAll(() => {
    backend.stop(true)
    other.stop(true)
    mock.restore()
    rmSync(directory, { recursive: true, force: true })
  })

  test('proves local filesystem access and reveals the server-resolved file', async () => {
    expect(await invoke('canReveal')).toBe(true)
    await invoke('reveal', 'relative.md')
    expect(revealed).toEqual([target])
    expect(new URL(requests.at(-1).url).searchParams.get('path')).toBe('relative.md')
    expect(readdirSync(directory)).toEqual(['report.md'])
  })

  test('a loopback tunnel cannot reveal a coincidentally matching local path', async () => {
    probe = 'remote'
    fileStatus = 400
    expect(await invoke('canReveal')).toBe(false)
    await expect(invoke('reveal')).rejects.toThrow('local server')
    expect(revealed).toEqual([])
    expect(readdirSync(directory)).toEqual(['report.md'])
  })

  test('reveals an external file only after the local backend confirms a root denial', async () => {
    fileStatus = 400
    await invoke('reveal', target)
    expect(revealed).toEqual([target])
    for (const path of ['report.md', directory, join(directory, 'missing.pdf'), '//remote/share/report.md']) {
      await expect(invoke('reveal', path)).rejects.toThrow('could not be located on this machine')
    }
    fileStatus = 404
    await expect(invoke('reveal', target)).rejects.toThrow('no longer available')
    expect(revealed).toEqual([target])
  })

  test('a local fallback rejects a file addressed through a symlinked directory', async () => {
    fileStatus = 400
    const alias = join(directory, 'alias')
    symlinkSync(directory, alias, process.platform === 'win32' ? 'junction' : 'dir')
    try {
      await expect(invoke('reveal', join(alias, 'report.md'))).rejects.toThrow('could not be located on this machine')
      expect(revealed).toEqual([])
    } finally {
      rmSync(alias)
    }
  })

  test('fails closed after connection replacement or a third-party redirect', async () => {
    replaceConnection = true
    await expect(invoke('reveal')).rejects.toThrow('connection changed')
    replaceConnection = 'file'
    await expect(invoke('reveal')).rejects.toThrow('connection changed')
    replaceConnection = false
    probe = 'redirect'
    expect(await invoke('canReveal')).toBe(false)
    expect(redirects).toBe(0)
    expect(revealed).toEqual([])
    expect(readdirSync(directory)).toEqual(['report.md'])
  })

  test('remote origins and untrusted callers cannot probe local paths', async () => {
    active = { ...active, url: 'https://remote.example' }
    expect(await invoke('canReveal')).toBe(false)
    await expect(invoke('reveal', target, { trusted: false })).rejects.toThrow('Untrusted renderer')
    expect(requests).toEqual([])
    expect(revealed).toEqual([])
  })

  test('a queued action from another backend is rejected before probing the current local backend', async () => {
    await expect(invoke('reveal', target, { trusted: true }, 'https://previous.example')).rejects.toThrow('connection changed')
    expect(requests).toEqual([])
    expect(revealed).toEqual([])
  })
} else {
  test('native file actions', () => {
    const result = spawnSync(process.execPath, ['test', fileURLToPath(import.meta.url)], {
      env: { ...process.env, JAZ_FILE_ACTIONS_TEST_CHILD: '1' },
      encoding: 'utf8',
    })
    if (result.status !== 0) throw new Error(result.stdout + result.stderr)
  })
}

import { afterEach, expect, test } from 'bun:test'
import { createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { build } from 'bun'
import { createRequire } from 'node:module'
import * as React from 'react'

const bundle = await build({
  entrypoints: ['cloud-account-fixture'],
  target: 'browser',
  format: 'cjs',
  external: ['react', '@tanstack/react-query'],
  define: { 'import.meta.env': '{}' },
  plugins: [{
    name: 'cloud-account-fixture',
    setup(builder) {
      builder.onResolve({ filter: /^cloud-account-fixture$/ }, () => ({ path: 'entry', namespace: 'fixture' }))
      builder.onResolve({ filter: /^\//, namespace: 'fixture' }, (args) => ({ path: args.path, namespace: 'file' }))
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
        contents: [
          `export * from ${JSON.stringify(new URL('./connection.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./cloudAccount.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./cloudSession.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./workspaceNavigation.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./api/client.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./api/cloudAuth.ts', import.meta.url).pathname)}`,
          `export { getPrimaryBot } from ${JSON.stringify(new URL('./api/bots.ts', import.meta.url).pathname)}`,
          `export { pluginCatalogQuery } from ${JSON.stringify(new URL('./api/plugins.ts', import.meta.url).pathname)}`,
          `export { sidebarSessionsQuery } from ${JSON.stringify(new URL('./api/sessions.ts', import.meta.url).pathname)}`,
          `export { queryClient } from ${JSON.stringify(new URL('./query/queryClient.ts', import.meta.url).pathname)}`,
          `export { keys } from ${JSON.stringify(new URL('./query/keys.ts', import.meta.url).pathname)}`,
        ].join('\n'),
        loader: 'ts',
      }))
    },
  }],
})
if (!bundle.success) {
  throw new AggregateError(bundle.logs)
}
const evaluate = new Function('require', 'module', 'exports', await bundle.outputs[0].text())
const require = createRequire(import.meta.url)
const originals = new Map()
let activeModule

function replace(name, value) {
  if (!originals.has(name)) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  }
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
}

afterEach(async () => {
  if (activeModule) {
    await activeModule.signOutCloudAccount().catch(() => {})
    activeModule.disconnectBackend()
  }
  activeModule = undefined
  for (const [name, descriptor] of originals) {
    if (descriptor) {
      Object.defineProperty(globalThis, name, descriptor)
    } else {
      delete globalThis[name]
    }
  }
  originals.clear()
})

async function settle() {
  for (let i = 0; i < 30; i += 1) {
    await Promise.resolve()
  }
}

async function fixture({
  localEnabled = true,
  cloudUrl = '',
  cloudStatusResponse = { active_workspace_id: 'local', connected: false, status: 'disconnected', workspaces: [] },
  onLocalCloudConnect,
  onLocalCloudSwitch,
  onLocalCloudDisconnect,
  onLocalCloudSync,
  onLocalPlugins,
  onLocalRequest,
  stored = new Map(),
  onCloudAuthMe,
  orgIdentity,
} = {}) {
  const sessionStored = new Map()
  const openedExternal = []
  let oidcBeginCalls = 0
  let oidcCallbackHandler = null
  const loc = new URL('http://localhost/')
  let snapshot = { revision: 0, phase: 'initial', url: '', session: null, error: null, localPending: false }
  const session = {
    read: () => ({ document: 1, owner: true, snapshot }),
    subscribe: () => () => {},
    update(request) {
      snapshot = request.operation === 'begin'
        ? { ...snapshot, revision: snapshot.revision + 1, phase: 'pending', url: request.url, session: null }
        : request.operation === 'commit'
          ? { ...snapshot, revision: snapshot.revision + 1, phase: 'connected', session: request.session }
          : { ...snapshot, revision: snapshot.revision + 1, phase: 'blocked', session: null, error: request.error }
      return snapshot
    },
    async local() {
      return { url: 'http://127.0.0.1:5299', token: 'local-bearer', remembered: false }
    },
  }
  replace('window', {
    location: {
      href: loc.href,
      origin: loc.origin,
      pathname: loc.pathname,
      search: loc.search,
      hash: loc.hash,
      assign(target) {
        openedExternal.push(String(target))
      },
    },
    history: { state: null, replaceState() {} },
    addEventListener() {},
    open(target) {
      openedExternal.push(String(target))
    },
    jaz: {
      apiBaseUrl: 'http://127.0.0.1:5299',
      cloudUrl,
      localEnabled,
      windowKind: 'main',
      connectionSession: session,
      startLocalBackend: async () => ({ ok: true, url: 'http://127.0.0.1:5299', key: 'local-key' }),
      beginOidcSignIn: async () => {
        oidcBeginCalls += 1
        return { redirectUri: 'http://127.0.0.1:45555/auth/callback' }
      },
      onOidcCallback: (handler) => {
        oidcCallbackHandler = handler
        return () => {
          if (oidcCallbackHandler === handler) oidcCallbackHandler = null
        }
      },
      openExternalURL: (target) => openedExternal.push(String(target)),
    },
  })
  replace('localStorage', {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: (key) => stored.delete(key),
  })
  replace('sessionStorage', {
    getItem: (key) => sessionStored.get(key) ?? null,
    setItem: (key, value) => sessionStored.set(key, value),
    removeItem: (key) => sessionStored.delete(key),
  })
  window.localStorage = localStorage
  window.sessionStorage = sessionStorage
  replace('setTimeout', () => 1)
  replace('clearTimeout', () => {})
  replace('fetch', async (url, init) => {
    const target = new URL(String(url))
    if (target.origin === 'http://127.0.0.1:5299') {
      if (target.pathname === '/.well-known/jaz-server') {
        return Response.json({ ok: true, mode: 'local', auth: 'none', capabilities: { session_file_read: true } })
      }
      if (target.pathname === '/health') {
        return Response.json({ ok: true, auth_required: false })
      }
      if (target.pathname === '/v1/cloud/status') {
        return Response.json(typeof cloudStatusResponse === 'function' ? cloudStatusResponse() : cloudStatusResponse)
      }
      if (target.pathname === '/v1/cloud/connect' && onLocalCloudConnect) {
        return onLocalCloudConnect(init)
      }
      if (target.pathname === '/v1/cloud/switch' && onLocalCloudSwitch) {
        return onLocalCloudSwitch(init)
      }
      if (target.pathname === '/v1/cloud/disconnect') {
        return onLocalCloudDisconnect
          ? onLocalCloudDisconnect(init)
          : Response.json({ active_workspace_id: 'local', connected: false, status: 'disconnected', workspaces: [] })
      }
      if (target.pathname === '/v1/cloud/sync' && onLocalCloudSync) {
        return onLocalCloudSync(init)
      }
      if (target.pathname === '/v1/plugins' && onLocalPlugins) {
        return onLocalPlugins(init)
      }
      if (onLocalRequest) return onLocalRequest(target, init)
      throw new Error(`Unexpected local request ${target.pathname}`)
    }
    if (target.pathname === '/.well-known/jaz-server') {
      return Response.json({
        ok: true,
        mode: 'cloud',
        auth: 'oidc',
        oidc_login_url: '/v1/auth/login',
        capabilities: { spaces: true, connected_machines: true, cloud_instructions: true },
      })
    }
    if (target.pathname === '/v1/auth/me' && onCloudAuthMe) {
      return onCloudAuthMe(init)
    }
    if (target.pathname === '/v1/auth/logout') {
      return new Response(null, { status: 204 })
    }
    throw new Error(`Desktop should never send API requests directly to ${url}`)
  })

  const module = { exports: {} }
  evaluate(
    (name) => {
      if (name === 'react') {
        return { ...React, useSyncExternalStore: (_sub, snap) => snap(), useEffect: (effect) => effect() }
      }
      if (name === '@tanstack/react-query') {
        return { ...require(name), useQuery: (options) => ({ data: options.enabled ? orgIdentity : undefined }) }
      }
      return require(name)
    },
    module,
    module.exports,
  )
  activeModule = module.exports
  await settle()
  return {
    mod: activeModule,
    stored,
    sessionStored,
    openedExternal,
    oidcBeginCalls: () => oidcBeginCalls,
    triggerOidcCallback: (url) => oidcCallbackHandler?.(url),
  }
}

test('Desktop Cloud OIDC hands PKCE code to local Go backend /v1/cloud/connect without storing secrets in localStorage', async () => {
  const cloudUrl = 'https://jaz-cloud.example'
  const acmeWorkspace = {
    id: 'ws_acme',
    url: cloudUrl,
    org_id: 'org_acme',
    org_name: 'Acme Cloud',
    email: 'member@acme.example',
    display_name: 'Alex',
    role: 'admin',
    last_sync_at: '2026-11-22T18:00:00Z',
  }
  let connectPayload = null
  let disconnectCalls = 0
  let syncCalls = 0

  const f = await fixture({
    onLocalCloudConnect: (init) => {
      connectPayload = JSON.parse(String(init.body))
      return Response.json({
        active_workspace_id: 'ws_acme',
        connected: true,
        status: 'connected',
        url: cloudUrl,
        oidc_login_url: '/v1/auth/login',
        last_sync_at: '2026-11-22T18:00:00Z',
        user: {
          id: 'usr_1',
          org_id: 'org_acme',
          org_name: 'Acme Cloud',
          email: 'member@acme.example',
          display_name: 'Alex',
          role: 'admin',
        },
        capabilities: { spaces: true },
        workspaces: [acmeWorkspace],
      })
    },
    onLocalCloudSync: () => {
      syncCalls += 1
      return Response.json({
        active_workspace_id: 'ws_acme',
        connected: true,
        status: 'connected',
        url: cloudUrl,
        last_sync_at: '2026-11-22T18:05:00Z',
        user: { id: 'usr_1', org_id: 'org_acme', org_name: 'Acme Cloud', email: 'member@acme.example', display_name: 'Alex', role: 'admin' },
        workspaces: [{ ...acmeWorkspace, last_sync_at: '2026-11-22T18:05:00Z' }],
      })
    },
    onLocalCloudDisconnect: () => {
      disconnectCalls += 1
      return Response.json({ active_workspace_id: 'local', connected: false, status: 'disconnected', workspaces: [] })
    },
  })

  expect(f.mod.useConnection()).toMatchObject({ status: 'connected', url: 'http://127.0.0.1:5299', mode: 'local' })
  expect(f.mod.currentCloudAccount()).toMatchObject({ status: 'disconnected', activeWorkspaceId: 'local', workspaces: [] })

  expect(await f.mod.attachCloudSignIn(cloudUrl)).toBeNull()
  expect(f.oidcBeginCalls()).toBe(1)
  const loginUrl = new URL(f.openedExternal[0])
  const state = loginUrl.searchParams.get('state')
  const pending = JSON.parse(f.sessionStored.get('jaz.oidc.pending'))

  f.triggerOidcCallback(`jaz://auth/callback#code=attach-code-1&state=${state}`)
  await settle()

  expect(connectPayload).toEqual({
    url: cloudUrl,
    code: 'attach-code-1',
    code_verifier: pending.codeVerifier,
  })
  expect([...f.stored.keys()].filter((k) => k.includes('cloudAccount'))).toEqual([])
  expect(f.mod.currentCloudAccount()).toMatchObject({
    status: 'connected',
    activeWorkspaceId: 'ws_acme',
    url: cloudUrl,
    lastSyncAt: '2026-11-22T18:00:00Z',
    user: { id: 'usr_1', org_name: 'Acme Cloud' },
  })
  expect(f.mod.currentCloudAccount().workspaces).toEqual([acmeWorkspace])

  expect(await f.mod.syncCloudAccount()).toBeNull()
  expect(syncCalls).toBe(1)
  expect(f.mod.currentCloudAccount().lastSyncAt).toBe('2026-11-22T18:05:00Z')

  await f.mod.signOutCloudAccount()
  expect(disconnectCalls).toBe(1)
  expect(f.mod.currentCloudAccount()).toMatchObject({
    status: 'disconnected',
    activeWorkspaceId: 'local',
    workspaces: [],
  })
  expect(f.mod.useConnection()).toMatchObject({ status: 'connected', mode: 'local' })
})

test('Signing in again to the same Desktop workspace cancels an old plugin request and refreshes its catalog', async () => {
  const url = 'https://workspace.example'
  const workspace = { id: 'ws_example', url, org_id: 'org_example' }
  const other = { ...workspace, id: 'ws_other', url: 'https://other.example', org_name: 'Other server' }
  const status = { active_workspace_id: workspace.id, connected: true, status: 'connected', url, workspaces: [workspace, other] }
  let oldRequest
  const f = await fixture({
    cloudStatusResponse: status,
    orgIdentity: { org_id: 'org_example', org_name: 'Current server' },
    onLocalCloudConnect: () => Response.json(status),
    onLocalPlugins: ({ signal }) => {
      if (oldRequest) return Response.json({ plugins: [{ id: 'fresh' }] })
      oldRequest = signal
      return new Promise((resolve) => {
        signal?.addEventListener('abort', () => resolve(new Response(null, { status: 401 })), { once: true })
      })
    },
  })
  const { pluginCatalogQuery, queryClient } = f.mod
  const pending = queryClient.fetchQuery(pluginCatalogQuery).catch(() => undefined)
  expect(oldRequest?.aborted).toBe(false)

  expect(await f.mod.attachCloudSignIn(url)).toBeNull()
  const state = new URL(f.openedExternal[0]).searchParams.get('state')
  expect(await f.mod.completeOidcCallback(`jaz://auth/callback#code=new-code&state=${state}`)).toBeNull()

  expect(oldRequest?.aborted).toBe(true)
  await pending
  expect(f.mod.currentCloudAccount()).toMatchObject({
    activeWorkspaceId: workspace.id,
    status: 'connected',
    error: null,
  })
  expect(f.mod.useCloudSession().workspaces.map((entry) => entry.org_name)).toEqual(['Current server', 'Other server'])
  expect((await queryClient.fetchQuery(pluginCatalogQuery)).plugins).toEqual([{ id: 'fresh' }])
})

test('Desktop account selection replaces the sidebar list for another identity in the same organization', async () => {
  const url = 'https://workspace.example'
  const other = { id: 'other', url, org_id: 'org_example', display_name: 'Alex' }
  const owner = { ...other, id: 'owner' }
  const status = (workspace) => ({ active_workspace_id: workspace.id, connected: true, url, workspaces: [workspace] })
  const ownedThread = { id: 'private-thread', slug: 'private-thread', title: 'Private chat', backend: 'cloud' }
  const previousThread = { id: 'previous-thread', slug: 'previous-thread', title: 'Previous chat', backend: 'cloud' }
  const f = await fixture({
    cloudStatusResponse: status(other),
    onLocalCloudConnect: ({ body }) => {
      expect(JSON.parse(body).code).toBe('owner-code')
      return Response.json(status(owner))
    },
    onLocalRequest: (target, init) => {
      expect(target.pathname).toBe('/v1/sessions')
      const workspace = new Headers(init.headers).get('X-Jaz-Cloud-Workspace')
      expect([other.id, owner.id]).toContain(workspace)
      return Response.json({ sessions: workspace === owner.id ? [ownedThread] : [previousThread] })
    },
  })
  const { queryClient, sidebarSessionsQuery } = f.mod
  expect(await queryClient.fetchQuery(sidebarSessionsQuery)).toEqual([previousThread])

  expect(await f.mod.attachCloudSignIn(url, '/v1/auth/login')).toBeNull()
  const login = new URL(f.openedExternal[0])
  expect(login.searchParams.get('prompt')).toBe('select_account')
  expect(login.searchParams.get('client_redirect')).toBe('http://127.0.0.1:45555/auth/callback')
  const pending = f.mod.peekPendingOidcLogin()
  expect(login.searchParams.get('code_challenge')).toBe(await f.mod.pkceS256Challenge(pending.codeVerifier))
  const state = login.searchParams.get('state')
  expect(await f.mod.completeOidcCallback(`jaz://auth/callback#code=owner-code&state=${state}`)).toBeNull()

  expect(queryClient.getQueryData(sidebarSessionsQuery.queryKey)).toBeUndefined()
  expect(await queryClient.fetchQuery(sidebarSessionsQuery)).toEqual([ownedThread])
})

test('Loading a stored workspace syncs it, so capabilities the server gained since sign-in apply', async () => {
  const stored = { active_workspace_id: 'ws_example', connected: true, workspaces: [{ id: 'ws_example', url: 'https://workspace.example' }], capabilities: { spaces: true } }
  const f = await fixture({
    cloudStatusResponse: stored,
    onLocalCloudSync: () => Response.json({ ...stored, capabilities: { spaces: true, cloud_environments: true } }),
  })
  expect(f.mod.currentCloudAccount().capabilities).toEqual({ spaces: true, cloud_environments: true })
})

test('Sync reloads a rejected session while retaining its selected workspace for sign-in', async () => {
  const workspace = { id: 'ws_example', url: 'https://workspace.example' }
  let connected = true
  const f = await fixture({
    cloudStatusResponse: () => ({
      active_workspace_id: workspace.id,
      connected,
      workspaces: [workspace],
      ...(connected ? {} : { last_error: 'Session expired. Sign in again.' }),
    }),
    onLocalCloudSync: () => {
      connected = false
      return Response.json({ error: 'Unauthorized' }, { status: 401 })
    },
  })
  expect(f.mod.currentCloudAccount().status).toBe('connected')
  await f.mod.syncCloudAccount()
  expect(f.mod.currentCloudAccount()).toMatchObject({
    status: 'disconnected',
    activeWorkspaceId: workspace.id,
    workspaces: [workspace],
    error: 'Session expired. Sign in again.',
  })
})

test('Multi-workspace status, switchWorkspace, and per-workspace signOutCloudAccount(id) keep other Cloud workspaces intact', async () => {
  const wsAcme = {
    id: 'ws_acme',
    url: 'https://acme.jaz.example',
    org_id: 'org_acme',
    org_name: 'Acme Cloud',
    email: 'dev@acme.example',
    display_name: 'Dev',
    role: 'admin',
  }
  const wsPersonal = {
    id: 'ws_personal',
    url: 'https://personal.jaz.example',
    org_id: 'org_personal',
    org_name: 'Personal Cloud',
    email: 'me@personal.example',
    display_name: 'Me',
    role: 'member',
  }

  let workspaces = [wsAcme, wsPersonal]
  let activeId = 'ws_acme'
  const switchPayloads = []
  const disconnectPayloads = []

  const buildStatus = () => {
    const active = workspaces.find((ws) => ws.id === activeId)
    if (!active) {
      return {
        active_workspace_id: 'local',
        connected: false,
        status: 'disconnected',
        workspaces,
      }
    }
    return {
      active_workspace_id: active.id,
      connected: true,
      status: 'connected',
      url: active.url,
      user: {
        id: `usr_${active.id}`,
        org_id: active.org_id,
        org_name: active.org_name,
        email: active.email,
        display_name: active.display_name,
        role: active.role,
      },
      workspaces,
    }
  }

  const f = await fixture({
    cloudStatusResponse: buildStatus(),
    onLocalCloudSwitch: (init) => {
      const body = JSON.parse(String(init.body))
      switchPayloads.push(body)
      activeId = body.workspace_id
      return Response.json(buildStatus())
    },
    onLocalCloudDisconnect: (init) => {
      const body = init.body ? JSON.parse(String(init.body)) : {}
      disconnectPayloads.push(body)
      const targetId = body.workspace_id || activeId
      workspaces = workspaces.filter((ws) => ws.id !== targetId)
      if (activeId === targetId) {
        activeId = workspaces[0]?.id ?? 'local'
      }
      return Response.json(buildStatus())
    },
  })

  expect(f.mod.currentCloudAccount()).toMatchObject({
    status: 'connected',
    activeWorkspaceId: 'ws_acme',
    url: 'https://acme.jaz.example',
  })
  expect(f.mod.currentCloudAccount().workspaces).toHaveLength(2)
  expect(f.mod.useCloudSession()).toMatchObject({
    active: true,
    activeWorkspaceId: 'ws_acme',
    workspaces: [wsAcme, wsPersonal],
  })

  const { queryClient, keys } = f.mod
  const seedWorkspaceCaches = () => {
    queryClient.setQueryData(keys.sidebarSessions, [{ id: 'thr_1' }])
    queryClient.setQueryData([...keys.archivedSessions, ''], { pages: [{ sessions: [{ id: 'thr_arch' }] }] })
    queryClient.setQueryData(keys.session('thr_1'), { id: 'thr_1' })
    queryClient.setQueryData(keys.usageDaily({ days: 30 }, 'UTC'), [])
    queryClient.setQueryData(keys.agentFiles, { files: [] })
    queryClient.setQueryData(keys.projectList, [{ id: 'prj_1', name: 'repo' }])
    queryClient.setQueryData(keys.bots, [{ id: 'bot_1' }])
    queryClient.setQueryData(keys.botActivity('bot_1'), { items: [], owed: [] })
    queryClient.setQueryData(keys.apps({ kind: 'board' }), [{ id: 'brd_1' }])
    queryClient.setQueryData(keys.appBoard('brd_1'), { tiles: [] })
    queryClient.setQueryData(keys.loops, [{ id: 'lp_1' }])
    queryClient.setQueryData(keys.loopDetail('lp_1'), { loop: { id: 'lp_1' }, runs: [], boardIds: [] })
    queryClient.setQueryData(keys.botRoutines('bot_1'), [])
    queryClient.setQueryData(keys.plugins, { plugins: [], sources: [] })
    queryClient.setQueryData(keys.pluginPage('tenders'), { view: '', items: [] })
    queryClient.setQueryData(keys.mcpServers, { servers: [], oauth_redirect_url: '' })
    queryClient.setQueryData(keys.mcpApps, [])
    queryClient.setQueryData(keys.mcpApp('crm', 'show'), '<html/>')
    queryClient.setQueryData(keys.feed, [{ id: 'feed_1' }])
    queryClient.setQueryData(keys.threadSearch('demo', true), [{ thread_id: 'thr_1' }])
    queryClient.setQueryData(keys.connectionSearch('demo'), [{ server_id: 'crm' }])
    queryClient.setQueryData(keys.skills('/repo'), [{ name: 'skill-a' }])
    queryClient.setQueryData(keys.cloudMachines, [{ id: 'mac_1' }])
    queryClient.setQueryData(keys.cloudUsageSummary, { user_spent_usd: 1 })
    queryClient.setQueryData(keys.cloudInstruction('user', 'u1', 'agents'), { body_md: 'hi' })
    // Device-global caches must remain intact across workspace switches.
    queryClient.setQueryData(keys.agentSettings, { default_agent: 'codex' })
    queryClient.setQueryData(keys.browserSettings, { enabled: true })
  }
  seedWorkspaceCaches()

  // Switch to Local workspace: Cloud becomes inactive while preserving both Cloud workspaces.
  expect(await f.mod.switchWorkspace('local')).toBeNull()
  expect(switchPayloads).toEqual([{ workspace_id: 'local' }])
  expect(f.mod.currentCloudAccount()).toMatchObject({
    status: 'disconnected',
    activeWorkspaceId: 'local',
    user: null,
  })
  expect(f.mod.currentCloudAccount().workspaces).toEqual([wsAcme, wsPersonal])
  expect(f.mod.useCloudSession().active).toBe(false)
  expect(f.mod.useHasCloud()).toBe(false)

  expect(queryClient.getQueryData(keys.sidebarSessions)).toBeUndefined()
  expect(queryClient.getQueryData(keys.usageDaily({ days: 30 }, 'UTC'))).toBeUndefined()
  expect(queryClient.getQueryData(keys.agentFiles)).toBeUndefined()
  expect(queryClient.getQueryData([...keys.archivedSessions, ''])).toBeUndefined()
  expect(queryClient.getQueryData(keys.session('thr_1'))).toBeUndefined()
  expect(queryClient.getQueryData(keys.bots)).toBeUndefined()
  expect(queryClient.getQueryData(keys.botActivity('bot_1'))).toBeUndefined()
  expect(queryClient.getQueryData(keys.apps({ kind: 'board' }))).toBeUndefined()
  expect(queryClient.getQueryData(keys.appBoard('brd_1'))).toBeUndefined()
  expect(queryClient.getQueryData(keys.loops)).toBeUndefined()
  expect(queryClient.getQueryData(keys.loopDetail('lp_1'))).toBeUndefined()
  expect(queryClient.getQueryData(keys.botRoutines('bot_1'))).toBeUndefined()
  expect(queryClient.getQueryData(keys.plugins)).toBeUndefined()
  expect(queryClient.getQueryData(keys.pluginPage('tenders'))).toBeUndefined()
  expect(queryClient.getQueryData(keys.mcpServers)).toBeUndefined()
  expect(queryClient.getQueryData(keys.mcpApps)).toBeUndefined()
  expect(queryClient.getQueryData(keys.mcpApp('crm', 'show'))).toBeUndefined()
  expect(queryClient.getQueryData(keys.feed)).toBeUndefined()
  expect(queryClient.getQueryData(keys.threadSearch('demo', true))).toBeUndefined()
  expect(queryClient.getQueryData(keys.connectionSearch('demo'))).toBeUndefined()
  expect(queryClient.getQueryData(keys.skills('/repo'))).toBeUndefined()
  expect(queryClient.getQueryData(keys.projectList)).toBeUndefined()
  expect(queryClient.getQueryData(keys.cloudMachines)).toBeUndefined()
  expect(queryClient.getQueryData(keys.cloudUsageSummary)).toBeUndefined()
  expect(queryClient.getQueryData(keys.cloudInstruction('user', 'u1', 'agents'))).toBeUndefined()
  // Device-global queries stay cached.
  expect(queryClient.getQueryData(keys.agentSettings)).toEqual({ default_agent: 'codex' })
  expect(queryClient.getQueryData(keys.browserSettings)).toEqual({ enabled: true })

  // Switching to another Cloud workspace also discards the previously selected data.
  seedWorkspaceCaches()
  expect(await f.mod.switchWorkspace('ws_personal')).toBeNull()
  expect(f.mod.currentCloudAccount()).toMatchObject({
    status: 'connected',
    activeWorkspaceId: 'ws_personal',
    url: 'https://personal.jaz.example',
    user: { org_name: 'Personal Cloud' },
  })
  expect(f.mod.useHasCloud()).toBe(true)
  expect(queryClient.getQueryData(keys.cloudMachines)).toBeUndefined()
  expect(queryClient.getQueryData(keys.bots)).toBeUndefined()
  expect(queryClient.getQueryData(keys.apps({ kind: 'board' }))).toBeUndefined()

  // Sign out inactive ws_acme: keeps ws_personal active and leaves its cached data intact.
  queryClient.setQueryData(keys.bots, [{ id: 'bot_personal' }])
  await f.mod.signOutCloudAccount('ws_acme')
  expect(disconnectPayloads).toEqual([{ workspace_id: 'ws_acme' }])
  expect(f.mod.currentCloudAccount()).toMatchObject({
    status: 'connected',
    activeWorkspaceId: 'ws_personal',
    url: 'https://personal.jaz.example',
  })
  expect(f.mod.currentCloudAccount().workspaces).toEqual([wsPersonal])
  expect(queryClient.getQueryData(keys.bots)).toEqual([{ id: 'bot_personal' }])

  // Sign out active ws_personal: falls back to local and clears workspace-scoped caches.
  await f.mod.signOutCloudAccount('ws_personal')
  expect(f.mod.currentCloudAccount()).toMatchObject({
    status: 'disconnected',
    activeWorkspaceId: 'local',
    workspaces: [],
  })
  expect(queryClient.getQueryData(keys.bots)).toBeUndefined()
})

test('Cloud-only primary Cloud mode exposes connected primary workspace and NEVER activeWorkspaceId === local', async () => {
  const cloudUrl = 'https://org.jaz.example'
  const f = await fixture({
    localEnabled: false,
    cloudUrl,
    orgIdentity: { org_id: 'org_example', org_name: 'Renamed Example Systems', org_icon: { kind: 'preset', preset: 'rocket' } },
    onCloudAuthMe: (init) => {
      if (new Headers(init?.headers).get('Authorization') !== 'Bearer cloud-tok') {
        return Response.json({ error: 'authentication required' }, { status: 401 })
      }
      return Response.json({
        id: 'usr_example',
        org_id: 'org_example',
        org_name: 'Example Systems',
        email: 'eng@example.com',
        display_name: 'Engineer',
        role: 'admin',
      })
    },
  })

  // Disconnected in cloud-only mode: still never 'local'.
  expect(f.mod.useCloudSession()).toMatchObject({
    active: false,
    source: 'primary',
    activeWorkspaceId: '',
    workspaces: [],
  })
  expect(f.mod.useCloudSession().activeWorkspaceId).not.toBe('local')

  // Connecting to local loopback is blocked in cloud-only builds.
  expect(await f.mod.connectRemote('http://127.0.0.1:5299')).toContain('disabled')

  // Connecting to primary Cloud populates workspaces and activeWorkspaceId.
  expect(await f.mod.connectRemote(`${cloudUrl}#token=cloud-tok`)).toBeNull()
  expect(f.mod.useCloudSession()).toMatchObject({
    active: true,
    source: 'primary',
    activeWorkspaceId: 'org_example',
    workspaces: [
      {
        id: 'org_example',
        url: cloudUrl,
        org_id: 'org_example',
        org_name: 'Renamed Example Systems',
        org_icon: { kind: 'preset', preset: 'rocket' },
        email: 'eng@example.com',
        role: 'admin',
      },
    ],
  })
  expect(f.mod.useCloudSession().activeWorkspaceId).not.toBe('local')
})

async function workspaceRoutesFixture({ active = 'local', stored, sessions = {}, projects } = {}) {
  let expired = false
  const workspaces = [
    { id: 'ws_alpha', url: 'https://alpha.example', org_id: 'alpha' },
    { id: 'ws_beta', url: 'https://beta.example', org_id: 'beta' },
  ]
  const status = () => {
    const workspace = workspaces.find((item) => item.id === active)
    const connected = Boolean(workspace) && !expired
    return {
      active_workspace_id: active,
      connected,
      status: connected ? 'connected' : 'disconnected',
      workspaces,
      url: workspace?.url,
    }
  }
  const select = (id) => {
    active = id
    expired = false
    return Response.json(status())
  }
  const f = await fixture({
    stored,
    cloudStatusResponse: status,
    onLocalCloudSwitch: (init) => select(JSON.parse(init.body).workspace_id),
    onLocalCloudDisconnect: () => select('local'),
    onLocalCloudConnect: () => select('ws_alpha'),
    onLocalRequest: async (url) => {
      if (url.pathname.startsWith('/v1/spaces/') && projects) {
        await projects
        return Response.json({ error: 'not found' }, { status: 404 })
      }
      if (!url.pathname.startsWith('/v1/sessions/')) throw new Error(`Unexpected request ${url.pathname}`)
      const id = url.pathname.split('/').at(-1)
      return sessions[active]?.includes(id) ? Response.json({ id }) : Response.json({ error: 'not found' }, { status: 404 })
    },
  })
  let stop
  const open = async (router) => {
    stop?.()
    const scope = f.mod.workspaceRouteScope(f.mod.currentConnection(), f.mod.currentCloudAccount())
    expect(scope).toBeTruthy()
    await new Promise((ready) => {
      stop = f.mod.mountWorkspaceRoutes(router, scope, localStorage, ready)
    })
  }
  return {
    ...f,
    open,
    expire: () => {
      expired = true
      return f.mod.refreshCloudAccountStatus()
    },
    close: () => stop?.(),
  }
}

function workspaceRouter(fixture, history = createMemoryHistory()) {
  const root = createRootRoute()
  const paths = ['/new', '/feed', '/apps/', '/sessions/$sessionId']
  return createRouter({
    history: fixture.mod.createWorkspaceHistory(history),
    routeTree: root.addChildren(paths.map((path) => createRoute({ path, getParentRoute: () => root }))),
  })
}

test('workspace switches restore the separately visited Local and Cloud routes', async () => {
  const f = await workspaceRoutesFixture({ sessions: { local: ['local_thread'] } })
  const router = workspaceRouter(f)
  const { history } = router
  try {
    await f.open(router)
    expect(router.state.location.href).toBe('/new')
    history.push('/sessions/local_thread?message=3#notes')

    const switchTo = async (id, expected) => {
      expect(await f.mod.switchWorkspace(id)).toBeNull()
      await f.open(router)
      expect(router.state.location.href).toBe(expected)
    }
    await switchTo('ws_alpha', '/new')
    history.push('/apps')
    history.push('/apps?tab=boards')
    await switchTo('ws_beta', '/new')
    history.push('/feed')
    await switchTo('local', '/sessions/local_thread?message=3#notes')
    await switchTo('ws_alpha', '/apps?tab=boards')
    await switchTo('ws_beta', '/feed')
    history.back()
    expect(history.location.href).toBe('/new')
    history.back()
    expect(history.location.href).toBe('/new')
  } finally {
    f.close()
  }
})

test('reload restores the hydrated workspace route and replaces malformed or deleted destinations with Chats', async () => {
  const sessions = { ws_alpha: ['cloud_thread'] }
  const first = await workspaceRoutesFixture({ active: 'ws_alpha', sessions })
  const initial = workspaceRouter(first)
  await first.open(initial)
  expect(await first.mod.switchWorkspace('local')).toBeNull()
  await first.open(initial)
  initial.history.push('/feed')
  expect(await first.mod.switchWorkspace('ws_alpha')).toBeNull()
  await first.open(initial)
  initial.history.push('/sessions/cloud_thread?message=8')
  first.close()

  const reloaded = await workspaceRoutesFixture({ active: 'ws_alpha', sessions, stored: first.stored })
  const history = createMemoryHistory()
  const router = workspaceRouter(reloaded, history)
  await reloaded.open(router)
  expect(router.state.location.href).toBe('/sessions/cloud_thread?message=8')
  const key = [...first.stored.entries()].find(([, value]) => value === '/sessions/cloud_thread?message=8')[0]
  reloaded.close()

  sessions.ws_alpha = []
  const afterDeletion = await workspaceRoutesFixture({ active: 'ws_alpha', sessions, stored: first.stored })
  try {
    await afterDeletion.open(workspaceRouter(afterDeletion, history))
    await settle()
    expect(router.history.location.href).toBe('/new')
    expect(first.stored.get(key)).toBe('/new')

    for (const invalid of ['/sessions/old/extra', '//elsewhere.example/new', '/sessions/%FF']) {
      first.stored.set(key, invalid)
      const fresh = workspaceRouter(afterDeletion)
      await afterDeletion.open(fresh)
      expect(fresh.state.location.href).toBe('/new')
    }
  } finally {
    afterDeletion.close()
  }
})

test('sign-out restores Local and signing back in checks the saved Cloud route', async () => {
  const sessions = { ws_alpha: ['cloud_thread'] }
  const f = await workspaceRoutesFixture({ active: 'ws_alpha', sessions })
  const router = workspaceRouter(f)
  const signIn = async () => {
    await f.mod.attachCloudSignIn('https://alpha.example', '/v1/auth/login')
    const oidcState = new URL(f.openedExternal.at(-1)).searchParams.get('state')
    expect(await f.mod.completeAttachedOidcCallback(
      `jaz://auth/callback#code=code&state=${oidcState}`,
    )).toBeNull()
    await f.open(router)
  }
  try {
    await f.open(router)
    router.history.push('/sessions/cloud_thread?settings=plugins&plugin=cloud_plugin')
    await f.mod.signOutCloudAccount('ws_alpha')
    await f.open(router)
    expect(router.state.location.href).toBe('/new?settings=plugins')
    await signIn()
    expect(router.state.location.href).toBe('/sessions/cloud_thread?settings=plugins')

    await f.expire()
    await f.open(router)
    expect(router.state.location.href).toBe('/new?settings=plugins')
    await signIn()
    expect(router.state.location.href).toBe('/sessions/cloud_thread?settings=plugins')

    await f.mod.signOutCloudAccount('ws_alpha')
    await f.open(router)
    sessions.ws_alpha = []
    await signIn()
    await settle()
    expect(router.state.location.href).toBe('/new?settings=plugins')
  } finally {
    f.close()
  }
})

test('switching opens the workspace before a saved project responds', async () => {
  const projects = Promise.withResolvers()
  const f = await workspaceRoutesFixture({ projects: projects.promise })
  const router = workspaceRouter(f)
  try {
    await f.open(router)
    router.history.push('/new?space=prj_removed')
    expect(await f.mod.switchWorkspace('ws_alpha')).toBeNull()
    await f.open(router)
    router.history.push('/feed')

    expect(await f.mod.switchWorkspace('local')).toBeNull()
    await f.open(router)
    expect(router.history.location.href).toBe('/new?space=prj_removed')
    expect(router.state.location.href).toBe('/new?space=prj_removed')
    projects.resolve()
    await settle()
    expect(router.state.location.href).toBe('/new')
  } finally {
    f.close()
  }
})

test('a late primary-bot 404 cannot fall back to the new workspace bot list', async () => {
  const workspace = { id: 'ws_alpha', url: 'https://alpha.example', role: 'member' }
  const requests = []
  let reading = false
  const bodyDone = Promise.withResolvers()
  const f = await fixture({
    onLocalCloudSwitch: () => Response.json({
      active_workspace_id: workspace.id, connected: true, url: workspace.url, workspaces: [workspace],
    }),
    onLocalRequest: (target) => {
      requests.push(target.pathname)
      const response = Response.json({}, { status: 404 })
      response.json = () => {
        reading = true
        return bodyDone.promise
      }
      return response
    },
  })
  await f.mod.refreshCloudAccountStatus()
  const lookup = f.mod.getPrimaryBot().catch((error) => error)
  await settle()
  expect(reading).toBe(true)
  expect(await f.mod.switchWorkspace(workspace.id)).toBeNull()
  bodyDone.resolve({ error: 'not found' })
  expect(await lookup).toMatchObject({ name: 'AbortError' })
  expect(requests).toEqual(['/v1/bots/primary'])
})

test('the primary bot lookup waits for workspace selection and ignores stale bot lists', async () => {
  const workspace = { id: 'ws_alpha', url: 'https://alpha.example', role: 'member' }
  const lookupScopes = []
  let selection = Promise.withResolvers()
  const f = await fixture({
    onLocalCloudSwitch: () => selection.promise,
    onLocalRequest: (target, init) => {
      expect(target.pathname).toBe('/v1/bots/primary')
      const scope = new Headers(init.headers).get('X-Jaz-Cloud-Workspace') || 'local'
      lookupScopes.push(scope)
      return Response.json({ id: `prime_${scope}`, kind: 'bot', name: 'Prime', main: true })
    },
  })
  await f.mod.refreshCloudAccountStatus()
  f.mod.queryClient.setQueryData(f.mod.keys.bots, [{ id: 'stale', kind: 'bot', main: true }])
  const cloud = f.mod.switchWorkspace(workspace.id)
  const cloudPrimary = f.mod.getPrimaryBot()
  await settle()
  expect(lookupScopes).toEqual([])
  selection.resolve(Response.json({
    active_workspace_id: workspace.id, connected: true, url: workspace.url, workspaces: [workspace],
  }))
  expect(await cloud).toBeNull()
  expect((await cloudPrimary).id).toBe('prime_ws_alpha')

  selection = Promise.withResolvers()
  const local = f.mod.switchWorkspace('local')
  const localPrimary = f.mod.getPrimaryBot()
  await settle()
  expect(lookupScopes).toEqual(['ws_alpha'])
  selection.resolve(Response.json({ active_workspace_id: 'local', connected: false, workspaces: [workspace] }))
  expect(await local).toBeNull()
  expect((await localPrimary).id).toBe('prime_local')
  expect(lookupScopes).toEqual(['ws_alpha', 'local'])
})

test('late saved project validation respects navigation in the opened workspace', async () => {
  const projects = Promise.withResolvers()
  const f = await workspaceRoutesFixture({ projects: projects.promise })
  const router = workspaceRouter(f)
  try {
    router.history.push('/new?space=prj_removed')
    await f.open(router)
    router.history.push('/feed')
    projects.resolve()
    await settle()
    expect(router.history.location.href).toBe('/feed')
  } finally {
    f.close()
  }
})

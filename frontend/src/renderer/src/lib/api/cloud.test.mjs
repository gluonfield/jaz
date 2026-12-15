import { afterEach, expect, test } from 'bun:test'
import { fixture, replace, restoreCloudApiGlobals } from './cloudTestFixture'

afterEach(restoreCloudApiGlobals)

test('fetchServerDiscovery parses Cloud OIDC discovery payload', async () => {
  const { api } = fixture()
  replace('fetch', async (url) => {
    expect(String(url)).toBe('https://jaz-cloud.example/.well-known/jaz-server')
    return Response.json({
      ok: true,
      mode: 'cloud',
      auth: 'oidc',
      oidc_login_url: '/v1/auth/login',
      oidc_issuer: 'https://login.example.com',
      public_url: 'https://jaz-cloud.example',
      capabilities: {
        spaces: true,
        cloud_instructions: true,
        connected_machines: true,
        native_codex_exec_remote: true,
      },
    })
  })
  const discovered = await api.fetchServerDiscovery('https://jaz-cloud.example/')
  expect(discovered).toEqual({
    ok: true,
    mode: 'cloud',
    auth: 'oidc',
    authRequired: true,
    oidcLoginUrl: '/v1/auth/login',
    oidcIssuer: 'https://login.example.com',
    publicUrl: 'https://jaz-cloud.example',
    capabilities: {
      spaces: true,
      cloud_instructions: true,
      connected_machines: true,
      native_codex_exec_remote: true,
    },
  })
})

test('fetchServerDiscovery parses Local bearer discovery and falls back to /health on 404', async () => {
  const { api } = fixture()
  replace('fetch', async (url) => {
    expect(String(url)).toBe('http://127.0.0.1:5299/.well-known/jaz-server')
    return Response.json({ ok: true, mode: 'local', auth: 'bearer', capabilities: { session_file_read: true } })
  })
  const localDirect = await api.fetchServerDiscovery('http://127.0.0.1:5299')
  expect(localDirect).toMatchObject({ ok: true, mode: 'local', auth: 'bearer', authRequired: true })

  const requested = []
  replace('fetch', async (url) => {
    requested.push(new URL(String(url)).pathname)
    if (String(url).endsWith('/.well-known/jaz-server')) {
      return new Response('not found', { status: 404 })
    }
    return Response.json({ ok: true, auth_required: false, capabilities: { session_file_read: true } })
  })
  const legacy = await api.fetchServerDiscovery('http://127.0.0.1:5299')
  expect(requested).toEqual(['/.well-known/jaz-server', '/health'])
  expect(legacy).toMatchObject({ ok: true, mode: 'local', auth: 'none', authRequired: false })
})

test('fetchServerDiscovery rejects non-HTTPS remote URLs without network calls', async () => {
  const { api } = fixture()
  let hits = 0
  replace('fetch', async () => {
    hits += 1
    return Response.json({ ok: true })
  })
  const result = await api.fetchServerDiscovery('http://insecure.example')
  expect(result).toEqual({ ok: false, error: 'Remote connections require HTTPS', recoverable: false })
  expect(hits).toBe(0)
})

test('OIDC URL builder enforces same-origin HTTPS, callback parser ignores query params, and state + single-use exchange work', async () => {
  const { api } = fixture({ web: true })
  expect(api.buildOidcLoginUrl('https://cloud.jaz.example/', '/v1/auth/login')).toBe(
    'https://cloud.jaz.example/v1/auth/login',
  )
  expect(
    api.buildOidcLoginUrl('https://cloud.jaz.example', '/v1/auth/login', {
      clientRedirect: 'jaz://auth/callback',
      state: 'st_123',
    }),
  ).toBe('https://cloud.jaz.example/v1/auth/login?client_redirect=jaz%3A%2F%2Fauth%2Fcallback&state=st_123')

  expect(() => api.buildOidcLoginUrl('https://cloud.jaz.example', 'https://evil.example/phish')).toThrow('origin')
  expect(() => api.buildOidcLoginUrl('https://cloud.jaz.example', '//evil.example/phish')).toThrow('origin')
  expect(() => api.buildOidcLoginUrl('https://cloud.jaz.example', '/\\evil.example/phish')).toThrow('origin')
  expect(() => api.buildOidcLoginUrl('http://cloud.jaz.example', '/v1/auth/login')).toThrow('HTTPS')

  // Query-string credentials/codes are never parsed.
  expect(api.parseOidcCallbackUrl('https://app.jaz.chat/?token=leaked&code=leaked&state=s1')).toEqual({
    code: '',
    token: '',
    state: '',
    server: '',
  })
  expect(api.parseOidcCallbackUrl('jaz://auth/callback#code=one_time&state=st_123')).toEqual({
    code: 'one_time',
    token: '',
    state: 'st_123',
    server: '',
  })

  // Unsolicited callback without pending sessionStorage state fails.
  expect(api.validateOidcCallback('#code=one_time&state=st_123', null).ok).toBe(false)

  // Single-use pending state validates exact server & state and rejects mismatched state/server or replay.
  const pending = api.beginPendingOidcLogin('https://cloud.jaz.example', () => 10_000)
  expect(api.validateOidcCallback(`#code=one_time&state=wrong`, pending, () => 15_000).ok).toBe(false)
  expect(api.validateOidcCallback(`#token=raw_tok`, pending, () => 15_000).ok).toBe(false)
  expect(api.validateOidcCallback(`#code=one_time&state=${pending.state}&server=https://evil.example`, pending, () => 15_000).ok).toBe(false)
  expect(api.validateOidcCallback(`#code=one_time&state=${pending.state}`, pending, () => 10_000 + api.PENDING_OIDC_TTL_MS + 1).ok).toBe(false)

  const consumed = api.consumePendingOidcLogin(() => 15_000)
  expect(consumed).toEqual(pending)
  expect(consumed.codeVerifier).toBeTruthy()
  expect(api.consumePendingOidcLogin(() => 15_000)).toBeNull()
  expect(api.validateOidcCallback(`jaz://auth/callback#code=one_time&state=${pending.state}`, consumed, () => 15_000)).toEqual({
    ok: true,
    server: 'https://cloud.jaz.example',
    code: 'one_time',
    token: '',
    codeVerifier: consumed.codeVerifier,
  })

  const challenge = await api.pkceS256Challenge(consumed.codeVerifier)
  expect(
    api.buildOidcLoginUrl('https://cloud.jaz.example', '/v1/auth/login', {
      clientRedirect: 'jaz://auth/callback',
      state: pending.state,
      codeChallenge: challenge,
    }),
  ).toContain(`code_challenge=${encodeURIComponent(challenge)}`)

  replace('fetch', async (url, init) => {
    expect(String(url)).toBe('https://cloud.jaz.example/v1/auth/exchange')
    expect(init.method).toBe('POST')
    expect(init.redirect).toBe('error')
    expect(JSON.parse(String(init.body))).toEqual({ code: 'one_time', code_verifier: consumed.codeVerifier })
    return Response.json({
      token: 'session_jwt_1',
      user: {
        id: 'usr_1',
        org_id: 'org_acme',
        org_name: 'Acme',
        email: 'member@acme.example',
        display_name: 'Alex',
        role: 'member',
      },
      resource_ticket: { token: 'rt_exchanged', expires_at: '2099-01-01T00:00:00Z' },
    })
  })
  const exchanged = await api.exchangeOidcCode('https://cloud.jaz.example', 'one_time', undefined, consumed.codeVerifier)
  expect(exchanged).toEqual({
    token: 'session_jwt_1',
    user: {
      id: 'usr_1',
      org_id: 'org_acme',
      org_name: 'Acme',
      email: 'member@acme.example',
      display_name: 'Alex',
      role: 'member',
    },
    ticket: { token: 'rt_exchanged', expires_at: '2099-01-01T00:00:00Z' },
  })
  // Plain JWT string resource_ticket is also accepted for backward compatibility.
  const stringTicket = api.extractResourceTicket({ resource_ticket: 'rt_plain_jwt_string' })
  expect(stringTicket?.token).toBe('rt_plain_jwt_string')
  expect(stringTicket?.expires_at).toBeTruthy()
})

test('Spaces, Thread User State, Instructions body_md + 409 conflict, RBAC, and Connected Machines match real jaz-cloud contracts', async () => {
  const { api } = fixture()
  const calls = []
  replace('fetch', async (url, init) => {
    const parsed = new URL(String(url))
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ method: init?.method || 'GET', path: parsed.pathname, body })

    if (parsed.pathname === '/v1/auth/me') {
      return Response.json({
        id: 'usr_1',
        org_id: 'org_acme',
        org_name: 'Acme',
        email: 'member@acme.example',
        display_name: 'Alex',
        role: 'member',
        resource_ticket: { token: 'rt_me_1', expires_at: '2099-01-01T00:00:00Z' },
      })
    }
    if (parsed.pathname === '/v1/spaces' && (init?.method || 'GET') === 'GET') {
      const archived = parsed.searchParams.get('archived') === 'true'
      return Response.json({ spaces: [archived ? { id: 'spc_0', name: 'Old', archived } : { id: 'spc_1', name: 'Engineering', member_count: 4 }] })
    }
    if (parsed.pathname === '/v1/spaces' && init?.method === 'POST') {
      return Response.json({ id: 'spc_2', name: body.name })
    }
    if (parsed.pathname === '/v1/threads/thr_1/user-state' && init?.method === 'PUT') {
      expect(body).toEqual({ pinned: true })
      return Response.json({ ok: true, thread_id: 'thr_1', pinned: true })
    }
    if (parsed.pathname === '/v1/instructions/org/org_acme/agents' && (init?.method || 'GET') === 'GET') {
      return Response.json({
        org_id: 'org_acme',
        scope: 'org',
        scope_id: 'org_acme',
        kind: 'agents',
        body_md: '# Org Rules',
        version: 'v1_sha256',
      })
    }
    if (parsed.pathname === '/v1/instructions/org/org_acme/agents' && init?.method === 'PUT') {
      expect(body).toEqual({ body_md: '# Updated', expected_version: 'v1_sha256' })
      return Response.json(
        {
          error: 'version conflict',
          current: {
            org_id: 'org_acme',
            scope: 'org',
            scope_id: 'org_acme',
            kind: 'agents',
            body_md: '# Concurrent Org Rules',
            version: 'v2_sha256',
          },
        },
        { status: 409 },
      )
    }
    if (parsed.pathname === '/v1/machines') {
      return Response.json({
        machines: [{
          device_id: 'mac-work',
          display_name: 'Work MacBook',
          platform: 'darwin',
          online: true,
          capabilities: { file_staging: true, local_exec: true },
          folder_grants: [{ id: 'repo', root_path: '/Users/dev/acme', mode: 'rw' }],
          last_seen_at: '2026-11-22T12:00:00Z',
        }],
      })
    }
    throw new Error(`Unexpected ${init?.method || 'GET'} ${parsed.pathname}`)
  })

  const me = await api.fetchAuthMe()
  expect(me).toEqual({
    user: {
      id: 'usr_1',
      org_id: 'org_acme',
      org_name: 'Acme',
      email: 'member@acme.example',
      display_name: 'Alex',
      role: 'member',
    },
    ticket: { token: 'rt_me_1', expires_at: '2099-01-01T00:00:00Z' },
  })

  expect(api.INSTRUCTION_SCOPE_KINDS.user).toEqual(['agents', 'short_term', 'long_term'])
  expect(api.canEditCloudInstruction({ id: 'u', org_id: 'o', email: 'v@x', display_name: 'V', role: 'viewer' }, 'user')).toBe(false)
  expect(api.canEditCloudInstruction({ id: 'u', org_id: 'o', email: 'm@x', display_name: 'M', role: 'member' }, 'org')).toBe(false)
  expect(api.canEditCloudInstruction({ id: 'u', org_id: 'o', email: 'm@x', display_name: 'M', role: 'member' }, 'bot')).toBe(false)
  expect(api.canEditCloudInstruction({ id: 'u', org_id: 'o', email: 'm@x', display_name: 'M', role: 'member' }, 'user')).toBe(true)
  expect(api.canEditCloudInstruction({ id: 'u', org_id: 'o', email: 'a@x', display_name: 'A', role: 'admin' }, 'org')).toBe(true)

  expect(await api.projectsQuery.queryFn({})).toEqual([{ id: 'spc_1', name: 'Engineering', member_count: 4 }])
  expect(await api.archivedProjectsQuery.queryFn({})).toEqual([{ id: 'spc_0', name: 'Old', archived: true }])
  expect(await api.createProject({ name: 'Platform' })).toEqual({ id: 'spc_2', name: 'Platform' })
  await api.updateThreadUserState('thr_1', { pinned: true })

  const doc = await api.getInstruction('org', 'org_acme', 'agents')
  expect(doc.body_md).toBe('# Org Rules')
  expect(doc.version).toBe('v1_sha256')

  let conflictError
  try {
    await api.saveInstruction('org', 'org_acme', 'agents', { body_md: '# Updated', expected_version: doc.version })
  } catch (error) {
    conflictError = error
  }
  expect(conflictError).toBeInstanceOf(api.ApiError)
  expect(conflictError.status).toBe(409)
  const currentDoc = api.extractInstructionConflictCurrent(conflictError, 'org', 'org_acme', 'agents')
  expect(currentDoc?.body_md).toBe('# Concurrent Org Rules')
  expect(currentDoc?.version).toBe('v2_sha256')

  const machines = await api.listMachines()
  expect(machines).toHaveLength(1)
  expect(machines[0].folder_grants).toEqual([{ id: 'repo', root_path: '/Users/dev/acme', mode: 'rw' }])
})

test('uploadCloudFile uses put_url, credentials: omit, ArrayBuffer body, SHA-256 commit, and resource_ticket file URL', async () => {
  const { api } = fixture()
  const steps = []
  const progress = []
  replace('fetch', async (url, init) => {
    const rawUrl = String(url)
    if (rawUrl.endsWith('/v1/runs/run_42/uploads/presign')) {
      const body = JSON.parse(String(init.body))
      steps.push({ step: 'presign', body, auth: new Headers(init.headers).get('Authorization') })
      return Response.json({
        put_url: 'https://storage.googleapis.com/jaz-bucket/signed-put?sig=1',
        headers: { 'x-goog-content-length-range': '0,1048576' },
        object_key: 'org_acme/u1/run_42/objects/deadbeef',
        input_id: 'inp_99',
        relpath: body.relpath,
        content_type: body.content_type,
      })
    }
    if (rawUrl.startsWith('https://storage.googleapis.com/')) {
      const headers = new Headers(init.headers)
      steps.push({
        step: 'put',
        method: init.method,
        credentials: init.credentials,
        isArrayBuffer: init.body instanceof ArrayBuffer,
        auth: headers.get('Authorization'),
        contentType: headers.get('Content-Type'),
        googHeader: headers.get('x-goog-content-length-range'),
      })
      return new Response(null, { status: 200 })
    }
    if (rawUrl.endsWith('/v1/runs/run_42/uploads/commit')) {
      const body = JSON.parse(String(init.body))
      steps.push({ step: 'commit', body })
      return Response.json({
        run_id: 'run_42',
        upload_seq: 1,
        input_id: body.input_id,
        relpath: body.relpath,
        object_key: body.object_key,
        sha256: body.sha256,
        size_bytes: body.size_bytes,
        content_type: body.content_type,
      })
    }
    throw new Error(`Unexpected request ${rawUrl}`)
  })

  const file = new File(['hello cloud'], 'notes.txt', { type: 'text/plain' })
  const attachment = await api.uploadCloudFile('run_42', file, { onProgress: (p) => progress.push(p) })
  expect(steps.map((s) => s.step)).toEqual(['presign', 'put', 'commit'])
  expect(steps[0].auth).toBe('Bearer oidc-session-token')
  expect(Object.keys(steps[0].body).sort()).toEqual(['content_type', 'relpath', 'sha256'])
  expect(steps[0].body.sha256).toHaveLength(64)
  expect(steps[1]).toEqual({
    step: 'put',
    method: 'PUT',
    credentials: 'omit',
    isArrayBuffer: true,
    auth: null,
    contentType: file.type,
    googHeader: '0,1048576',
  })
  expect(steps[2].body.sha256).toBe(steps[0].body.sha256)
  expect(steps[2].body.input_id).toBe('inp_99')
  expect(attachment).toEqual({
    id: 'inp_99',
    name: 'notes.txt',
    uri: 'https://cloud.jaz.example/v1/runs/run_42/files/notes.txt?ticket=rt_signed_abc',
    mime_type: file.type,
    size: 11,
  })
  expect(progress.at(-1)).toBe(1)
})

test('fetchUsageSummary, evaluateSpendStatus, and isSpendCapError match real org_spent_usd/org_monthly_cap_usd schema', async () => {
  const { api } = fixture()
  replace('fetch', async (url) => {
    expect(new URL(String(url)).pathname).toBe('/v1/usage/summary')
    return Response.json({
      month_start: '2026-11-01T00:00:00Z',
      org_spent_usd: 85,
      org_monthly_cap_usd: 100,
      user_spent_usd: 12.5,
      user_monthly_cap_usd: 50,
    })
  })
  const summary = await api.fetchUsageSummary()
  expect(summary).toEqual({
    month_start: '2026-11-01T00:00:00Z',
    org_spent_usd: 85,
    org_monthly_cap_usd: 100,
    user_spent_usd: 12.5,
    user_monthly_cap_usd: 50,
  })
  expect(api.evaluateSpendStatus(summary)).toMatchObject({
    level: 'warning',
    scope: 'org',
    percent: 85,
  })
  expect(api.evaluateSpendStatus({
    month_start: '2026-11-01T00:00:00Z',
    org_spent_usd: 20,
    org_monthly_cap_usd: 100,
    user_spent_usd: 0,
    user_monthly_cap_usd: null,
  })).toBeNull()
  expect(api.evaluateSpendStatus({
    month_start: '2026-11-01T00:00:00Z',
    org_spent_usd: 50,
    org_monthly_cap_usd: 200,
    user_spent_usd: 25,
    user_monthly_cap_usd: 25,
  })).toMatchObject({
    level: 'exceeded',
    scope: 'user',
    percent: 100,
  })
  expect(api.isSpendCapError(new api.ApiError(402, 'Monthly spend cap exceeded'))).toBe(true)
  expect(api.isSpendCapError(new api.ApiError(500, 'Internal error'))).toBe(false)
})

test('renameBackend derives managed from cloudUrl without persisting managed: true to localStorage', () => {
  const { api, stored } = fixture({ cloudUrl: 'https://cloud.acme.example' })
  api.renameBackend('https://cloud.acme.example', 'Acme Cloud')
  const persisted = JSON.parse(stored.get('jaz.backends') || '[]')
  expect(persisted).toHaveLength(1)
  expect(persisted[0].label).toBe('Acme Cloud')
  expect('managed' in persisted[0]).toBe(false)
  expect(api.knownBackend('https://cloud.acme.example')?.managed).toBe(true)
})

test('cloud model profiles read /v1/models { models } including string[] models (Vertex AI) and map into picker agent options', async () => {
  const { api } = fixture()
  replace('fetch', async (url) => {
    expect(new URL(String(url)).pathname).toBe('/v1/models')
    return Response.json({
      models: [
        { profile_id: 'openai-prod', provider: 'openai', default_model: 'gpt-5.4', default_effort: 'high' },
        { profile_id: 'anthropic-prod', provider: 'anthropic', default_model: 'claude-opus-4-6' },
        { profile_id: 'xai-prod', provider: 'xai', default_model: 'grok-4' },
        {
          profile_id: 'vertex-gemini',
          provider: 'vertex',
          display_name: 'Vertex AI',
          agent: 'codex',
          default_model: 'google/gemini-3-flash-preview',
          default_effort: 'high',
          models: ['google/gemini-3-flash-preview', 'google/gemini-3.1-pro-preview'],
        },
      ],
    })
  })
  const profiles = await api.listCloudModelProfiles()
  // Missing server reasoning metadata stays unknown (never fabricated).
  expect(profiles[0].models?.[0].reasoning).toBeUndefined()
  expect(profiles[3].models?.map((m) => [m.value, m.label])).toEqual([
    ['google/gemini-3-flash-preview', 'Gemini 3 Flash Preview'],
    ['google/gemini-3.1-pro-preview', 'Gemini 3.1 Pro Preview'],
  ])
  const cloudItems = profiles.map(api.cloudProfileToAgentOption)
  expect(cloudItems).toEqual([
    { id: 'openai-prod', label: 'Codex', logoAgent: 'codex', provider: 'openai' },
    { id: 'anthropic-prod', label: 'Claude', logoAgent: 'claude', provider: 'anthropic' },
    { id: 'xai-prod', label: 'Grok', logoAgent: 'grok', provider: 'xai' },
    { id: 'vertex-gemini', label: 'Vertex AI', logoAgent: 'codex', provider: 'vertex' },
  ])
})

test('Cloud mode routes session listing, creation, messages, and turns to /v1/threads endpoints instead of /v1/sessions', async () => {
  const { api } = fixture()
  const paths = []
  replace('fetch', async (url, init) => {
    const parsed = new URL(String(url))
    paths.push(`${init?.method || 'GET'} ${parsed.pathname}${parsed.search}`)
    if (parsed.pathname === '/v1/threads' && (init?.method || 'GET') === 'GET') {
      return Response.json({
        threads: [{
          id: 'thr_1',
          run_id: 'run_1',
          space_id: 'spc_1',
          title: 'Q4 Audit',
          status: 'idle',
          updated_at: '2026-11-22T12:00:00Z',
        }],
      })
    }
    if (parsed.pathname === '/v1/threads' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      return Response.json({
        id: 'thr_2',
        run_id: 'run_2',
        space_id: body.space_id ?? null,
        title: body.title ?? '',
        status: 'idle',
        updated_at: '2026-11-22T12:05:00Z',
      })
    }
    if (parsed.pathname === '/v1/threads/thr_2' && (init?.method || 'GET') === 'GET') {
      return Response.json({
        id: 'thr_2',
        run_id: 'run_2',
        title: 'Cloud Check',
        status: 'idle',
        updated_at: '2026-11-22T12:05:00Z',
      })
    }
    if (parsed.pathname === '/v1/threads/thr_2/messages') {
      return Response.json({
        session: {
          id: 'thr_2',
          slug: 'thr_2',
          run_id: 'run_2',
          title: 'Cloud Check',
          status: 'idle',
          runtime: 'acp',
          backend: 'cloud',
          created_at: '2026-11-22T12:05:00Z',
          updated_at: '2026-11-22T12:05:04Z',
          last_attention_at: '2026-11-22T12:05:04Z',
        },
        messages: [
          { seq: 1, role: 'user', from_user: true, content: 'Hello cloud', blocks: [{ type: 'text', text: 'Hello cloud' }], created_at: '2026-11-22T12:05:01Z' },
          { seq: 3, role: 'assistant', content: 'Hi there', blocks: [{ type: 'text', text: 'Hi there' }], created_at: '2026-11-22T12:05:03Z' },
        ],
        events: [],
        has_earlier: false,
        history_revision: 4,
        latest_event_seq: 4,
        acp_state: 'idle',
      })
    }
    if (parsed.pathname === '/v1/threads/thr_2/turns' && init?.method === 'POST') {
      expect(JSON.parse(init.body)).toMatchObject({ text: 'Follow up', client_request_id: 'retry', mode: 'steer' })
      return Response.json({
        turn: { id: 'trn_1', thread_id: 'thr_2', status: 'queued' },
        replayed: false,
      })
    }
    throw new Error(`Unexpected ${init?.method || 'GET'} ${parsed.pathname}`)
  })

  const created = await api.createSession({ title: 'Cloud Check', model_profile_id: 'openai-prod' })
  expect(created.id).toBe('thr_2')
  expect(created.run_id).toBe('run_2')

  const listed = await api.sidebarSessionsQuery.queryFn({ signal: new AbortController().signal })
  expect(listed.map((s) => s.id)).toEqual(['thr_1'])

  const page = await api.getSessionMessagesPage('thr_2')
  expect(page.messages.map((m) => [m.role, m.content])).toEqual([
    ['user', 'Hello cloud'],
    ['assistant', 'Hi there'],
  ])
  expect(page.latest_event_seq).toBe(4)

  const turn = await api.submitThreadTurn('thr_2', { text: 'Follow up', client_request_id: 'retry' })
  expect(turn.turn.id).toBe('trn_1')
  expect(paths.every((p) => !p.includes('/v1/sessions'))).toBe(true)
})

test('cloud model profiles preserve server-provided model list without fabricating unknown models or efforts', async () => {
  const { api } = fixture()
  replace('fetch', async () =>
    Response.json({
      models: [
        {
          profile_id: 'vertex-prod',
          provider: 'vertex',
          display_name: 'Vertex AI',
          default_model: 'google/gemini-4-hydrogen',
          default_effort: 'high',
          models: [
            { value: 'google/gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', reasoning: { status: 'ready', efforts: ['low', 'high'], default_effort: 'high' } },
            'google/gemini-4-neon',
          ],
        },
        {
          profile_id: 'empty-profile',
          provider: 'openrouter',
        },
      ],
    }),
  )
  const profiles = await api.listCloudModelProfiles()
  expect(profiles).toHaveLength(2)
  expect(profiles[0].default_model).toBe('google/gemini-4-hydrogen')
  expect(profiles[0].default_effort).toBe('high')
  expect(profiles[0].models?.map((m) => [m.value, m.label, m.reasoning?.default_effort])).toEqual([
    ['google/gemini-4-hydrogen', 'Gemini 4 Hydrogen', 'high'],
    ['google/gemini-4-neon', 'Gemini 4 Neon', undefined],
  ])
  expect(profiles[1].models).toEqual([])
  expect(profiles[1].default_model).toBe('')
})

test('cloud model profiles deduplicate duplicate Vertex/Gemini org tabs and format raw model IDs', async () => {
  const { api } = fixture()
  replace('fetch', async () =>
    Response.json({
      models: [
        {
          profile_id: 'vertex-default',
          provider: 'vertex',
          scope: 'org',
          display_name: 'Vertex AI',
          agent: 'gemini',
          default_model: 'google/gemini-4-neon',
          default_effort: 'high',
          models: [
            { value: 'google/gemini-4-neon', label: 'gemini-4-neon', reasoning: { efforts: ['low', 'medium', 'high', 'xhigh'], default_effort: 'high' } },
            { value: 'google/gemini-4-hydrogen', label: 'gemini-4-hydrogen', reasoning: { efforts: ['low', 'medium', 'high', 'xhigh'], default_effort: 'high' } },
            { value: 'google/gemini-4-carbon', label: 'gemini-4-carbon' },
            { value: 'google/gemini-3.1-pro-preview', label: 'gemini-3.1-pro-preview' },
          ],
        },
        {
          profile_id: 'vertex-secondary',
          provider: 'vertex',
          scope: 'org',
          display_name: 'Vertex AI',
          agent: 'gemini',
          default_model: 'google/gemini-4-neon',
          models: [
            { value: 'google/gemini-4-neon', label: 'gemini-4-neon' },
            { value: 'google/gemini-2.5-pro', label: 'gemini-2.5-pro' },
          ],
        },
        {
          profile_id: 'gemini-duplicate',
          provider: 'gemini',
          scope: 'org',
          display_name: 'Gemini',
          agent: 'gemini',
          default_model: 'gemini-4-neon',
          models: [
            { value: 'gemini-4-neon', label: 'gemini-4-neon' },
            { value: 'gemini-only-unserved', label: 'gemini-only-unserved' },
          ],
        },
        {
          profile_id: 'openai-org',
          provider: 'openai',
          scope: 'org',
          display_name: 'OpenAI',
          agent: 'codex',
          default_model: 'gpt-6.2-sol',
          models: [{ value: 'gpt-6.2-sol', label: 'gpt-6.2-sol' }],
        },
        {
          profile_id: 'anthropic-org',
          provider: 'anthropic',
          scope: 'org',
          display_name: 'Anthropic',
          agent: 'claude',
          default_model: 'claude-opus-5-5',
          models: [{ value: 'claude-opus-5-5', label: 'claude-opus-5-5' }],
        },
        {
          profile_id: 'acp:antigravity',
          provider: 'gemini',
          scope: 'user',
          display_name: 'Antigravity',
          agent: 'antigravity',
          default_model: 'gemini-4-neon',
          models: [{ value: 'gemini-4-neon', label: 'gemini-4-neon' }],
        },
      ],
    }),
  )
  const profiles = await api.listCloudModelProfiles()
  expect(profiles.map((p) => p.profile_id)).toEqual(['vertex-default', 'openai-org', 'anthropic-org', 'acp:antigravity'])
  // Same-provider duplicate merges google/gemini-2.5-pro; cross-provider gemini duplicate collapses without grafting unserved slugs.
  expect(profiles[0].models?.map((m) => [m.value, m.label])).toEqual([
    ['google/gemini-4-neon', 'Gemini 4 Neon'],
    ['google/gemini-4-hydrogen', 'Gemini 4 Hydrogen'],
    ['google/gemini-4-carbon', 'Gemini 4 Carbon'],
    ['google/gemini-3.1-pro-preview', 'Gemini 3.1 Pro Preview'],
    ['google/gemini-2.5-pro', 'Gemini 2.5 Pro'],
  ])
  expect(profiles[1].models?.[0].label).toBe('GPT-6.2 Sol')
  expect(profiles[2].models?.[0].label).toBe('Claude Opus 5.5')
  expect(profiles[3].models?.[0].label).toBe('Gemini 4 Neon')
})

test('Desktop unified single-origin mode: all session, turn, pin, and sidebar calls go strictly to local Go backend', async () => {
  const { api } = fixture()
  api.setApiBaseUrl('http://127.0.0.1:5299')
  api.setApiServerMode('local')
  api.setApiAuthToken('http://127.0.0.1:5299', 'local-token')

  const calls = []
  replace('fetch', async (url, init) => {
    const parsed = new URL(String(url))
    const method = init?.method || 'GET'
    calls.push({ origin: parsed.origin, method, path: parsed.pathname, auth: new Headers(init?.headers).get('Authorization') })
    expect(parsed.origin).toBe('http://127.0.0.1:5299')

    if (parsed.pathname === '/v1/threads' && method === 'POST') {
      const body = JSON.parse(String(init.body))
      if (body.model_profile_id) {
        return Response.json({ id: 'thr_cloud_1', slug: 'thr_cloud_1', run_id: 'run_cloud_1', backend: 'cloud', title: 'Cloud Hydrogen', status: 'idle', runtime: 'acp', created_at: '2026-11-22T12:10:00Z', updated_at: '2026-11-22T12:10:00Z', last_attention_at: '2026-11-22T12:10:00Z' })
      }
      return Response.json({ id: 'loc_1', slug: 'loc_1', title: 'Local work', status: 'idle', runtime: 'acp', created_at: '2026-11-22T10:00:00Z', updated_at: '2026-11-22T10:00:00Z', last_attention_at: '2026-11-22T10:00:00Z' })
    }
    if (parsed.pathname === '/v1/threads' && method === 'GET') {
      return Response.json({
        threads: [
          { id: 'thr_cloud_1', slug: 'thr_cloud_1', backend: 'cloud', title: 'Cloud Hydrogen', status: 'idle', runtime: 'acp', created_at: '2026-11-22T12:10:00Z', updated_at: '2026-11-22T12:10:00Z', last_attention_at: '2026-11-22T12:10:00Z' },
          { id: 'loc_1', slug: 'loc_1', title: 'Local work', status: 'idle', runtime: 'acp', created_at: '2026-11-22T10:00:00Z', updated_at: '2026-11-22T12:00:00Z', last_attention_at: '2026-11-22T12:00:00Z' },
        ],
      })
    }
    if (parsed.pathname === '/v1/threads/loc_1/turns' && method === 'POST') {
      expect(JSON.parse(init.body)).toMatchObject({ text: 'hello local', mode: 'steer' })
      return Response.json({ turn: { id: 'trn_l1', thread_id: 'loc_1', status: 'running' }, replayed: false, queued: false })
    }
    if (parsed.pathname === '/v1/threads/thr_cloud_1/turns' && method === 'POST') {
      expect(JSON.parse(init.body)).toEqual({ text: 'hello cloud', mode: 'steer', client_request_id: expect.any(String) })
      return Response.json({ turn: { id: 'trn_c1', thread_id: 'thr_cloud_1', status: 'queued' }, replayed: false, queued: true })
    }
    if (parsed.pathname === '/v1/threads/thr_cloud_1/user-state' && method === 'PUT') {
      expect(JSON.parse(init.body)).toEqual({ pinned: true })
      return Response.json({ thread_id: 'thr_cloud_1', pinned: true })
    }
    throw new Error(`Unexpected local ${method} ${parsed.pathname}`)
  })

  const localCreated = await api.createSession({ title: 'Local work', directory: '/repo' })
  expect(localCreated.id).toBe('loc_1')

  const cloudCreated = await api.createSession({
    title: 'Cloud Hydrogen',
    model_profile_id: 'vertex-prod',
    model: 'google/gemini-4-hydrogen',
  })
  expect(cloudCreated.id).toBe('thr_cloud_1')
  expect(cloudCreated.backend).toBe('cloud')

  await api.appendSessionPrompt('loc_1', 'hello local', {})
  await api.appendSessionPrompt('thr_cloud_1', 'hello cloud', {}, {
    cloudRunId: 'run_cloud_1',
  })
  const pinned = await api.setSessionPinned('thr_cloud_1', true)
  expect(pinned.pinned).toBe(true)

  const sidebar = await api.sidebarSessionsQuery.queryFn({ signal: new AbortController().signal })
  expect(sidebar.map((s) => [s.id, s.backend ?? 'local'])).toEqual([
    ['thr_cloud_1', 'cloud'],
    ['loc_1', 'local'],
  ])
  expect(calls.every((c) => c.origin === 'http://127.0.0.1:5299' && c.auth === 'Bearer local-token')).toBe(true)
})

test('Org members API, typeahead filtering, email detection, and board requests under Apps', async () => {
  const { api } = fixture()
  const requests = []
  replace('fetch', async (url, init) => {
    const parsed = new URL(String(url))
    const method = init?.method || 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    requests.push({ method, path: parsed.pathname + parsed.search, body })
    if (parsed.pathname === '/v1/members' && method === 'GET') {
      return Response.json({
        members: [
          { id: 'u_1', org_id: 'org_1', email: 'alice@acme.test', display_name: 'Alice Admin', role: 'admin', status: 'active', created_at: '2026-11-23T00:00:00Z' },
          { id: 'u_2', org_id: 'org_1', email: 'bob@acme.test', display_name: 'Bob Builder', role: 'member', status: 'invited', created_at: '2026-11-23T00:00:00Z' },
          { id: 'u_3', org_id: 'org_1', email: 'zara.bob@acme.test', display_name: 'Zara', role: 'viewer', status: 'active', created_at: '2026-11-23T00:00:00Z' },
        ],
      })
    }
    if (parsed.pathname === '/v1/members' && method === 'POST') {
      return Response.json({ id: 'u_4', org_id: 'org_1', email: body.email, display_name: body.display_name || body.email, role: body.role || 'member', status: 'invited', created_at: '2026-11-23T00:00:00Z' })
    }
    if (parsed.pathname === '/v1/members/u_4' && method === 'PATCH') {
      return Response.json({ id: 'u_4', org_id: 'org_1', email: 'dave@acme.test', display_name: 'Dave', role: body.role, status: 'invited', created_at: '2026-11-23T00:00:00Z' })
    }
    if (parsed.pathname === '/v1/members/u_4' && method === 'DELETE') {
      return Response.json({ ok: true })
    }
    if (parsed.pathname === '/v1/apps' && method === 'POST') {
      return Response.json({ app: { id: 'b_1', title: body.title, kind: body.kind, visibility: 'private', current_version: 0 } })
    }
    if (parsed.pathname === '/v1/apps/b_1/board' && method === 'GET') {
      return Response.json({ font_scale: 1, grid_cols: 6, row_height: 120, tiles: [] })
    }
    if (parsed.pathname.startsWith('/v1/apps/') && method !== 'GET') {
      return Response.json({ canceled: false, thread_id: 'thr_1' })
    }
    if (parsed.pathname === '/v1/spaces' && method === 'POST') {
      return Response.json({ id: 'sp_1', name: body.name, visibility: body.visibility || 'selected', can_edit: true })
    }
    if (parsed.pathname === '/v1/spaces/sp_1' && method === 'PATCH') {
      return Response.json({ id: 'sp_1', name: body.name || 'Eng', visibility: body.visibility, can_edit: true })
    }
    throw new Error(`Unexpected ${method} ${parsed.pathname}`)
  })

  const members = await api.listOrgMembers('bob', 20)
  expect(members).toHaveLength(3)
  expect(requests[0].path).toBe('/v1/members?q=bob&limit=20')

  // Prefix matches rank ahead of substring matches; excluded IDs are omitted.
  const filtered = api.filterOrgMembers(members, 'bob', new Set(['u_1']))
  expect(filtered.map((m) => m.id)).toEqual(['u_2', 'u_3'])
  expect(api.looksLikeEmail('dave@acme.test')).toBe(true)
  expect(api.looksLikeEmail('not-an-email')).toBe(false)
  expect(api.looksLikeEmail('bad@localhost')).toBe(false)

  const added = await api.createOrgMember({ email: '  DAVE@acme.test ', display_name: 'Dave', role: 'member' })
  expect(added.email).toBe('dave@acme.test')
  expect(await api.updateOrgMember('u_4', { role: 'admin' })).toMatchObject({ id: 'u_4', role: 'admin' })
  expect(await api.deleteOrgMember('u_4')).toEqual({ ok: true })

  // A board is created as an app, and its layout lives under that app.
  expect(await api.createBoard('Ops')).toMatchObject({ id: 'b_1', title: 'Ops', kind: 'board' })
  expect(requests.at(-1)).toEqual({ method: 'POST', path: '/v1/apps', body: { kind: 'board', title: 'Ops' } })

  expect(await api.boardViewQuery('b_1').queryFn()).toEqual({ font_scale: 1, grid_cols: 6, row_height: 120, tiles: [] })
  expect(requests.at(-1)).toMatchObject({ method: 'GET', path: '/v1/apps/b_1/board' })

  const layout = [{ app_id: 'app_1', x: 0, y: 0, w: 3, h: 2 }]
  await api.patchBoard('b_1', { layout })
  expect(requests.at(-1)).toEqual({ method: 'PATCH', path: '/v1/apps/b_1/board', body: { layout } })

  await api.addBoardTiles('b_1', { loop_ids: ['lp_1'] })
  expect(requests.at(-1)).toEqual({ method: 'POST', path: '/v1/apps/b_1/board/tiles', body: { loop_ids: ['lp_1'] } })

  await api.removeBoardTile('b_1', 'app_1')
  expect(requests.at(-1)).toMatchObject({ method: 'DELETE', path: '/v1/apps/b_1/board/tiles/app_1' })

  await api.reportTile('app_1', { error: 'chart is not defined' })
  expect(requests.at(-1)).toEqual({ method: 'POST', path: '/v1/apps/app_1/tile-feedback', body: { error: 'chart is not defined' } })

  const createdSpace = await api.createProject({ name: 'Eng', visibility: 'selected', member_user_ids: ['u_2'] })
  expect(createdSpace.visibility).toBe('selected')
  expect(requests.at(-1)).toEqual({
    method: 'POST',
    path: '/v1/spaces',
    body: { name: 'Eng', visibility: 'selected', member_user_ids: ['u_2'] },
  })

  const patchedSpace = await api.updateProject('sp_1', { visibility: 'team', member_user_ids: [] })
  expect(patchedSpace.visibility).toBe('team')
  expect(requests.at(-1)).toEqual({
    method: 'PATCH',
    path: '/v1/spaces/sp_1',
    body: { visibility: 'team', member_user_ids: [] },
  })
})

test('cloudThreadToSession keeps agent identity explicit and openSessionEvents streams canonical format=session events directly', async () => {
  const { api } = fixture()
  const geminiSess = api.cloudThreadToSession({
    id: 'thr_1',
    run_id: 'thr_1',
    title: 'Hi',
    status: 'idle',
    model_profile_id: 'vertex-default',
    model: 'google/gemini-4-hydrogen',
    reasoning_effort: 'high',
    updated_at: '2026-11-24T14:51:22Z',
  })
  expect(geminiSess.runtime_ref?.agent).toBeUndefined()

  const codexSess = api.cloudThreadToSession({
    id: 'thr_2',
    run_id: 'thr_2',
    title: 'Codex',
    runtime_ref: { agent: 'codex' },
    status: 'starting',
    model_profile_id: 'acp:codex',
    model: 'gpt-6.1-sol',
    updated_at: '2026-11-24T14:51:22Z',
  })
  expect(codexSess).toMatchObject({ status: 'running', runtime_ref: { agent: 'codex' } })

  let requestedUrl = ''
  const sseBody = [
    'id: 5\nevent: acp_thought\ndata: {"seq":5,"session_id":"thr_work","type":"acp_thought","projection_key":"acp_thought:thr_work:1","projection_op":"append","acp":{"id":"thr_work","slug":"thr_work","session_id":"thr_work","state":"running","thought":"Checking files."},"at":"2026-11-24T15:00:01Z"}\n\n',
    'id: 6\nevent: acp_tool\ndata: {"seq":6,"session_id":"thr_work","type":"acp_tool","projection_key":"acp_tool:thr_work:c1","projection_op":"replace","acp":{"id":"thr_work","slug":"thr_work","session_id":"thr_work","state":"running","tool_calls":[{"id":"c1","kind":"read","title":"Read app.go","status":"completed","locations":[{"path":"app.go"}]}]},"at":"2026-11-24T15:00:02Z"}\n\n',
  ].join('')
  replace('fetch', async (url) => {
    requestedUrl = String(url)
    return new Response(sseBody, { headers: { 'content-type': 'text/event-stream' } })
  })

  const received = []
  let stop
  await new Promise((resolve) => {
    stop = api.openSessionEvents('thr_work', 4, (ev) => {
      received.push(ev)
      if (received.length === 2) resolve()
    })
  })
  stop()

  expect(requestedUrl).toBe('https://cloud.jaz.example/v1/threads/thr_work/events?format=session&after_seq=4')
  expect(received).toHaveLength(2)
  expect(received[0].type).toBe('acp_thought')
  expect(received[0].acp?.thought).toBe('Checking files.')
  expect(received[1].type).toBe('acp_tool')
  expect(received[1].acp?.tool_calls?.[0]).toMatchObject({
    id: 'c1',
    kind: 'read',
    title: 'Read app.go',
    status: 'completed',
    locations: [{ path: 'app.go' }],
  })
})

test('listCloudModelProfiles preserves reasoning efforts and Cloud thread/project controls call real endpoints', async () => {
  const { api } = fixture()
  const calls = []
  replace('fetch', async (url, init = {}) => {
    const parsed = new URL(String(url))
    const body = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : undefined
    calls.push({ method: init.method ?? 'GET', path: parsed.pathname, body })
    if (parsed.pathname === '/v1/models') {
      return Response.json({
        models: [
          {
            profile_id: 'vertex-default',
            provider: 'vertex',
            default_model: 'google/gemini-4-hydrogen',
            default_effort: 'high',
            models: [
              {
                value: 'google/gemini-4-hydrogen',
                label: 'gemini-4-hydrogen',
                reasoning: { efforts: ['low', 'medium', 'high'], default_effort: 'high', status: 'ready' },
              },
            ],
          },
        ],
      })
    }
    if (parsed.pathname === '/v1/threads/thr_1' && init.method === 'PATCH') {
      return Response.json({ id: 'thr_1', run_id: 'thr_1', title: body.title ?? 'Moved', space_id: body.space_id ?? null, status: 'idle', updated_at: '2026-11-24T15:00:00Z' })
    }
    if (parsed.pathname === '/v1/threads/thr_1' && init.method === 'DELETE') {
      return Response.json({ deleted: true, id: 'thr_1' })
    }
    if (parsed.pathname === '/v1/threads/thr_1/turns') {
      return Response.json({ turn: { id: 'waiting', thread_id: 'thr_1', status: 'queued' }, replayed: false, queued: true })
    }
    if (parsed.pathname === '/v1/threads/thr_1/cancel') {
      return Response.json({ canceled: false, thread_id: 'thr_1' })
    }
    if (parsed.pathname === '/v1/spaces' && init.method === 'POST') {
      return Response.json({ id: 'sp_priv', name: body.name, visibility: body.visibility, can_edit: true })
    }
    if (parsed.pathname === '/v1/spaces/sp_priv' && init.method === 'DELETE') {
      return Response.json({ deleted: true, id: 'sp_priv' })
    }
    return Response.json({}, { status: 404 })
  })

  const profiles = await api.listCloudModelProfiles()
  expect(profiles[0].models?.[0].reasoning).toEqual({
    efforts: ['low', 'medium', 'high'],
    default_effort: 'high',
    status: 'ready',
  })

  expect(await api.cancelSession('thr_1')).toEqual({ canceled: false, thread_id: 'thr_1' })
  await api.setSessionTitle('thr_1', 'Renamed')
  await api.moveSessionToSpace('thr_1', 'sp_priv')
  const comment = { type: 'selection', text: 'Current step', comment: 'Explain the next step' }
  await api.appendSessionPrompt('thr_1', '', {
    contexts: [{ id: 'quote', ...comment }], attachments: [{ id: 'file-1', name: 'design.png' }],
  }, { mode: 'queue', clientRequestId: 'later' })
  expect(calls.find((call) => call.path.endsWith('/turns')).body).toMatchObject({
    mode: 'queue', client_request_id: 'later', text: '', contexts: [comment], attachment_ids: ['file-1'],
  })
  await api.deleteSession('thr_1')

  const proj = await api.createProject({ name: 'Private Folder', visibility: 'private' })
  expect(proj.visibility).toBe('private')
  await api.deleteProject('sp_priv')

  expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
    'GET /v1/models',
    'POST /v1/threads/thr_1/cancel',
    'PATCH /v1/threads/thr_1',
    'PATCH /v1/threads/thr_1',
    'POST /v1/threads/thr_1/turns',
    'DELETE /v1/threads/thr_1',
    'POST /v1/spaces',
    'DELETE /v1/spaces/sp_priv',
  ])
})

test('project files and memory use the shared Project routes', async () => {
  const { api } = fixture()
  const calls = []
  const node = (path, kind = 'file') => ({ path, name: path.split('/').at(-1), kind, size_bytes: 3, updated_at: '2026-12-01T00:00:00Z' })
  replace('fetch', async (url, init = {}) => {
    const parsed = new URL(String(url))
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ method, path: parsed.pathname, query: Object.fromEntries(parsed.searchParams), body })
    if (parsed.pathname === '/v1/spaces/prj_1/files') {
      return method === 'DELETE' ? Response.json({ deleted: true, path: 'docs' }) : Response.json({ path: 'docs', entries: [node('docs/spec.md')] })
    }
    if (parsed.pathname === '/v1/spaces/prj_1/files/content') return Response.json(node(parsed.searchParams.get('path')))
    if (parsed.pathname === '/v1/spaces/prj_1/files/mkdir') return Response.json(node(body.path, 'dir'), { status: 201 })
    if (parsed.pathname === '/v1/spaces/prj_1/files/rename') return Response.json(node(body.new_path))
    if (parsed.pathname === '/v1/memory/pages/SHORT_TERM' && method === 'GET') return Response.json({ error: 'not found' }, { status: 404 })
    if (parsed.pathname === '/v1/memory/pages/SHORT_TERM') return Response.json({ slug: 'SHORT_TERM', body_md: body.content, version: 'v1' })
    return Response.json({}, { status: 404 })
  })

  expect(await api.projectFilesQuery('prj_1', 'docs').queryFn({})).toEqual([node('docs/spec.md')])
  const upload = new File(['abc'], 'a b.md', { type: 'text/markdown' })
  expect(await api.uploadProjectFile('prj_1', 'docs/a b.md', upload)).toEqual(node('docs/a b.md'))
  await api.makeProjectDir('prj_1', 'docs/drafts')
  await api.renameProjectFile('prj_1', 'docs/a b.md', 'docs/notes.md')
  await api.deleteProjectFile('prj_1', 'docs')
  const memory = api.projectMemorySource('prj_1')
  expect(await memory.load()).toEqual({ body_md: '', version: '' })
  expect(await memory.save('Ship Friday', '')).toMatchObject({ body_md: 'Ship Friday', version: 'v1' })

  expect(calls.map(({ method, path, query, body }) => [method, path, query, body])).toEqual([
    ['GET', '/v1/spaces/prj_1/files', { path: 'docs' }, undefined],
    ['PUT', '/v1/spaces/prj_1/files/content', { path: 'docs/a b.md' }, upload],
    ['POST', '/v1/spaces/prj_1/files/mkdir', {}, { path: 'docs/drafts', parents: false }],
    ['POST', '/v1/spaces/prj_1/files/rename', {}, { old_path: 'docs/a b.md', new_path: 'docs/notes.md' }],
    ['DELETE', '/v1/spaces/prj_1/files', { path: 'docs', recursive: '1' }, undefined],
    ['GET', '/v1/memory/pages/SHORT_TERM', { scope: 'space', scope_id: 'prj_1' }, undefined],
    ['PUT', '/v1/memory/pages/SHORT_TERM', { scope: 'space', scope_id: 'prj_1' }, { content: 'Ship Friday', expected_version: '' }],
  ])
})

test.each(['cloud', 'attached', 'local'])('%s replies keep native questions local', async (mode) => {
  const { api } = fixture({ web: mode === 'cloud' })
  api.setApiServerMode(mode === 'cloud' ? 'cloud' : 'local')
  if (mode === 'attached') api.setApiWorkspaceID('paired')
  const requests = []
  replace('fetch', async (url, init) => {
    requests.push([new URL(url).pathname, JSON.parse(init.body)])
    return Response.json({})
  })
  const reply = { request_id: 'question', text: 'yes' }
  if (mode === 'local') {
    await api.answerSessionInteractiveResponse('child', reply)
    expect(requests).toEqual([['/v1/sessions/child/interactive-response', reply]])
    return
  }
  await expect(api.answerSessionInteractiveResponse('child', reply)).rejects.toThrow('text replies')
  await api.answerSessionInteractiveResponse('child', { text: 'continue', plan_requested: true })
  expect(requests).toEqual([['/v1/threads/child/steer', {
    client_request_id: expect.any(String), mode: 'steer', text: 'continue', plan_requested: true,
  }]])
})

test('an obsolete execution choice cannot be dropped when creating a Cloud thread', async () => {
  const { api } = fixture({ web: true })
  api.setApiServerMode('cloud')
  let requests = 0
  replace('fetch', async () => {
    requests++
    return Response.json({})
  })
  await expect(api.createSession({ execution_mode: 'legacy' })).rejects.toThrow('execution choice is unavailable')
  expect(requests).toBe(0)
})

test.each([
  ['local', {}, 'Opening message'],
  ['cloud', {}, undefined],
  ['local', { backend: 'cloud', model_profile_id: 'openai' }, undefined],
  ['cloud', { title: 'Named thread' }, 'Named thread'],
])('opening a %s thread derives provisional titles at submission (%j)', async (mode, input, title) => {
  const { api } = fixture()
  api.setApiServerMode(mode, { create_with_initial_message: true })
  const requests = []
  replace('fetch', async (_url, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json({ error: 'Stop after creation' }, { status: 503 })
  })
  await expect(api.submitNewSession(input, ' Opening message ', {}, () => {})).rejects.toThrow('Stop after creation')
  expect(requests).toHaveLength(1)
  expect(requests[0].title).toBe(title)
})

test.each(['local', 'cloud'])('canonical %s history, queue and opening turn use the same endpoints', async (mode) => {
  const { api } = fixture()
  api.setApiServerMode(mode, {
    pagination: true,
    sse_resume: true,
    create_with_initial_message: true,
    queue_mutations: true,
  })
  const thread = { id: 'th', status: 'idle', created_at: '2026-11-22T12:05:00Z', updated_at: '2026-11-22T12:05:00Z' }
  const session = { ...thread, slug: 'th', runtime: 'acp', backend: mode }
  const requests = []
  let failed = false
  replace('fetch', async (url, init) => {
    const { pathname, search } = new URL(url)
    const body = init?.body ? JSON.parse(init.body) : undefined
    requests.push({ pathname, search, body })
    if (pathname === '/v1/threads') {
      if (!failed) {
        failed = true
        return Response.json({ error: 'Dispatch interrupted' }, { status: 503 })
      }
      return Response.json({ ...(mode === 'cloud' ? thread : session), opening_turn_id: 'opening' })
    }
    if (pathname === '/v1/threads/th/messages') {
      const latest = !new URLSearchParams(search).has('before_seq')
      return Response.json({
        session, messages: [], events: [],
        has_earlier: latest, oldest_seq: latest ? 30 : 1,
        server_head_seq: 48, replay_cursor: latest ? 48 : 29,
        last_seq: latest ? 48 : 29, latest_event_seq: latest ? 48 : 29, history_revision: 3,
        acp_state: 'idle',
      })
    }
    if (pathname === '/v1/threads/th/queue') {
      return Response.json({
        queue: [{ id: 'waiting', message: { text: body?.message.text ?? 'Next' } }],
      })
    }
    throw new Error(`Unexpected request ${pathname}`)
  })
  const attempt = { current: undefined }
  const opened = []
  const submit = () => api.submitNewSession({ title: 'Thread', directory: '/local-only' }, 'Opening message', {}, (prompt) => opened.push(prompt), attempt)
  await expect(submit()).rejects.toThrow('Dispatch interrupted')
  await submit()
  expect(requests[0].body).toEqual(requests[1].body)
  expect(requests[0].body).toMatchObject({ initial_message: { text: 'Opening message' } })
  expect(requests[0].body.idempotency_key).toBeTruthy()
  expect(requests[0].body.directory).toBe(mode === 'local' ? '/local-only' : undefined)
  expect(opened.map((item) => item.sessionId)).toEqual(['th'])

  const latest = await api.getSessionMessagesPage('th')
  const older = await api.getSessionMessagesPage('th', latest)
  expect(requests.slice(2).map((request) => request.search)).toEqual(['?limit=200', '?limit=200&before_seq=30&history_revision=3'])
  expect(older).toMatchObject({ server_head_seq: 48, replay_cursor: 29 })
  const mutation = await api.mutateSessionQueue('th', { op: 'edit', id: 'waiting', message: { text: 'Revised' } })
  expect(mutation).toEqual({
    queue: [{ id: 'waiting', message: { text: 'Revised' } }],
  })
})

test('cloudThreadToSession preserves failed error text and resolves Codex/Claude/Gemini/Grok profiles uniformly', () => {
  const { api } = fixture()
  const failed = api.cloudThreadToSession({
    id: 'thr_err',
    run_id: 'thr_err',
    title: 'Failed Codex',
    status: 'failed',
    error: 'codex_oauth api error (status 400): model not supported',
    model_profile_id: 'acp:codex',
    model: 'gpt-6.2-sol',
    updated_at: '2026-12-03T05:21:00Z',
  })
  expect(failed.status).toBe('error')
  expect(failed.error).toBe('codex_oauth api error (status 400): model not supported')
  expect(failed.runtime_ref?.agent).toBeUndefined()

  const profiles = [
    { profile_id: 'vertex-default', provider: 'vertex', agent: 'gemini', default_model: 'google/gemini-4-neon', default_effort: 'high', models: [{ value: 'google/gemini-4-neon', label: 'Gemini 4 Neon' }] },
    { profile_id: 'acp:codex', provider: 'codex_oauth', agent: 'codex', default_model: 'gpt-6.2-sol', default_effort: 'high', models: [{ value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] },
    { profile_id: 'acp:claude', provider: 'anthropic', agent: 'claude', default_model: 'claude-opus-5-5', default_effort: 'high', models: [{ value: 'claude-opus-5-5', label: 'Claude Opus 5.5' }] },
    { profile_id: 'acp:antigravity', provider: 'gemini', agent: 'antigravity', default_model: 'gemini-4-neon', default_effort: 'high', models: [{ value: 'gemini-4-neon', label: 'Gemini 4 Neon' }] },
    { profile_id: 'acp:grok', provider: 'grok', agent: 'grok', default_model: 'grok-4.7', default_effort: 'high', models: [{ value: 'grok-4.7', label: 'Grok 4.7' }] },
  ]
  for (const [selector, wantProfile, wantModel] of [
    ['codex', 'acp:codex', 'gpt-6.2-sol'],
    ['acp:codex', 'acp:codex', 'gpt-6.2-sol'],
    ['claude', 'acp:claude', 'claude-opus-5-5'],
    ['vertex-default', 'vertex-default', 'google/gemini-4-neon'],
    ['vertex', 'vertex-default', 'google/gemini-4-neon'],
    ['gemini', 'acp:antigravity', 'gemini-4-neon'],
    ['antigravity', 'acp:antigravity', 'gemini-4-neon'],
    ['grok', 'acp:grok', 'grok-4.7'],
  ]) {
    const resolved = api.resolveCloudModelSelection(profiles, { profileId: selector })
    expect(resolved.profileId).toBe(wantProfile)
    expect(resolved.model).toBe(wantModel)
  }
  expect(api.matchCloudModelProfile(profiles, 'kimi')).toBeUndefined()
  expect(api.matchCloudModelProfile(profiles, 'deleted-profile')).toBeUndefined()
})

import { build } from 'bun'
import { createRequire } from 'node:module'
import { URL } from 'node:url'

const bundle = await build({
  entrypoints: ['cloud-api-fixture'],
  target: 'browser',
  format: 'cjs',
  define: { 'import.meta.env': '{}' },
  plugins: [{
    name: 'cloud-api-fixture',
    setup(builder) {
      builder.onResolve({ filter: /^cloud-api-fixture$/ }, () => ({ path: 'entry', namespace: 'fixture' }))
      builder.onResolve({ filter: /^\//, namespace: 'fixture' }, (args) => ({ path: args.path, namespace: 'file' }))
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
        contents: [
          `export * from ${JSON.stringify(new URL('./serverTypes.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./cloudAuth.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./cloudMembers.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./boards.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./bots.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./archivedSessions.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./projects.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./cloudInstructions.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./cloudUploads.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./cloudUsage.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./cloudThreads.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./machineBridge.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./canonicalThreads.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./sessions.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./swarm.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('../../routes/-newSessionSubmission.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./sse.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./settings.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./client.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('../sessionPrompt.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('../cloudMachineConfig.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('../connectionProbe.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('../backends.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('../modelPicker.ts', import.meta.url).pathname)}`,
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

export function replace(name, value) {
  if (!originals.has(name)) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  }
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
}

export function restoreCloudApiGlobals() {
  for (const [name, descriptor] of originals) {
    if (descriptor) {
      Object.defineProperty(globalThis, name, descriptor)
    } else {
      delete globalThis[name]
    }
  }
  originals.clear()
}

export function fixture({ web = false, cloudUrl = '', locationHref = 'https://app.jaz.chat/', storedValues = [] } = {}) {
  const stored = new Map(storedValues)
  const sessionStored = new Map()
  const loc = new URL(locationHref)
  const localStorage = {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: (key) => stored.delete(key),
  }
  const sessionStorage = {
    getItem: (key) => sessionStored.get(key) ?? null,
    setItem: (key, value) => sessionStored.set(key, value),
    removeItem: (key) => sessionStored.delete(key),
  }
  replace('window', {
    location: {
      href: loc.href,
      origin: loc.origin,
      pathname: loc.pathname,
      search: loc.search,
      hash: loc.hash,
    },
    history: {
      state: null,
      replaceState() {},
    },
    addEventListener() {},
    localStorage,
    sessionStorage,
    jaz: web ? undefined : {
      apiBaseUrl: 'http://127.0.0.1:5299',
      cloudUrl,
      localEnabled: true,
      windowKind: 'main',
    },
  })
  replace('localStorage', localStorage)
  replace('sessionStorage', sessionStorage)

  const module = { exports: {} }
  evaluate(require, module, module.exports)
  const api = module.exports
  api.setApiBaseUrl('https://cloud.jaz.example')
  api.setApiServerMode('cloud')
  api.setApiAuthToken('https://cloud.jaz.example', 'oidc-session-token', {
    token: 'rt_signed_abc',
    expires_at: '2099-01-01T00:00:00Z',
  })
  return { api, stored, sessionStored }
}

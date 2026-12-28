import { expect, test } from 'bun:test'
import { build } from 'bun'
import { createRequire } from 'node:module'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'
import { PLUGIN_BATCH } from './pluginCatalogBrowse'

const siblingExternals = new Set([
  './AddPluginModal',
  './CloudGitHubPluginSection',
  './ConnectionQRModal',
  './MarketplacesModal',
  './PluginDetailModal',
  './PluginVisuals',
  './useCloudGitHubPlugin',
  './usePluginSignIn',
])

const bundle = await build({
  entrypoints: [new URL('./PluginsSettings.tsx', import.meta.url).pathname],
  target: 'browser',
  format: 'cjs',
  external: [
    'react',
    'react/jsx-runtime',
    'react/jsx-dev-runtime',
    'lucide-react',
    '@tanstack/react-query',
    '@/components/settings/CloudSessionExpiredCard',
    '@/components/ui/Button',
    '@/components/ui/IconButton',
    '@/components/ui/PeekList',
    '@/components/ui/Popover',
    '@/components/ui/SearchField',
    '@/components/ui/Skeleton',
    '@/components/ui/toast',
    '@/lib/api/cloudGitHub',
    '@/lib/api/plugins',
    '@/lib/cloudSession',
    '@/lib/cloudWorkspaceDisplay',
    '@/lib/query/keys',
  ],
  plugins: [
    {
      name: 'externalize-siblings',
      setup(builder) {
        builder.onResolve({ filter: /^\.\// }, (args) => {
          if (siblingExternals.has(args.path)) {
            return { path: args.path, external: true }
          }
          return null
        })
      },
    },
  ],
  define: { 'import.meta.env': '{}' },
})
if (!bundle.success) {
  throw new AggregateError(bundle.logs)
}
const evaluate = new Function('require', 'module', 'exports', await bundle.outputs[0].text())
const require = createRequire(import.meta.url)

function renderPluginsSettings({
  isCloudActive,
  role,
  sources = [],
  plugins = [],
  catalog = {},
}) {
  let refreshCalls = 0
  const effects = []
  const toasts = []
  const installPlugin = async () => ({ plugins: [] })
  let reportInstalled
  const isViewer = Boolean(isCloudActive && role === 'viewer')
  const workspace = isCloudActive
    ? {
        id: 'ws_example',
        url: 'https://workspaces.example.com',
        org_id: 'org_example',
        org_name: 'Example Systems',
        email: `${role}@example.com`,
        display_name: role,
        role,
      }
    : null

  const mod = { exports: {} }
  evaluate(
    (name) => {
      if (name === 'react') {
        return {
          ...React,
          useEffect: (fn) => {
            effects.push(fn)
          },
        }
      }
      if (name === '@tanstack/react-query') {
        return {
          useMutation: ({ mutationFn, onSuccess }) => {
            if (mutationFn === installPlugin) reportInstalled = onSuccess
            return { mutate: () => {}, isPending: false, variables: undefined }
          },
          useQueryClient: () => ({
            invalidateQueries: () => Promise.resolve(),
            setQueryData: () => {},
          }),
        }
      }
      if (name === '@/components/ui/toast') {
        return { useToast: () => (message) => toasts.push(message) }
      }
      if (name === '@/components/ui/Button') {
        return {
          Button: ({ children, ...props }) => React.createElement('button', props, children),
        }
      }
      if (name === '@/components/ui/IconButton') {
        return {
          IconButton: ({ children, ...props }) => React.createElement('button', props, children),
        }
      }
      if (name === '@/components/ui/PeekList') {
        return { PeekList: ({ items }) => React.createElement('div', null, items) }
      }
      if (name === '@/components/ui/Popover') {
        return {
          Popover: ({ trigger, children }) => React.createElement('div', null, trigger, children),
          MenuRow: ({ children }) => React.createElement('button', null, children),
        }
      }
      if (name === '@/components/ui/SearchField') {
        return { SearchField: () => React.createElement('input', { type: 'search' }) }
      }
      if (name === '@/components/ui/Skeleton') {
        return { SkeletonRows: () => React.createElement('div') }
      }
      if (name === '@/components/settings/CloudSessionExpiredCard') {
        return { CloudSessionExpiredCard: () => null }
      }
      if (name === '@/lib/api/cloudGitHub') {
        return { isCloudAuthExpiredError: () => false }
      }
      if (name === '@/lib/api/plugins') {
        return {
          addPluginSource: async () => ({}),
          disconnectPluginAccount: async () => ({}),
          installPlugin,
          refreshPluginSources: async () => {
            refreshCalls += 1
            return { plugins, sources }
          },
          removePlugin: async () => ({}),
          removePluginSource: async () => ({}),
          setPluginEnabled: async () => ({}),
          updatePlugin: async () => ({ plugins: [] }),
        }
      }
      if (name === '@/lib/cloudSession') {
        return {
          useCloudSession: () => ({
            active: isCloudActive,
            source: isCloudActive ? 'primary' : null,
            status: isCloudActive ? 'connected' : 'disconnected',
            activeWorkspaceId: workspace?.id ?? 'local',
            workspaces: workspace ? [workspace] : [],
            url: workspace?.url ?? '',
            user: workspace
              ? {
                  id: 'usr_1',
                  org_id: 'org_example',
                  org_name: 'Example Systems',
                  email: workspace.email,
                  display_name: workspace.display_name,
                  role,
                }
              : null,
            error: null,
            oidcLoginUrl: '/v1/auth/login',
            capabilities: {},
            lastSyncAt: '',
          }),
          useIsCloudViewer: () => isViewer,
        }
      }
      if (name === '@/lib/cloudWorkspaceDisplay') {
        return { activeCloudWorkspace: () => workspace }
      }
      if (name === '@/lib/query/keys') {
        return { keys: { plugins: ['plugins'], mcpServers: ['mcpServers'], mcpApps: ['mcpApps'] } }
      }
      if (name === './AddPluginModal') {
        return { AddPluginModal: () => null }
      }
      if (name === './CloudGitHubPluginSection') {
        return { CloudGitHubPluginSection: () => null }
      }
      if (name === './ConnectionQRModal') {
        return { ConnectionQRModal: () => null }
      }
      if (name === './MarketplacesModal') {
        return { MarketplacesModal: () => null }
      }
      if (name === './PluginDetailModal') {
        return { PluginDetailModal: () => null }
      }
      if (name === './PluginVisuals') {
        return { PluginAvatar: () => null }
      }
      if (name === './useCloudGitHubPlugin') {
        return {
          CLOUD_GITHUB_ACCOUNT_ID: 'github-default',
          useCloudGitHubPlugin: () => ({
            id: 'github',
            plugin: null,
            statusQuery: {},
            canQuickConnect: false,
            connecting: false,
            disconnecting: false,
            connect: () => {},
            disconnect: () => {},
            startInstallRefresh: () => {},
          }),
        }
      }
      if (name === './usePluginSignIn') {
        const query = {
          isPending: false,
          isSuccess: true,
          isError: false,
          isFetching: false,
          error: null,
          data: { plugins, sources },
          refetch: () => Promise.resolve(),
          ...catalog,
        }
        return {
          usePluginSignIn: () => ({
            catalog: query,
            plugins: query.data?.plugins ?? [],
            isConnecting: false,
            connectingPluginID: null,
            start: () => {},
            qrModal: {},
          }),
        }
      }
      return require(name)
    },
    mod,
    mod.exports,
  )

  const html = renderToStaticMarkup(React.createElement(mod.exports.PluginsSettings))
  for (const fn of effects) {
    fn()
  }
  return { html, refreshCalls, reportInstalled, toasts }
}

test('PluginsSettings skips mount auto-refresh and hides admin refresh controls for Cloud viewers and non-admin members', () => {
  const viewerEmpty = renderPluginsSettings({ isCloudActive: true, role: 'viewer', sources: [] })
  expect(viewerEmpty.refreshCalls).toBe(0)
  expect(viewerEmpty.html).not.toContain('Refresh plugin catalogs')
  expect(viewerEmpty.html).not.toContain('Manage Git marketplaces')

  const viewerStale = renderPluginsSettings({
    isCloudActive: true,
    role: 'viewer',
    sources: [{ id: 'src_1', repository: 'https://git.example/plugins', checked_at: '2020-01-01T00:00:00Z' }],
  })
  expect(viewerStale.refreshCalls).toBe(0)

  const memberEmpty = renderPluginsSettings({ isCloudActive: true, role: 'member', sources: [] })
  expect(memberEmpty.refreshCalls).toBe(0)
  expect(memberEmpty.html).not.toContain('Refresh plugin catalogs')
})

test('PluginsSettings auto-refreshes stale/empty catalogs and exposes refresh controls for Cloud admins and Local sessions', () => {
  const cloudAdmin = renderPluginsSettings({ isCloudActive: true, role: 'admin', sources: [] })
  expect(cloudAdmin.refreshCalls).toBe(1)
  expect(cloudAdmin.html).toContain('Refresh plugin catalogs')
  expect(cloudAdmin.html).toContain('Manage Git marketplaces')

  const localSession = renderPluginsSettings({ isCloudActive: false, role: '', sources: [] })
  expect(localSession.refreshCalls).toBe(1)
  expect(localSession.html).toContain('Refresh plugin catalogs')
})

function catalogPlugins(count) {
  return Array.from({ length: count }, (_, i) => {
    const name = `Plugin ${String(i).padStart(3, '0')}`
    return {
      id: name.toLowerCase().replace(' ', '-'),
      name,
      display_name: name,
      category: i < 50 ? 'development' : 'finance',
      origin: 'marketplace',
      installed: false,
      enabled: false,
      icon: { kind: 'initials', value: 'Pl' },
    }
  })
}

const renderedRows = (html) => html.match(/>Plugin \d{3}</g) ?? []

test('the Marketplace grid labels + with the plugin name, and Disconnect says who it is for', () => {
  const git = { origin: 'git', installed: true, enabled: true, icon: { kind: 'initials', value: 'Pl' } }
  const plugins = [
    { ...git, id: 'reports', name: 'reports', display_name: 'Reports' },
    { ...git, id: 'tenders', name: 'tenders', display_name: 'Tenders', skills: [{ name: 'query' }],
      auth: { kind: 'mcp_oauth', status: 'available', connected: true, accounts: [{ id: 'a', provider: 'tenders' }] } },
    { ...git, id: 'wolfram', name: 'wolfram', display_name: 'Wolfram', origin: 'marketplace', installed: false,
      enabled: false, source: { repository: 'example/catalog' } },
  ]
  const buttons = (session) => {
    const { html } = renderPluginsSettings({ ...session, plugins })
    expect(html).not.toMatch(/Install|Uninstall|Remove/)
    expect(html).toMatch(/aria-label="Connect Wolfram"[^>]*><svg[^>]*lucide-plus/)
    return html.match(/Disconnect[^<"]*(?=<\/button>)/g)
  }
  // The built-in 3D Model Viewer comes first and only ever disconnects on this device.
  expect(buttons({ isCloudActive: false, role: '' })).toEqual(['Disconnect', 'Disconnect', 'Disconnect account', 'Disconnect'])
  expect(buttons({ isCloudActive: true, role: 'admin' })).toEqual([
    'Disconnect', 'Disconnect for everyone', 'Disconnect account', 'Disconnect for everyone',
  ])
})

test('an installed plugin without its account is offered for connecting, not listed as Connected', () => {
  const higgsfield = {
    id: 'higgsfield', name: 'higgsfield', display_name: 'Higgsfield', origin: 'git', category: 'ai', installed: true,
    enabled: true, icon: { kind: 'initials', value: 'Hi' },
    auth: { kind: 'mcp_oauth', status: 'available', connected: false },
  }
  const { html } = renderPluginsSettings({ isCloudActive: false, role: '', plugins: [higgsfield] })
  const [connected, catalog] = html.split('>AI</h3>')
  expect(connected).toContain('>3D Model Viewer<')
  expect(connected).not.toContain('Higgsfield')
  expect(catalog).toContain('aria-label="Connect Higgsfield"')
})

test('a new plugin is called Connected only when no sign-in or setting is left', () => {
  const { reportInstalled, toasts } = renderPluginsSettings({ isCloudActive: false, role: '' })
  const ready = { id: 'ready', display_name: 'Ready', origin: 'git', installed: true, enabled: true }
  const input = { repository: 'example/catalog' }
  reportInstalled({ plugins: [ready] }, input)
  reportInstalled({ plugins: [{ ...ready, auth: { kind: 'mcp_oauth', status: 'available', connected: false } }] }, input)
  reportInstalled({ plugins: [{ ...ready, config_variables: [{ name: 'API_KEY', required: true }] }] }, input)
  expect(toasts).toEqual(['Connected Ready', 'Added Ready', 'Added Ready'])
})

test('PluginsSettings renders the first batch under one header per category with no page controls', () => {
  const { html } = renderPluginsSettings({ isCloudActive: false, role: '', plugins: catalogPlugins(100) })
  expect(renderedRows(html)).toHaveLength(PLUGIN_BATCH)
  expect(html.match(/>Development<\/h3>/g)).toHaveLength(1)
  expect(html).not.toContain('>Finance</h3>')
  expect(html).toContain('100 available')
  expect(html).not.toContain('Next plugins')
  expect(html).not.toContain('Previous plugins')
})

test('PluginsSettings keeps loaded plugins and offers Retry when a catalog refetch fails', () => {
  const error = new Error('Network down')
  const refetchFailed = renderPluginsSettings({
    isCloudActive: true,
    role: 'admin',
    plugins: catalogPlugins(100),
    catalog: { isSuccess: false, isError: true, error },
  })
  expect(refetchFailed.html).toContain('Network down')
  expect(refetchFailed.html).toContain('Retry')
  expect(renderedRows(refetchFailed.html)).toHaveLength(PLUGIN_BATCH)

  const loadFailed = renderPluginsSettings({
    isCloudActive: true,
    role: 'admin',
    catalog: { isSuccess: false, isError: true, error, data: undefined },
  })
  expect(loadFailed.html).toContain('Network down')
  expect(loadFailed.html).toContain('Retry')
  expect(loadFailed.html).not.toContain('No plugins available')
})

test('a Cloud member can use + to reopen the device viewer details and reconnect from the modal', async () => {
  expect(await offscreen('plugins', 'plugins', { '@/lib/cloudSession': 'plugins-cloud.ts' })).toEqual({
    seen: false,
    result: {
      connected: ['3D Model Viewer', 'Tasks'],
      open: { disconnect: true, connect: false, switch: false },
      disconnected: { disconnect: false, connect: true, switch: false },
      offered: { connected: ['Tasks'], popular: ['3D Model Viewer', 'GitHub'] },
      reconnected: ['3D Model Viewer', 'Tasks'],
    },
  })
}, 30_000)

test('+ opens the same details as the card and waits for Connect before adding, saving variables or signing in', async () => {
  expect(await offscreen('plugin-variables', null)).toEqual({
    seen: false,
    result: {
      sameDetails: true,
      optional: true,
      retained: 'invalid',
      calls: [
        { SERVER_URL: 'invalid' }, { SERVER_URL: 'https://inventory.example' },
        '/v1/plugins/inventory/connect', '/v1/plugins/inventory/connect',
        'reports', '/v1/plugins/reports/connect',
        'orders', { SERVER_URL: 'https://orders.example/api/mcp' }, '/v1/plugins/orders/connect',
        '/v1/plugins/calendar/connect',
      ],
    },
  })
}, 20_000)

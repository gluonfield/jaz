import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { MessageMarkdown } from '@/components/session/MessageMarkdown'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { PluginsSettings } from '@/components/settings/PluginsSettings'
import { pluginCatalogQuery, type Plugin, type PluginCatalog } from '@/lib/api/plugins'

export async function exerciseMarketplace(): Promise<void> {
  const source = { repository: 'example/catalog', commit: 'deadbeef', path: 'plugins/example' }
  const logo = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="16" height="16"%3E%3Ccircle fill="red" cx="8" cy="8" r="8"/%3E%3C/svg%3E'
  await exercisePluginSuggestions(logo)
  const base = { origin: 'marketplace', installed: false, enabled: false, source } as const
  const plugins: Plugin[] = [
    { ...base, id: 'publisher', name: 'publisher', display_name: 'Publisher', repository: 'git@github.com:Publisher/Plugin.git', homepage: 'https://publisher.example/', icon: { kind: 'initials', value: 'PU' }, icon_data_url: logo },
    { ...base, id: 'homepage', name: 'homepage', display_name: 'Homepage', repository: 'https://github.com/Example/Catalog.git', homepage: 'https://homepage.example/docs', icon: { kind: 'data', value: 'data:image/png;base64,broken' } },
    { ...base, id: 'unsafe', name: 'unsafe', display_name: 'Unsafe', repository: 'javascript:alert(1)', icon: { kind: 'initials', value: 'UN' } },
  ]
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  client.setQueryData<PluginCatalog>(pluginCatalogQuery.queryKey, { plugins, sources: [] })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  try {
    await window.smoke.reducedMotion(false)
    flushSync(() => root.render(<QueryClientProvider client={client}><PluginsSettings /></QueryClientProvider>))
    for (const [name, expected] of [
      ['Publisher', 'https://github.com/publisher/plugin'],
      ['Homepage', 'https://homepage.example/docs'],
      ['Unsafe', 'https://github.com/example/catalog'],
    ]) {
      const card = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes(name))
      if (!card) throw new Error(`Missing Marketplace card for ${name}`)
      if (name === 'Publisher') {
        const image = card.querySelector('img')
        await image?.decode()
        if (!image?.naturalWidth) throw new Error('Marketplace logo did not render')
      }
      flushSync(() => card.click())
      const dialog = document.querySelector('[role="dialog"]')
      const label = [...(dialog?.querySelectorAll('dt') ?? [])].find((term) => term.textContent === 'Source')
      const link = label?.nextElementSibling?.querySelector('a')
      if (link?.href !== expected) throw new Error(`Wrong Source for ${name}: ${link?.href}`)
      if (link.textContent?.includes(source.commit) !== (name === 'Unsafe')) throw new Error(`Wrong revision displayed for ${name}`)
      if (name === 'Publisher') {
        link.click()
        if (!(await window.smoke.openedURLs()).includes(expected)) throw new Error('Source click did not open the upstream link')
      }
      if (name === 'Homepage') {
        for (const image of [card.querySelector('img'), dialog?.querySelector('img')]) {
          await image?.decode().catch(() => undefined)
        }
        const deadline = performance.now() + 3000
        while (card.querySelector('img') || dialog?.querySelector('img') || !card.querySelector('[aria-hidden="true"]')?.textContent?.includes('HO')) {
          if (performance.now() > deadline) throw new Error('A broken logo did not fall back to initials')
          await new Promise(requestAnimationFrame)
        }
      }
      const close = dialog?.querySelector<HTMLButtonElement>('button[aria-label="Close"]')
      if (!close) throw new Error('Marketplace details could not close')
      flushSync(() => close.click())
    }

    const add = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Add')
    if (!add) throw new Error('Missing Add plugin button')
    flushSync(() => add.click())
    const panel = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Add plugin from Git"]')
    if (!panel) throw new Error('Could not open Add plugin')
    const settled = () => getComputedStyle(panel).transform === 'none' && !panel.getAnimations().length
    const deadline = performance.now() + 3000
    while (!settled()) {
      if (performance.now() > deadline) throw new Error('Add plugin did not finish opening')
      await new Promise(requestAnimationFrame)
    }
    for (const label of ['Add marketplace', 'Connect plugin']) {
      const tab = [...panel.querySelectorAll('button')].find((button) => button.textContent === label)
      if (!tab) throw new Error(`Missing ${label} tab`)
      await new Promise(requestAnimationFrame)
      const start = panel.getBoundingClientRect().height
      flushSync(() => tab.click())
      if (Math.abs(panel.getBoundingClientRect().height - start) > 1) throw new Error(`${label} jumped to its final height`)
      do {
        await new Promise(requestAnimationFrame)
        const rect = panel.getBoundingClientRect()
        if (Math.abs(rect.top + rect.bottom - innerHeight) > 2) throw new Error(`${label} jumped off centre during resize`)
        if (performance.now() > deadline) throw new Error(`${label} did not settle`)
      } while (!settled())
      if (tab.getAttribute('aria-pressed') !== 'true') throw new Error(`Could not switch to ${label}`)
    }
  } finally {
    flushSync(() => root.unmount())
    host.remove()
    client.clear()
    await window.smoke.reducedMotion(reduced)
  }
}

async function exercisePluginSuggestions(logo: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const host = document.body.appendChild(document.createElement('div'))
  host.className = 'fixed inset-0 z-20 grid place-items-center bg-bg p-6'
  const root = createRoot(host)
  const original = window.fetch
  const source = { id: 'market', path: 'plugins/wolfram', repository: 'example/market', commit: 'abc' }
  let installed = false
  let installs = 0
  let needsSignIn = false
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/'] }),
    routeTree: createRootRoute({ component: () => <div className="w-full max-w-md">
      <MessageMarkdown text={'jaz://plugin/wolfram\njaz://plugin/slack'} />
    </div> }),
  })
  window.fetch = async (input, init) => {
    const { pathname } = new URL(String(input), location.origin)
    const wolfram = { id: 'wolfram', name: 'wolfram', display_name: 'Wolfram', installed, enabled: installed,
      source, icon: { kind: 'data', value: logo }, origin: installed ? 'git' : 'marketplace' }
    if (pathname === '/v1/plugins') {
      const builtins = ['slack', 'gmail', 'google_drive', 'google_calendar'].map((id) => ({
        id, name: id, display_name: id === 'slack' ? 'Slack' : id, origin: 'builtin', installed: true, enabled: true,
        icon: { kind: 'asset', value: id }, auth: { kind: 'oauth', status: 'available', connected: false },
      }))
      return Response.json({ plugins: [wolfram, ...builtins] })
    }
    if (pathname === '/v1/plugins/install' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      if (body.plugin_id !== wolfram.id || body.source_id !== source.id) throw new Error('Wrong marketplace target')
      installs++
      installed = true
      const auth = needsSignIn ? { kind: 'mcp_oauth', status: 'available', connected: false } : undefined
      return Response.json({ plugins: [{ ...wolfram, installed, enabled: true, auth }] })
    }
    const signIn = pathname.match(/^\/v1\/plugins\/(\w+)\/connect$/)
    if (signIn && init?.method === 'POST') {
      return Response.json({ type: 'oauth', auth_url: `https://example.test/${signIn[1]}` })
    }
    return original(input, init)
  }
  const until = async (ready: () => unknown) => {
    const deadline = Date.now() + 5000
    while (!await ready()) {
      if (Date.now() > deadline) throw new Error('Plugin suggestion did not update: ' + host.textContent)
      await new Promise(requestAnimationFrame)
    }
  }
  const row = (id: string) => host.querySelector(`a[href*="plugin=${id}"]`)?.parentElement
  const button = (label: string, id: string) => [...row(id)?.querySelectorAll('button') ?? []].find((b) => b.textContent === label)
  try {
    root.render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
    await until(() => button('Connect', 'wolfram'))
    const preview = host.querySelector<HTMLAnchorElement>('a[href*="plugin=wolfram"]')
    const browse = [...host.querySelectorAll('a')].find((a) => a.textContent?.includes('Browse more plugins'))
    const image = preview?.querySelector('img')
    await image?.decode()
    if (!image?.naturalWidth || !preview || !browse) throw new Error('Missing preview, icon or Marketplace link')
    preview.click()
    await until(() => router.state.location.search.plugin === 'wolfram')
    browse.click()
    await until(() => router.state.location.search.settings === 'plugins' && !router.state.location.search.plugin)
    button('Connect', 'wolfram')?.click()
    await until(() => row('wolfram')?.textContent?.includes('Connected'))
    if (installs !== 1 || button('Connect', 'wolfram')) throw new Error('Plugin not connected exactly once')
    installed = false
    await client.invalidateQueries({ queryKey: pluginCatalogQuery.queryKey })
    await until(() => button('Connect', 'wolfram'))
    button('Connect', 'slack')?.click()
    await until(async () => (await window.smoke.openedURLs()).includes('https://example.test/slack'))
    needsSignIn = true
    button('Connect', 'wolfram')?.click()
    await until(async () => (await window.smoke.openedURLs()).includes('https://example.test/wolfram'))
  } finally {
    root.unmount()
    client.clear()
    host.remove()
    window.fetch = original
  }
}

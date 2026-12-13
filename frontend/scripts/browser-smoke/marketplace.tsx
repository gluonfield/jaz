import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { PluginsSettings } from '@/components/settings/PluginsSettings'
import { pluginCatalogQuery, type Plugin, type PluginCatalog } from '@/lib/api/plugins'

export async function exerciseMarketplace(): Promise<void> {
  const source = { repository: 'example/catalog', commit: 'deadbeef', path: 'plugins/example' }
  const logo = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="16" height="16"%3E%3Ccircle cx="8" cy="8" r="8"/%3E%3C/svg%3E'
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
    for (const label of ['Add marketplace', 'Install plugin']) {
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

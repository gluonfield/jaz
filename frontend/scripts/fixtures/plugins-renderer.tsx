import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { PluginsSettings } from '@/components/settings/PluginsSettings'
import { ToastProvider } from '@/components/ui/toast'
import type { Plugin } from '@/lib/api/plugins'
import { keys } from '@/lib/query/keys'

// The Plugins page of a Cloud member with Tasks connected and Linear on offer.
// The backend answers nothing, so only the device's own viewer can change.
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
const plugin = (id: string, name: string, fields: Partial<Plugin>) => ({
  id, name: id, display_name: name, origin: 'marketplace', icon: { kind: 'initials', value: name.slice(0, 2) }, ...fields,
} as Plugin)
client.setQueryData(keys.plugins, {
  plugins: [
    plugin('tasks', 'Tasks', { installed: true, enabled: true, auth: { kind: 'mcp_oauth', status: 'available', connected: true, accounts: [{ id: 'tasks-1', provider: 'tasks' }] } }),
    plugin('linear', 'Linear', { installed: false, enabled: false, category: 'productivity', source: { repository: 'example/catalog', commit: 'c0ffee' } }),
  ],
  sources: [],
})
window.fetch = async () => new Response('{}', { status: 500 })
createRoot(document.body.appendChild(document.createElement('div'))).render(
  <QueryClientProvider client={client}>
    <ToastProvider>
      <PluginsSettings />
    </ToastProvider>
  </QueryClientProvider>,
)

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
const until = async (ready: () => unknown) => {
  for (let tries = 0; !ready(); tries++) {
    if (tries > 300) throw new Error(`Timed out waiting for ${ready}`)
    await frame()
  }
}
const section = (label: string) => [...document.querySelectorAll('h3')].find((heading) => heading.textContent === label)?.parentElement
const names = (label: string) => [...section(label)?.querySelectorAll('p.font-medium') ?? []].map((name) => name.textContent)
const dialog = () => document.querySelector('[role=dialog]')
const button = (scope: ParentNode | null, label: string) =>
  [...scope?.querySelectorAll<HTMLButtonElement>('button') ?? []].find((element) => element.textContent?.trim() === label || element.getAttribute('aria-label') === label)
// What the viewer's details offer: its action, and whether the Enabled switch shows.
const details = () => ({ disconnect: Boolean(button(dialog(), 'Disconnect')), connect: Boolean(button(dialog(), 'Connect')), switch: Boolean(dialog()?.querySelector('[role=switch]')) })

// Reopening the details with + must leave the viewer disconnected until Connect.
Object.assign(window, {
  scenario: async () => {
    await until(() => section('Connected'))
    const connected = names('Connected')
    ;[...section('Connected')!.querySelectorAll('p.font-medium')].find((name) => name.textContent === '3D Model Viewer')!.closest('button')!.click()
    await until(() => button(dialog(), 'Disconnect'))
    const open = details()
    button(dialog(), 'Disconnect')!.click()
    await until(() => button(dialog(), 'Connect'))
    const disconnected = details()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await until(() => !dialog())
    const offered = { connected: names('Connected'), popular: names('Popular') }
    button(document, 'Connect 3D Model Viewer')!.click()
    await until(() => button(dialog(), 'Connect'))
    button(dialog(), 'Connect')!.click()
    await until(() => names('Connected').includes('3D Model Viewer'))
    return { connected, open, disconnected, offered, reconnected: names('Connected') }
  },
})

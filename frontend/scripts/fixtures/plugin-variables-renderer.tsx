import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { PluginsSettings } from '@/components/settings/PluginsSettings'
import { ToastProvider } from '@/components/ui/toast'
import type { Plugin } from '@/lib/api/plugins'

const plugin: Plugin = {
  id: 'inventory', name: 'inventory', display_name: 'Inventory', origin: 'marketplace',
  icon: { kind: 'initials', value: 'IN' }, installed: false, enabled: false,
  source: { repository: 'example/catalog', commit: 'c0ffee' },
  config_variables: [{ name: 'SERVER_URL', description: 'Use your own server or leave blank to use the hosted service.' }],
  auth: { kind: 'mcp_oauth', connected: false, status: 'available' },
}
const reports: Plugin = {
  ...plugin, id: 'reports', name: 'reports', display_name: 'Reports', config_variables: undefined, auth: undefined,
}
const orders: Plugin = {
  ...plugin, id: 'orders', name: 'orders', display_name: 'Orders', auth: undefined,
}
const calendar: Plugin = {
  ...plugin, id: 'calendar', name: 'calendar', display_name: 'Calendar', config_variables: undefined,
}
const catalog = [plugin, reports, orders, calendar]
const calls: Array<string | Record<string, string>> = []
window.open = () => null
window.fetch = async (input, init) => {
  const path = new URL(String(input), location.href).pathname
  if (path === '/v1/plugins') return Response.json({ plugins: catalog, sources: [{ checked_at: new Date().toISOString() }] })
  if (path === '/v1/plugins/install') {
    const { plugin_id } = JSON.parse(String(init?.body))
    calls.push(plugin_id)
    const added = catalog.find((item) => item.id === plugin_id)!
    added.installed = true
    added.enabled = true
    added.auth = { kind: 'oauth', connected: false, status: 'available' }
    added.config_variables = plugin.config_variables
    return Response.json({ plugins: [added] })
  }
  if (path.endsWith('/config') && init?.method === 'PUT') {
    const item = catalog.find((entry) => path === `/v1/plugins/${entry.id}/config`)!
    const { values } = JSON.parse(String(init.body))
    calls.push(values)
    if (values.SERVER_URL === 'invalid') return Response.json({ error: 'Invalid URL' }, { status: 400 })
    item.config_set = { SERVER_URL: true }
    return Response.json(item)
  }
  if (path.endsWith('/connect') && init?.method === 'POST') {
    calls.push(path)
    return Response.json({ type: 'oauth', auth_url: 'https://example.invalid/sign-in' })
  }
  return new Response(null, { status: 404 })
}

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
createRoot(document.body.appendChild(document.createElement('div'))).render(
  <QueryClientProvider client={client}>
    <ToastProvider><PluginsSettings /></ToastProvider>
  </QueryClientProvider>,
)

const until = async (ready: () => unknown) => {
  const deadline = performance.now() + 5000
  while (!ready()) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${ready}: ${document.body.innerText.slice(-400)}`)
    await new Promise(requestAnimationFrame)
  }
}
const dialog = () => document.querySelector<HTMLElement>('[role=dialog]')
const openWithPlus = async (name: string) => {
  const button = () => document.querySelector<HTMLButtonElement>(`[aria-label="Connect ${name}"]`)
  await until(button)
  const before = calls.length
  button()!.click()
  await until(() => dialog()?.getAttribute('aria-label') === name)
  if (calls.length !== before) throw new Error(`Opening ${name} sent a request before Connect`)
}
const submit = () => [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')].find((el) => el.innerText === 'Connect')!.click()
const field = () => document.querySelector<HTMLInputElement>('[role=dialog] input')!
const enter = (value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value)
  field().dispatchEvent(new Event('input', { bubbles: true }))
}
Object.assign(window, {
  scenario: async () => {
    await openWithPlus('Inventory')
    const optional = field().checkVisibility() && !field().required && field().closest('label')!.innerText.includes('Optional')
    const plusDetails = dialog()!.innerText
    dialog()!.querySelector<HTMLButtonElement>('[aria-label=Close]')!.click()
    await until(() => !dialog())
    const card = [...document.querySelectorAll('button')].find((button) => button.textContent?.includes('Inventory'))
    card!.click()
    await until(dialog)
    const sameDetails = dialog()!.innerText === plusDetails
    enter('invalid')
    submit()
    await until(() => document.querySelector('[role=dialog] [role=alert]'))
    const retained = field().value
    enter('https://inventory.example')
    submit()
    await until(() => !dialog())
    await openWithPlus('Inventory')
    enter('temporary')
    enter('')
    submit()
    await until(() => !dialog())
    await openWithPlus('Reports')
    submit()
    await until(() => dialog()?.querySelector('input:enabled'))
    submit()
    await until(() => !dialog())
    await openWithPlus('Orders')
    enter('https://orders.example/api/mcp')
    submit()
    await until(() => !dialog())
    await openWithPlus('Calendar')
    submit()
    await until(() => !dialog())
    return { sameDetails, optional, retained, calls }
  },
})

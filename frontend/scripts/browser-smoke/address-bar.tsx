import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserPanelSlot, BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import type { PreviewWebviewElement } from '@/components/session/previewWebview'
import { useBrowserSessions } from '@/lib/browserSessions'
import { keys } from '@/lib/query/keys'
import { StrictMode, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'

function Tabs({ shown }: { shown: string }) {
  const sessions = useBrowserSessions()
  useLayoutEffect(() => {
    sessions.openTab('neighbour', `${location.origin}/target?address=neighbour`)
    sessions.openTab('owner', `${location.origin}/target?address=owner`)
  }, [sessions])
  return <BrowserPanelSlot sessionId={shown} visible />
}

export async function exerciseAddressBar(): Promise<void> {
  const element = document.createElement('div')
  element.style.cssText = 'position:fixed;inset:0;background:var(--color-bg);z-index:1'
  document.body.append(element)
  const root = createRoot(element)
  try {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(keys.browserSettings, { enabled: false })
    const ready = () => element.querySelectorAll('[aria-label="Reload preview"]:not(:disabled)').length
    for (const shown of ['neighbour', 'owner']) {
      const before = ready()
      root.render(<StrictMode><QueryClientProvider client={client}><BrowserWorkspace><Tabs shown={shown} /></BrowserWorkspace></QueryClientProvider></StrictMode>)
      const deadline = Date.now() + 5000
      while (ready() === before) {
        if (Date.now() > deadline) {
          throw new Error('Address-bar webviews did not become ready')
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }
    await checkAddresses(element.querySelector('[data-browser-session="owner"]')!, element.querySelector<PreviewWebviewElement>('[data-browser-session="neighbour"] webview')!)
  } finally {
    root.unmount()
    element.remove()
  }
}

async function checkAddresses(panel: Element, neighbour: PreviewWebviewElement): Promise<void> {
  const address = panel.querySelector<HTMLInputElement>('input[spellcheck="false"]')!
  const neighbourURL = neighbour.getURL()
  const neighbourID = neighbour.getWebContentsId()
  let submissions = 0
  address.form!.addEventListener('submit', () => submissions++)
  const submit = async (value: string) => {
    const before = submissions
    address.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(address, value)
    address.dispatchEvent(new Event('input', { bubbles: true }))
    await window.smoke.key('Enter')
    if (submissions !== before + 1) {
      throw new Error('Enter did not submit the address form')
    }
  }
  const wait = async (ready: () => boolean) => {
    const deadline = Date.now() + 3000
    while (!ready() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  const pause = () => new Promise((resolve) => setTimeout(resolve, 300))
  await window.smoke.navigationProbe(true)
  try {
    for (const blank of ['', '   ']) {
      await submit(blank)
      if ((await window.smoke.navigationProbe()).length || panel.querySelector('.text-danger')) {
        throw new Error('Blank address submission navigated or displayed an error')
      }
    }
    const cases = [
      ['weather', 'https://www.google.com/search?q=weather'],
      ['  café 東京 😀 + &?q=one#two/%  ', 'https://www.google.com/search?q=caf%C3%A9%20%E6%9D%B1%E4%BA%AC%20%F0%9F%98%80%20%2B%20%26%3Fq%3Done%23two%2F%25'],
      ['a  b', 'https://www.google.com/search?q=a%20%20b'],
      ['2026', 'https://www.google.com/search?q=2026'],
      [' https://example.com/path?q=a%20b&x=1#part ', 'https://example.com/path?q=a%20b&x=1#part'],
      ['example.com:8080/path', 'https://example.com:8080/path'],
      ['localhost:3000/app', 'http://localhost:3000/app'],
      ['127.0.0.1:3000/app', 'http://127.0.0.1:3000/app'],
      ['[::1]:3000/app', 'http://[::1]:3000/app'],
      ['192.168.1.1:8080/app', 'https://192.168.1.1:8080/app'],
      ['printer:443/path', 'https://printer/path'],
    ]
    for (const [input, expected] of cases) {
      const count = (await window.smoke.navigationProbe()).length
      await submit(input)
      const ready = () => !panel.querySelector<HTMLButtonElement>('[aria-label="Reload preview"]')!.disabled
        && panel.querySelector<PreviewWebviewElement>('webview')?.getURL() === expected
        && !panel.querySelector('.animate-spin')
      await wait(ready)
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      if (!ready()) {
        throw new Error(`Address ${JSON.stringify(input)} did not finish navigating to ${expected}; loaded ${panel.querySelector<PreviewWebviewElement>('webview')?.getURL()}`)
      }
      const view = panel.querySelector<PreviewWebviewElement>('webview')!
      const requests = (await window.smoke.navigationProbe()).slice(count)
      if (!requests.length || requests.some((request) => request.url !== expected || request.webContentsId !== view.getWebContentsId()) || view.getURL() !== expected) {
        throw new Error(`Address ${JSON.stringify(input)} requested ${JSON.stringify(requests)}, expected ${expected} in its own webview; loaded ${view.getURL()}`)
      }
      if (neighbour.getURL() !== neighbourURL || neighbour.getWebContentsId() !== neighbourID) {
        throw new Error('Address submission changed the neighbouring browser')
      }
    }
    const view = panel.querySelector<PreviewWebviewElement>('webview')!
    const signedIn = 'https://portal.example/home'
    const callback = 'https://portal.example/callback?replace=%2Fhome'
    const working = `https://accounts.example/working?post=${encodeURIComponent(callback)}`
    const chain = [`https://accounts.example/pick?post=${encodeURIComponent(working)}`, working, callback, signedIn]
    for (let round = 0; round < 3; round++) {
      const count = (await window.smoke.navigationProbe()).length
      await submit(chain[0])
      await wait(() => view.getURL() === signedIn)
      await pause()
      const requests = (await window.smoke.navigationProbe()).slice(count).map((request) => request.url)
      if (JSON.stringify(requests) !== JSON.stringify(chain) || view.getURL() !== signedIn || address.value !== signedIn) {
        throw new Error(`A sign-in chain of form posts ending in a rewritten address requested ${JSON.stringify(requests)}, expected ${JSON.stringify(chain)} once each; loaded ${view.getURL()}, address bar ${address.value}`)
      }
    }
    const count = (await window.smoke.navigationProbe()).length
    await submit(signedIn)
    await pause()
    if ((await window.smoke.navigationProbe()).length !== count) {
      throw new Error('Entering the address already showing loaded the page again')
    }
    console.warn(`Address bar: ${cases.length} Enter navigations, 2 blank submissions, 3 form-post sign-in chains without a repeated request, an unchanged address without a reload and neighbouring browser preservation passed`)
  } finally {
    await window.smoke.navigationProbe(false)
  }
}

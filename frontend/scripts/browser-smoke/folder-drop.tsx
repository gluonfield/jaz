import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { unzipSync } from 'three/addons/libs/fflate.module.js'
import { Composer } from '@/components/session/Composer'
import { ToastProvider } from '@/components/ui/toast'
import { apiBaseUrl, setApiBaseUrl } from '@/lib/api/client'
import { DEFAULT_API_BASE_URL } from '@/lib/clientRuntime'

export async function exerciseFolderDrop(): Promise<void> {
  const sent: { text: string; files: File[] }[] = []
  const originalFetch = window.fetch
  const originalBase = apiBaseUrl()
  window.fetch = async () => new Response(null, { status: 404 })
  const element = document.createElement('div')
  element.style.cssText = 'position:fixed;inset:auto 24px 24px;z-index:1'
  document.body.append(element)
  const root = createRoot(element)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 3000
    while (!check()) {
      if (Date.now() > deadline) {
        throw new Error('Folder drop: ' + check.toString())
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  const textarea = () => element.querySelector<HTMLTextAreaElement>('textarea')!
  const drop = () => {
    const rect = textarea().getBoundingClientRect()
    return window.smoke.dropFolder(Math.round(rect.x + rect.width / 2), Math.round(rect.y + rect.height / 2))
  }
  try {
    root.render(<QueryClientProvider client={client}><ToastProvider><Composer streaming={false} onSend={(text, options) => {
      sent.push({ text, files: options.files ?? [] })
    }} /></ToastProvider></QueryClientProvider>)
    await until(() => Boolean(element.querySelector('textarea')))

    setApiBaseUrl(DEFAULT_API_BASE_URL)
    const folder = await drop()
    await until(() => textarea().value === '@Folder fixture ')
    element.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')!.click()
    await until(() => sent.length === 1)
    if (sent[0].files.length || sent[0].text !== `[@Folder fixture](<${folder}>)`) {
      throw new Error('A dropped folder did not send its absolute path: ' + sent[0].text)
    }

    setApiBaseUrl('https://folder-drop.fixture')
    await drop()
    const dialog = () => document.querySelector('[role="dialog"]')
    await until(() => Boolean(dialog()?.textContent?.includes('1 file · 7 B')))
    const attach = [...dialog()!.querySelectorAll('button')].find((button) => button.textContent === 'Attach')
    attach!.click()
    await until(() => Boolean(element.querySelector('button[aria-label="Remove Folder fixture.zip"]')))
    element.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')!.click()
    await until(() => sent.length === 2)
    const snapshot = sent[1]
    const files = unzipSync(new Uint8Array(await snapshot.files[0].arrayBuffer()))
    if (snapshot.text || snapshot.files.length !== 1 || Object.keys(files).length !== 1 ||
      new TextDecoder().decode(files['Folder fixture/nested/brief.txt']) !== 'summary') {
      throw new Error('The remote chat did not receive a filtered folder snapshot')
    }
  } finally {
    setApiBaseUrl(originalBase)
    window.fetch = originalFetch
    root.unmount()
    client.clear()
    element.remove()
  }
}

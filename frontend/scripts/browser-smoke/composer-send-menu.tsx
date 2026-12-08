import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ComposerCard } from '@/components/session/Composer'

// While a turn runs, hovering send offers Send now and Queue; the menu
// survives the gap between button and menu, and each row reaches its own
// handler. From the keyboard, Enter sends and Command-Enter queues; holding
// Command turns the button itself into Queue. Dictation's finish-and-send is
// that button, and the transcript goes where the press said once it arrives.
export async function exerciseComposerSendMenu(): Promise<void> {
  const element = document.createElement('div')
  element.style.width = '560px'
  document.body.append(element)
  const root = createRoot(element)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  const calls: string[] = []
  window.smoke.dictationAvailable(true)
  const render = (streaming: boolean) => flushSync(() => root.render(
    <QueryClientProvider client={client}>
      <ComposerCard
        streaming={streaming}
        sendWhileStreaming
        clearTiming="immediate"
        onSend={async (text) => {
          calls.push(`send:${text}`)
        }}
        onQueuePrompt={async (text) => {
          calls.push(`queue:${text}`)
        }}
      />
    </QueryClientProvider>,
  ))
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 3000
    while (!check()) {
      if (Date.now() > deadline) {
        throw new Error('Composer send menu: ' + check.toString())
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  const textarea = () => element.querySelector<HTMLTextAreaElement>('textarea')!
  const sendButton = () => element.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')!
  const row = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim().startsWith(label) && !element.contains(button))
  const type = async (text: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea(), text)
    textarea().dispatchEvent(new Event('input', { bubbles: true }))
    await until(() => !sendButton().disabled)
  }
  const pointer = (type: 'pointerover' | 'pointerout', target: Element, relatedTarget: Element | null) => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse', relatedTarget }))
  }
  try {
    render(false)
    await until(() => Boolean(element.querySelector('textarea')))
    await type('Idle draft')
    pointer('pointerover', sendButton(), null)
    await new Promise((resolve) => setTimeout(resolve, 50))
    if (row('Queue')) {
      throw new Error('An idle composer offered Queue')
    }
    pointer('pointerout', sendButton(), document.body)

    render(true)
    for (const [label, text] of [['Queue', 'Queued follow-up'], ['Send now', 'Steer now']]) {
      await type(text)
      pointer('pointerover', sendButton(), document.body)
      await until(() => Boolean(row('Queue')))
      pointer('pointerout', sendButton(), document.body)
      pointer('pointerover', row(label)!, document.body)
      await new Promise((resolve) => setTimeout(resolve, 400))
      const choice = row(label)
      if (!choice) {
        throw new Error('The send menu closed while the pointer was on it')
      }
      choice.click()
      await until(() => calls.length > 0 && textarea().value === '')
      const expected = `${label === 'Queue' ? 'queue' : 'send'}:${text}`
      if (calls.join() !== expected) {
        throw new Error(`${label} from the send menu called ${calls.join()}, not ${expected}`)
      }
      calls.length = 0
      await until(() => !row('Queue'))
    }

    // Touch has no hover: pressing and holding opens the menu, lifting the
    // finger neither closes it nor sends.
    await type('Held follow-up')
    const touch = (type: 'touchstart' | 'touchend') => {
      const point = new Touch({ identifier: 1, target: sendButton(), clientX: 1, clientY: 1 })
      sendButton().dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchstart' ? [point] : [], changedTouches: [point] }))
    }
    touch('touchstart')
    await until(() => Boolean(row('Queue')))
    touch('touchend')
    sendButton().dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'touch', relatedTarget: document.body }))
    sendButton().click()
    await new Promise((resolve) => setTimeout(resolve, 400))
    if (!row('Queue') || calls.length > 0) {
      throw new Error(`Lifting a held send ${calls.length > 0 ? 'sent the draft' : 'closed the menu'}`)
    }
    row('Queue')!.click()
    await until(() => calls.join() === 'queue:Held follow-up')
    calls.length = 0

    await type('Command-click follow-up')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Meta', metaKey: true }))
    await until(() => Boolean(sendButton().querySelector('.lucide-list-end')))
    sendButton().click()
    await until(() => calls.join() === 'queue:Command-click follow-up')
    calls.length = 0
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Meta' }))

    for (const [metaKey, expected] of [[true, 'queue'], [false, 'send']] as const) {
      await type('Keyboard follow-up')
      textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey, bubbles: true, cancelable: true }))
      await until(() => calls.length > 0)
      if (calls.join() !== `${expected}:Keyboard follow-up`) {
        throw new Error(`${metaKey ? 'Command-Enter' : 'Enter'} called ${calls.join()}, not ${expected}`)
      }
      calls.length = 0
    }

    const finishAndSend = () => element.querySelector<HTMLButtonElement>('button[aria-label="Finish and send"]')
    const dictate = async () => {
      const start = () => element.querySelector<HTMLButtonElement>('button[aria-label="Dictate"]')!
      await until(() => !start().disabled)
      start().click()
      window.smoke.dictation({ type: 'status', phase: 'recording' })
      await until(() => finishAndSend()?.disabled === false)
    }
    const transcribe = async (text: string, expected: string) => {
      await until(() => finishAndSend()?.disabled === true)
      window.smoke.dictation({ type: 'complete', text })
      await until(() => calls.length > 0 && textarea().value === '')
      if (calls.join() !== `${expected}:${text}`) {
        throw new Error(`Dictated "${text}" called ${calls.join()}, not ${expected}`)
      }
      calls.length = 0
      await until(() => !finishAndSend())
    }

    await until(() => !row('Queue'))
    await dictate()
    pointer('pointerover', finishAndSend()!, document.body)
    await until(() => Boolean(row('Queue')))
    if (row('Queue')!.querySelector('kbd')) {
      throw new Error('The dictation send menu showed keys that only finish dictating')
    }
    row('Queue')!.click()
    await transcribe('Spoken from the menu', 'queue')

    // Once pressed, the button has nothing left to queue, whatever is held.
    // A queued transcript that arrives after the turn has ended is sent.
    for (const [metaKey, running, expected] of [[true, true, 'queue'], [false, true, 'send'], [true, false, 'send']] as const) {
      await dictate()
      if (metaKey) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Meta', metaKey: true }))
        await until(() => Boolean(finishAndSend()!.querySelector('.lucide-list-end')))
      }
      finishAndSend()!.click()
      await until(() => !finishAndSend()!.querySelector('.lucide-list-end'))
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Meta' }))
      render(running)
      await transcribe(`Spoken with${metaKey ? '' : 'out'} Command, turn ${running ? 'running' : 'over'}`, expected)
      render(true)
    }

    render(false)
    await dictate()
    pointer('pointerover', finishAndSend()!, document.body)
    await new Promise((resolve) => setTimeout(resolve, 50))
    if (row('Queue')) {
      throw new Error('An idle composer offered Queue while dictating')
    }
  } finally {
    root.unmount()
    element.remove()
    window.smoke.dictationAvailable(false)
  }
}

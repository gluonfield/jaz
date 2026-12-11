import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { Composer } from '@/components/session/Composer'
import { DeliveryStatus, MessageDeliveryActions } from '@/components/session/DeliveryStatus'
import { outbox, removeOutboxMessages } from '@/lib/outbox'
import { useLiveSessionSend } from '@/components/session/useLiveSessionSend'
import { useComposerContexts } from '@/components/session/useComposerContexts'
import { deleteAttachmentDraft } from '@/components/session/composerAttachmentDraftStore'
import { ChatLog } from '@/components/bots/ChatLog'
import { SelectionContextToolbar } from '@/components/session/SelectionContextToolbar'
import type { SessionMessages } from '@/lib/api/types'
import { botChat } from '@/lib/bots'

export async function exerciseComposerSend(): Promise<void> {
  const key = (id: string) => `composer-send-smoke:${id}`
  const requests: {
    message: string
    attachmentIds: string[]
    contexts: unknown[]
    signal: AbortSignal
    headers: () => void
    accept: () => void
    reject: () => void
  }[] = []
  const originalFetch = window.fetch
  window.fetch = async (input, init) => {
    const url = new URL(String(input), window.location.href)
    const cloud = url.pathname === '/v1/threads/c/turns'
    if (!cloud && url.pathname !== '/v1/sessions/a/messages:stream' && url.pathname !== '/v1/sessions/b/messages:stream') {
      return originalFetch(input, init)
    }
    const response = Promise.withResolvers<Response>()
    let body!: ReadableStreamDefaultController<Uint8Array>
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        body = controller
      },
    })
    const signal = init!.signal!
    const frame = (type: string, error?: string) => {
      body.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type, error })}\n\n`))
    }
    const payload = JSON.parse(String(init!.body))
    const request = {
      message: (cloud ? payload.text : payload.message) as string,
      attachmentIds: payload.attachment_ids as string[],
      contexts: payload.contexts as unknown[],
      signal,
      headers: () => response.resolve(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })),
      accept: () => {
        if (cloud) {
          response.resolve(Response.json({ turn: {} }, { status: 201 }))
          return
        }
        frame('accepted')
      },
      reject: () => {
        if (cloud) {
          response.resolve(Response.json({ error: 'Message rejected' }, { status: 400 }))
          return
        }
        frame('error', 'Message rejected')
        body.close()
      },
    }
    signal.addEventListener('abort', () => {
      const error = new DOMException('Observation cancelled', 'AbortError')
      response.reject(error)
      body.error(error)
    }, { once: true })
    requests.push(request)
    return response.promise
  }
  const element = document.createElement('div')
  document.body.append(element)
  const root = createRoot(element)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 3000
    while (!check()) {
      if (Date.now() > deadline) {
        throw new Error('Composer send: ' + check.toString())
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  function Chat({ id }: { id: string }) {
    const cloud = id === 'c'
    const history = cloud ? { session: { backend: 'cloud', run_id: id }, messages: [] } as SessionMessages : undefined
    const live = useLiveSessionSend({ sessionId: id, onCriticalError: () => {}, history })
    const contexts = useComposerContexts({ storageKey: key(id), storage: 'local', allowReply: cloud })
    const scrollRef = useRef<HTMLDivElement>(null)
    return <div data-chat={id} ref={scrollRef}>
      <p data-selection className="chat-prose">Selected excerpt</p>
      <SelectionContextToolbar scrollRef={scrollRef} onAdd={contexts.addSelection} />
      <button data-add-context onClick={() => contexts.addSelection('New quote')}>Quote</button>
      <MessageDeliveryActions.Provider value={{ retry: live.retry, discard: live.discard }}>
        {cloud ? <ChatLog entries={botChat(live.messages, [], { id, name: 'Review' }, []).entries} bots={[]} named={false} working={[]}
          scrollRef={scrollRef} paging={{ loading: false, hasEarlier: false, loadEarlier: async () => false }} /> :
          live.messages.map(({ content, delivery, seq }) => delivery?.state === 'failed' ? (
          <div key={delivery.id} data-failed-send={content}><DeliveryStatus delivery={delivery} /></div>
        ) : <p key={seq}>{content}</p>)}
      </MessageDeliveryActions.Provider>
      <Composer chat={cloud} streaming={live.streaming} onSend={live.send} onStop={live.abort} draftStorageKey={key(id)} draftStorage="local"
        onUploadAttachment={async (file) => ({ id: 'uploaded-' + file.name, name: file.name, size: file.size })}
        contexts={contexts.contexts} onRemoveContext={contexts.removeContext} onReplaceContexts={contexts.replaceContexts} />
    </div>
  }
  const render = async (id: string) => {
    root.render(<StrictMode><QueryClientProvider client={client}><Chat key={id} id={id} /></QueryClientProvider></StrictMode>)
    await until(() => element.querySelector('[data-chat]')?.getAttribute('data-chat') === id)
  }
  const textarea = () => element.querySelector<HTMLTextAreaElement>('textarea')!
  const type = async (text: string, id = 'a') => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea(), text)
    textarea().dispatchEvent(new Event('input', { bubbles: true }))
    await until(() => JSON.parse(localStorage.getItem(key(id)) ?? '{}').text === text)
  }
  const send = async () => {
    const before = requests.length
    element.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')!.click()
    await until(() => requests.length === before + 1 && textarea().value === '')
    return requests.at(-1)!
  }
  const comments = [
    { type: 'selection', text: 'Selected excerpt', comment: 'Clarify the steps' },
    { type: 'selection', text: 'Selected excerpt', comment: 'Keep the examples' },
  ]
  const addComments = async () => {
    for (const [index, { comment }] of comments.entries()) {
      const paragraph = element.querySelector('[data-selection]')!
      window.getSelection()!.selectAllChildren(paragraph)
      paragraph.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
      const action = () => [...document.querySelectorAll('button')].find((button) => button.textContent === 'Comment')
      await until(() => Boolean(action()))
      action()!.click()
      const input = () => document.querySelector<HTMLInputElement>('input[placeholder="Add a comment…"]')
      await until(() => Boolean(input()))
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), comment)
      input()!.dispatchEvent(new Event('input', { bubbles: true }))
      input()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await until(() => Boolean(element.querySelector(`button[aria-label="Remove comment ${index + 1}"]`)) && !input())
    }
  }
  try {
    await render('a')
    await type('Unsent draft')
    await render('b')
    await render('a')
    if (textarea().value !== 'Unsent draft') {
      throw new Error('Navigation lost an unsent draft')
    }

    for (const headersFirst of [false, true]) {
      await type(`Sent before navigating: headers=${headersFirst}`)
      const request = await send()
      if (headersFirst) {
        request.headers()
      }
      request.accept()
      await render('b')
      if (!headersFirst) {
        request.headers()
      }
      await until(() => request.signal.aborted)
      await render('a')
      if (textarea().value || localStorage.getItem(key('a'))) {
        throw new Error('An accepted message reappeared in the composer after navigation: ' + textarea().value)
      }
    }

    await type('Navigate before server acceptance')
    const pending = await send()
    pending.headers()
    await render('b')
    if (pending.signal.aborted) {
      throw new Error('Navigation cancelled submission before acceptance')
    }
    pending.accept()
    await until(() => pending.signal.aborted)
    await render('a')
    if (textarea().value) {
      throw new Error('Detached accepted message restored its draft')
    }

    await type('Stay through acceptance')
    const accepted = await send()
    accepted.headers()
    accepted.accept()
    await new Promise((resolve) => setTimeout(resolve, 30))
    if (accepted.signal.aborted) {
      throw new Error('Active chat detached its live observation')
    }
    await render('b')
    await until(() => accepted.signal.aborted)
    await render('a')

    await type('Rejected with a file and quote')
    const transfer = new DataTransfer()
    transfer.items.add(new File(['original attachment'], 'rejected.txt', { type: 'text/plain' }))
    const fileInput = element.querySelector<HTMLInputElement>('input[type="file"]')!
    fileInput.files = transfer.files
    fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    await until(() => Boolean(element.querySelector('button[aria-label="Remove rejected.txt"]')))
    element.querySelector<HTMLButtonElement>('[data-add-context]')!.click()
    await until(() => element.textContent!.includes('New quote'))
    const rejected = await send()
    rejected.headers()
    await render('b')
    await type('Other chat draft', 'b')
    rejected.reject()
    await until(() => rejected.signal.aborted)
    if (textarea().value !== 'Other chat draft' || element.querySelector('[data-failed-send]')) {
      throw new Error('A rejected send affected a different thread')
    }

    await render('a')
    const failedSend = () => element.querySelector(`[data-failed-send="${rejected.message}"]`)
    await until(() => Boolean(failedSend()))
    if (textarea().value) throw new Error('The failed message appeared in both the outbox and draft')
    await type('Next draft')
    const beforeRetry = requests.length
    const retryButton = [...failedSend()!.querySelectorAll('button')].find((button) => button.textContent === 'Retry')!
    retryButton.click()
    await until(() => requests.length === beforeRetry + 1)
    const retry = requests.at(-1)!
    if (retry.message !== rejected.message || retry.attachmentIds[0] !== 'uploaded-rejected.txt' || retry.contexts.length !== 1) {
      throw new Error('Retry lost the failed message, attachment or quote')
    }
    retry.headers()
    retry.accept()
    await until(() => !failedSend())
    await render('b')
    await until(() => retry.signal.aborted)
    await render('a')
    if (textarea().value !== 'Next draft') throw new Error('Retry overwrote the draft')

    await type('Stopped message')
    const stopped = await send()
    await until(() => Boolean(element.querySelector('button[aria-label="Stop response"]')))
    element.querySelector<HTMLButtonElement>('button[aria-label="Stop response"]')!.click()
    await until(() => stopped.signal.aborted && Boolean(element.querySelector('[data-failed-send="Stopped message"]')))
    if (textarea().value) throw new Error('The stopped message appeared in both the outbox and draft')

    await addComments()
    const commentOnly = await send()
    if (commentOnly.message !== '' || JSON.stringify(commentOnly.contexts) !== JSON.stringify(comments)) {
      throw new Error('Local comment-only send dropped part of the draft')
    }
    commentOnly.headers()
    commentOnly.reject()
    await until(() => Boolean(element.querySelector('button[aria-label="Remove comment 2"]')))
    await render('c')

    await addComments()
    await type('Check', 'c')
    const mixed = await send()
    if (mixed.message !== 'Check' || JSON.stringify(mixed.contexts) !== JSON.stringify(comments)) {
      throw new Error('Cloud send dropped comments beside the body')
    }
    mixed.reject()
    await until(() => textarea().value === 'Check' && Boolean(element.querySelector('button[aria-label="Remove comment 2"]')))
    const retried = await send()
    retried.accept()
    await until(() => element.textContent!.includes('Clarify the steps') && element.textContent!.includes('Keep the examples')
      && !element.querySelector('button[aria-label="Remove comment 2"]'))
    await addComments()
    const rejectedWithNewDraft = await send()
    await type('A newer draft', 'c')
    rejectedWithNewDraft.reject()
    await until(() => outbox('c').some((entry) => entry.state === 'failed'))
    if (textarea().value !== 'A newer draft' || outbox('c').find((entry) => entry.state === 'failed')?.options.contexts?.length !== 2) {
      throw new Error('A rejected contextual send lost its comments or overwrote a newer draft')
    }
  } finally {
    root.unmount()
    client.clear()
    element.remove()
    window.fetch = originalFetch
    await deleteAttachmentDraft(key('a'), 'local')
    for (const id of ['a', 'b', 'c']) {
      removeOutboxMessages(id, outbox(id).map((message) => message.id))
      localStorage.removeItem(key(id))
      localStorage.removeItem(key(id) + '.contexts')
    }
  }
}

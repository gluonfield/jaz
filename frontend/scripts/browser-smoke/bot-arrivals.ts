import { historyPage } from '../historyPage'
import type { QueryClient } from '@tanstack/react-query'
import type { Bot, SessionEvent, SessionMessages } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'

export async function captureBubble(name: string, text: Element, since: number) {
  const { x, bottom, width } = text.getBoundingClientRect()
  const rect = { x, y: bottom - 20, width, height: 20 }
  await new Promise(requestAnimationFrame)
  const deadline = performance.now() + 10000
  do {
    await new Promise(requestAnimationFrame)
    const paint = await window.smoke.paint(name, rect)
    if (paint.paintedAt >= since && paint.contrast >= 60 && paint.inkPixels >= 20) return paint
  } while (performance.now() < deadline)
  throw new Error(`${name} did not paint its last line`)
}

export async function exerciseBotArrivals(
  client: QueryClient,
  group: Bot,
  reopen: () => void,
  until: (label: string, check: () => boolean) => Promise<void>,
) {
  const id = group.id
  const at = '2099-01-02T12:00:00Z'
  const message = (seq: number, text: string, time = at, speaker: 'user' | 'bot' = 'bot'): SessionEvent => ({
    session_id: id, seq, type: 'room_message', at: time,
    room_message: { speaker, name: group.name, text },
  })
  let history: SessionMessages = {
    session: { id, slug: id, source_type: 'bot', runtime: 'acp', status: 'idle', created_at: at, updated_at: at, last_attention_at: at },
    messages: [], events: [message(12, 'Earlier update')], ...historyPage(12),
  }
  const row = (seq: number) => document.querySelector<HTMLElement>(`[data-message-seq="${seq}"]`)
  const bubble = (seq: number) => row(seq)!.querySelector('[class~="group/message"] p')!
  const original = window.fetch
  const receipt = Promise.withResolvers<void>()
  let posted = false
  window.fetch = async (input, init) => {
    const { pathname } = new URL(String(input), location.href)
    if (pathname === `/v1/bots/${id}/messages`) {
      posted = true
      await receipt.promise
      return new Response(null, { status: 202 })
    }
    if (pathname === `/v1/threads/${id}/messages`) return Response.json(history)
    if (pathname === `/v1/threads/${id}/events`) {
      const stream = new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(': live\n\n'))
        init?.signal?.addEventListener('abort', () => controller.close(), { once: true })
      } })
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
    }
    return original(input, init)
  }
  try {
    client.setQueryData(keys.sessionMessages(id), history)
    const opened = Date.now()
    reopen()
    await until('group history did not reopen', () => Boolean(row(12)))
    const view = row(12)!.closest('.overflow-y-auto')!
    const pinned = () => view.scrollHeight - view.clientHeight - view.scrollTop < 2
    const gap = view.getBoundingClientRect().bottom - view.querySelector('[data-thread-status]')!.getBoundingClientRect().bottom
    if (!pinned() || row(12)!.getAnimations().length || gap < 0 || gap > 32) throw new Error(`Group history moved or floated above the composer (gap ${gap})`)
    await captureBubble('group-reopened', bubble(12), opened)
    const input = document.querySelector<HTMLTextAreaElement>(`textarea[placeholder="Message ${group.name}"]`)!
    const text = 'Check the production schedule'
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    const send = () => document.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')
    await until('send did not enable', () => send()?.disabled === false)
    const clicked = Date.now()
    send()!.click()
    const sent = () => [...view.querySelectorAll('p')].filter((node) => node.textContent === text)
    await until('the group waited for the receipt', () => posted && input.value === '' && sent().length === 1)
    const optimistic = sent()[0]
    const entrance = optimistic.closest('[aria-busy] > div')!.getAnimations()[0]
    if (!entrance) throw new Error('The optimistic post skipped its entrance')
    entrance.pause()
    entrance.currentTime = 175
    await captureBubble('group-pending', optimistic, clicked)
    const live = keys.sessionEvents(id)
    const copy = message(13, text, at, 'user')
    client.setQueryData(live, [copy])
    await until('the saved post never took over', () => Boolean(row(13)))
    const animations = row(13)!.getAnimations()
    if (sent().length !== 1 || sent()[0] !== optimistic || animations.length !== 1 || animations[0] !== entrance) {
      throw new Error('The room duplicated or restarted a pending post')
    }
    entrance.play()
    await entrance.finished
    history = { ...history, events: [...history.events, copy], ...historyPage(13, 12) }
    receipt.resolve()
    await until('post never completed', () => !input.disabled && !client.isFetching({ queryKey: keys.sessionMessages(id) }))
    if (row(13)!.getAnimations().length || sent()[0] !== optimistic) throw new Error('The receipt replayed the sent bubble')
    const reply = 'Schedule checked. '.repeat(400) + 'Everything is ready.'
    const large = message(14, reply, '2001-01-02T12:00:00Z')
    const received = Date.now()
    client.setQueryData(live, [large])
    await until('slow-clock reply was lost', () => Boolean(row(14)))
    const arrival = row(14)!.getAnimations()[0]
    if (!arrival || bubble(14).textContent !== reply) throw new Error('A slow clock prevented a complete bubble from arriving')
    await arrival.finished
    if (!pinned() || row(14)!.offsetHeight <= view.clientHeight || view.querySelector('[data-thread-status]')!.getBoundingClientRect().bottom < view.getBoundingClientRect().bottom - 32) throw new Error('A tall reply broke bottom following')
    await captureBubble('group-large-reply', bubble(14), received)
    await window.smoke.reducedMotion(true)
    await until('reduced motion was not enabled', () => matchMedia('(prefers-reduced-motion: reduce)').matches)
    const reduced = Date.now()
    client.setQueryData(live, [large, message(15, 'Final update')])
    await until('reduced motion suppressed the message', () => Boolean(row(15)))
    if (row(15)!.getAnimations().length) throw new Error('A reply moved with reduced motion enabled')
    await until('reduced motion lost bottom following', pinned)
    await captureBubble('group-reduced-motion', bubble(15), reduced)
  } finally {
    receipt.resolve()
    window.fetch = original
    await window.smoke.reducedMotion(false)
  }
}

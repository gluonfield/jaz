import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Transcript } from '@/components/session/Transcript'
import { useThreadAutoScroll } from '@/components/session/useThreadAutoScroll'
import { useSessionHistory } from '@/lib/hooks/useSessionHistory'
import type { ChatMessage, SessionEvent, SessionMessages } from '@/lib/api/types'

const DELAYED_IMAGE_SVG =
  'data:image/svg+xml,' +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="520" height="360"><rect width="520" height="360" fill="#2a6f97"/></svg>')

const until = async (check: () => boolean, label: string, timeoutMs = 4000) => {
  const deadline = performance.now() + timeoutMs
  while (!check()) {
    if (performance.now() > deadline) {
      throw new Error(`Timed out: ${label}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
}

export async function exerciseTranscriptMediaScrollAndRefresh(): Promise<void> {
  await exerciseSwitchAwayAndStaleFetchGuard()
  await exerciseMediaPrependScrollAndMaps()
}

async function exerciseSwitchAwayAndStaleFetchGuard(): Promise<void> {
  const originalFetch = window.fetch
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 5_000 } },
  })
  const threadId = 'thread-refresh-1'
  const baseSession = {
    id: threadId,
    slug: threadId,
    runtime: 'acp' as const,
    backend: 'local' as const,
    status: 'idle' as const,
    created_at: '2026-11-30T01:00:00Z',
    updated_at: '2026-11-30T01:00:00Z',
  }
  const oldPage: SessionMessages = {
    session: baseSession,
    messages: [{ seq: 1, role: 'user', content: 'Old cached message', blocks: [], created_at: '2026-11-30T01:00:00Z' }],
    events: [],
    has_earlier: false,
    oldest_seq: 1,
    replay_cursor: 10,
    latest_event_seq: 10,
    server_head: 10,
    history_revision: 1,
  }
  const freshPage: SessionMessages = {
    session: baseSession,
    messages: [
      ...oldPage.messages,
      { seq: 2, role: 'user', content: 'Latest message after switch', blocks: [], created_at: '2026-11-30T02:00:00Z' },
    ],
    events: [],
    has_earlier: false,
    oldest_seq: 1,
    replay_cursor: 20,
    latest_event_seq: 20,
    server_head: 20,
    history_revision: 1,
  }
  let phase: 'old' | 'fresh' | 'stale-slow' = 'old'
  let staleResolve: (() => void) | undefined
  window.fetch = async (input, init) => {
    const url = new URL(String(input), location.href)
    if (url.pathname.endsWith(`/${threadId}/messages`)) {
      if (phase === 'old') return Response.json(oldPage)
      if (phase === 'stale-slow') {
        await new Promise<void>((resolve) => {
          staleResolve = resolve
        })
        return Response.json(oldPage)
      }
      return Response.json(freshPage)
    }
    return originalFetch(input, init)
  }

  function Viewer({ active }: { active: boolean }) {
    if (!active) return <div data-testid="other-thread">Other thread</div>
    return <Inner />
  }
  function Inner() {
    const history = useSessionHistory(threadId, (msg) => {
      throw new Error(msg)
    })
    return (
      <div data-testid="thread-messages">
        {(history.data?.messages ?? []).map((m) => (
          <p key={m.seq}>{m.content}</p>
        ))}
      </div>
    )
  }

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    root.render(
      <StrictMode>
        <QueryClientProvider client={client}>
          <Viewer active />
        </QueryClientProvider>
      </StrictMode>,
    )
    await until(() => host.textContent?.includes('Old cached message') === true, 'initial old load')

    // Switch away to another thread, server advances, switch back within 50ms (< 5_000ms global staleTime).
    phase = 'fresh'
    root.render(
      <StrictMode>
        <QueryClientProvider client={client}>
          <Viewer active={false} />
        </QueryClientProvider>
      </StrictMode>,
    )
    await until(() => host.textContent?.includes('Other thread') === true, 'switched away')
    await new Promise((resolve) => setTimeout(resolve, 40))

    root.render(
      <StrictMode>
        <QueryClientProvider client={client}>
          <Viewer active />
        </QueryClientProvider>
      </StrictMode>,
    )
    await until(() => host.textContent?.includes('Latest message after switch') === true, 'fresh reload on remount')

    // Fire a late stale response and ensure it cannot overwrite the newer cache.
    phase = 'stale-slow'
    void client.refetchQueries({ queryKey: ['sessions', threadId, 'messages'] })
    await until(() => Boolean(staleResolve), 'stale fetch started')
    staleResolve!()
    await new Promise((resolve) => setTimeout(resolve, 60))
    if (!host.textContent?.includes('Latest message after switch')) {
      throw new Error('Stale out-of-order fetch regressed latest messages')
    }
  } finally {
    staleResolve?.()
    root.unmount()
    client.clear()
    host.remove()
    window.fetch = originalFetch
  }
}

async function exerciseMediaPrependScrollAndMaps(): Promise<void> {
  const sessionId = 'china-visit-fixture'
  const baseAt = Date.UTC(2026, 10, 28, 10, 0, 0)
  const iso = (offsetSec: number) => new Date(baseAt + offsetSec * 1000).toISOString()

  const buildTurn = (turn: number, opts: { mapTitle?: string; imageCount?: number; delayedImages?: boolean } = {}) => {
    const t = turn * 60
    const message: ChatMessage = {
      seq: turn,
      role: 'user',
      from_user: true,
      content: `Turn ${turn} prompt`,
      blocks: [],
      created_at: iso(t),
    }
    const events: SessionEvent[] = []
    if (opts.mapTitle) {
      events.push({
        seq: turn * 10 + 1,
        session_id: sessionId,
        type: 'artifact',
        projection_key: `map:${sessionId}:${turn}:${opts.mapTitle}`,
        projection_op: 'replace',
        at: iso(t + 5),
        artifact: {
          kind: 'map',
          presented: true,
          map: {
            title: opts.mapTitle,
            places: [
              { name: `${opts.mapTitle} Spot A`, latitude: 22.54, longitude: 114.05, address: 'Futian, Shenzhen' },
              { name: `${opts.mapTitle} Spot B`, latitude: 22.55, longitude: 114.06, address: 'Nanshan, Shenzhen' },
            ],
          },
        },
      })
    }
    const photos = opts.imageCount
      ? Array.from({ length: opts.imageCount }, (_, i) =>
          opts.delayedImages
            ? `![Delayed photo ${turn}-${i}](https://delayed.invalid/photo-${turn}-${i}.svg)`
            : `![Photo ${turn}-${i}](${DELAYED_IMAGE_SVG})`,
        ).join('\n\n')
      : ''
    events.push({
      seq: turn * 10 + 2,
      session_id: sessionId,
      type: 'acp_message',
      projection_key: `acp_text:${sessionId}:turn-${turn}`,
      projection_op: 'append',
      content: `Reply for turn ${turn}. ${'Detailed itinerary notes for Shenzhen visit. '.repeat(8)}\n\n${photos}`,
      acp: { id: sessionId, slug: sessionId, agent: 'codex', state: 'idle', text_run_id: `turn-${turn}` },
      at: iso(t + 10),
    })
    return { message, events }
  }

  // Older page (turns 1..6): 6 turns with 6 map embeds + delayed images.
  const olderTurns = Array.from({ length: 6 }, (_, i) =>
    buildTurn(i + 1, { mapTitle: `Shenzhen Map ${i + 1}`, imageCount: i === 5 ? 3 : 0, delayedImages: i === 5 }),
  )
  // Newer turns (turns 7..22): turn 21 has 5 photos and ZERO map embeds (like seq 221/11036 in China Visit).
  const newerTurns = Array.from({ length: 16 }, (_, i) => {
    const turn = i + 7
    return buildTurn(turn, { imageCount: turn === 21 ? 5 : 0 })
  })

  let serverPageLoads = 0

  function Harness() {
    const [state, setState] = useState({
      messages: newerTurns.map((t) => t.message),
      events: newerTurns.flatMap((t) => t.events),
      hasEarlier: true,
      cursor: 70,
    })
    const { scrollRef, attachScroll, onScroll } = useThreadAutoScroll({ resetKey: sessionId })
    const loadingRef = useRef(false)
    const paging = {
      hasEarlier: state.hasEarlier,
      loading: loadingRef.current,
      cursor: state.cursor,
      loadEarlier: async () => {
        if (!state.hasEarlier || loadingRef.current) return false
        loadingRef.current = true
        serverPageLoads += 1
        await new Promise((resolve) => setTimeout(resolve, 40))
        setState((prev) => ({
          messages: [...olderTurns.map((t) => t.message), ...prev.messages],
          events: [...olderTurns.flatMap((t) => t.events), ...prev.events],
          hasEarlier: false,
          cursor: 10,
        }))
        loadingRef.current = false
        return true
      },
    }
    return (
      <div ref={attachScroll} onScroll={onScroll} style={{ height: 420, width: 760, overflowY: 'auto' }}>
        <div className="px-6 py-4">
          <Transcript
            scrollRef={scrollRef}
            sessionId={sessionId}
            messages={state.messages}
            events={state.events}
            groupTurns
            paging={paging}
          />
        </div>
      </div>
    )
  }

  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;inset:0;z-index:2;background:var(--color-bg)'
  document.body.append(host)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const root = createRoot(host)
  try {
    root.render(
      <StrictMode>
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>
      </StrictMode>,
    )
    const viewport = () => host.firstElementChild as HTMLDivElement
    const turnNode = (seq: number) => host.querySelector<HTMLElement>(`[data-message-seq="${seq}"]`)
    await until(() => Boolean(turnNode(21)), 'initial transcript render')
    await new Promise((resolve) => setTimeout(resolve, 80))

    // Bug 2 check: Turn 21 has 5 photos and ZERO map embeds.
    const turn21Container = turnNode(21)!.parentElement!
    const turn21Maps = turn21Container.querySelectorAll('figure')
    if (turn21Maps.length !== 0) {
      throw new Error(`Expected 0 map embeds in 5-photo turn 21, found ${turn21Maps.length}`)
    }

    // Bug 3 check: reveal all local turns first (turns 7..22), then scroll up slightly to trigger server page with 6 maps + 3 delayed images.
    // Initially newest 14 turns (9..22) are visible; scroll up to Turn 9 to reveal Turns 7..8 first.
    const anchorBeforeLocalReveal = turnNode(9)!
    viewport().scrollTop = 140
    await new Promise((resolve) => setTimeout(resolve, 40))
    const localBeforeTop = anchorBeforeLocalReveal.getBoundingClientRect().top
    await until(() => Boolean(turnNode(7)), 'local batch reveal')
    await new Promise((resolve) => setTimeout(resolve, 50))
    const localAfterTop = anchorBeforeLocalReveal.getBoundingClientRect().top
    if (Math.abs(localAfterTop - localBeforeTop) > 2) {
      throw new Error(`Local upward reveal jumped reading anchor: before=${localBeforeTop}, after=${localAfterTop}`)
    }
    if (serverPageLoads !== 0) {
      throw new Error(`Expected 0 server loads during local batch reveal, got ${serverPageLoads}`)
    }

    // Now scroll up near Turn 7 to trigger server prepend (6 maps + delayed images).
    viewport().scrollTop = 120
    await new Promise((resolve) => setTimeout(resolve, 40))
    const anchorTurn7 = turnNode(7)!
    const serverBeforeTop = anchorTurn7.getBoundingClientRect().top
    await until(() => Boolean(turnNode(1)), 'server page prepend')
    await new Promise((resolve) => setTimeout(resolve, 80))
    const serverAfterTop = anchorTurn7.getBoundingClientRect().top
    if (Math.abs(serverAfterTop - serverBeforeTop) > 2) {
      throw new Error(`Server prepend with 6 maps jumped reading anchor: before=${serverBeforeTop}, after=${serverAfterTop}`)
    }
    if (serverPageLoads !== 1) {
      throw new Error(`Expected exactly 1 server page load (no cascade), got ${serverPageLoads}`)
    }

    // Bug 2 check after loading earlier turns: all 6 maps exist in Turns 1..6, still 0 maps in Turn 21.
    const allMaps = host.querySelectorAll('figure')
    if (allMaps.length !== 6) {
      throw new Error(`Expected 6 map embeds across turns 1..6, found ${allMaps.length}`)
    }
    if (turnNode(21)!.parentElement!.querySelectorAll('figure').length !== 0) {
      throw new Error('Map embeds leaked into 5-photo turn 21 after prepending earlier history')
    }

    // Bug 3 async media check: simulate delayed images above Turn 7 finishing load (+360px each!)
    // by inserting a tall loaded image block inside Turn 6 (above Turn 7) to exercise ResizeObserver stabilization.
    const topBeforeAsyncGrowth = anchorTurn7.getBoundingClientRect().top
    const turn6 = turnNode(6)!.parentElement!
    const delayedBlock = document.createElement('div')
    delayedBlock.style.height = '1080px'
    turn6.append(delayedBlock)
    await new Promise((resolve) => setTimeout(resolve, 100))
    const topAfterAsyncGrowth = anchorTurn7.getBoundingClientRect().top
    if (Math.abs(topAfterAsyncGrowth - topBeforeAsyncGrowth) > 2) {
      throw new Error(
        `Async +1080px media growth above viewport shifted reading anchor: before=${topBeforeAsyncGrowth}, after=${topAfterAsyncGrowth}`,
      )
    }
  } finally {
    root.unmount()
    client.clear()
    host.remove()
  }
}

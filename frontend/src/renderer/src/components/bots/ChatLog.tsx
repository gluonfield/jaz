import { replaceEqualDeep } from '@tanstack/react-query'
import { memo, use, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { MCPAppResult } from '@/components/apps/MCPAppResult'
import { AppDeliverableCard } from '@/components/session/AppDeliverableCard'
import { DeliveryStatus, SendingStatus } from '@/components/session/DeliveryStatus'
import { PresentedContent } from '@/components/session/PresentedContent'
import { MessageActions } from '@/components/session/MessageActions'
import { MessageAttachments } from '@/components/session/MessageAttachments'
import { MessageContexts } from '@/components/session/MessageContexts'
import { LiveThreadContext } from '@/lib/liveThread'
import { useMessageMenu } from '@/components/bots/MessageMenu'
import { ReplyQuote } from '@/components/session/Reply'
import { messageArrival } from '@/components/session/messageArrival'
import { PermissionCard } from '@/components/session/TranscriptPermissions'
import { UserMessageMarkdown } from '@/components/session/MessageMarkdown'
import { SystemEventRow } from '@/components/session/SystemEventRow'
import { useHistoryWindow } from '@/components/session/useHistoryWindow'
import type { Reaction } from '@/lib/reactions'
import type { ComposerContext } from '@/lib/messageContext'
import type { HistoryPaging } from '@/lib/hooks/useSessionHistory'
import type { Bot, BotAvatar as Avatar } from '@/lib/api/types'
import { botInk, botTarget, type BotWork, type ChatEntry } from '@/lib/bots'
import { messageTime } from '@/lib/format/time'
import { BotAvatar } from './BotAvatar'

const GONE: Avatar = { shape: 'circle', color: 'gray' }
const QUIET_GAP_MS = 30 * 60_000
const INITIAL_VISIBLE_ENTRIES = 14
const VISIBLE_ENTRY_BATCH = 24

// Keep the row refs stable when only the history cursor advances.
function useChatArrivals(entries: ChatEntry[], onArrival?: (node: HTMLElement) => void, cursor = 0) {
  const live = use(LiveThreadContext)
  const rows = useRef(new Map<string, HTMLDivElement>())
  const previous = useRef<{ keys: Set<string>; through: number; cursor: number }>(null)
  useLayoutEffect(() => {
    const last = previous.current
    const keys = new Set<string>()
    let through = Math.max(last?.through ?? 0, cursor)
    // A cursor advance can bring older user messages along with the new tail.
    const tail = last ? entries.findLastIndex((entry) => last.keys.has(entry.key)) : -1
    for (const [index, entry] of entries.entries()) {
      keys.add(entry.key)
      through = Math.max(through, entry.eventSeq ?? 0)
      if (!last || last.keys.has(entry.key)) continue
      const node = rows.current.get(entry.key)
      if (!node) continue
      if (entry.kind === 'user' && entry.localId) {
        messageArrival(node, 'sent', onArrival)
      } else if (live) {
        const incoming = entry.eventSeq !== undefined
          ? entry.eventSeq > last.through
          : entry.localId || (entry.kind === 'user' && !entry.delivery && index > tail && cursor > last.cursor)
        if (incoming) messageArrival(node, 'received', onArrival)
      }
    }
    previous.current = { keys, through, cursor }
  }, [entries, cursor, live, onArrival])

  return useCallback((node: HTMLDivElement | null, key: string) => {
    if (node) rows.current.set(key, node)
    else rows.current.delete(key)
  }, [])
}

// A messenger-style log shared by a bot's chat and a group: bubbles, the time
// after a quiet gap, activity rows, and who is working now and on what. `named` labels each speaker with a name and face, which only a
// group needs.
export function ChatLog({
  entries,
  bots,
  mentionBots = bots,
  named,
  working,
  onOpenRoutines,
  onSendPrompt,
  scrollRef,
  onArrival,
  paging,
  revealAll = false,
}: {
  entries: ChatEntry[]
  bots: Bot[]
  mentionBots?: Bot[]
  named: boolean
  working: ({ bot: Bot } & BotWork)[]
  // Opens the routines a "Created routine" line names.
  onOpenRoutines?: () => void
  onSendPrompt?: (text: string) => void
  scrollRef: RefObject<HTMLDivElement | null>
  onArrival?: (node: HTMLElement) => void
  paging: HistoryPaging
  revealAll?: boolean
}) {
  const { start, historyRef } = useHistoryWindow({
    scrollRef,
    count: entries.length,
    initial: INITIAL_VISIBLE_ENTRIES,
    batch: VISIBLE_ENTRY_BATCH,
    keyAt: (index) => entries[index]?.key,
    paging,
    showAll: revealAll,
  })
  // Only the preceding row affects grouping at the top of the visible window.
  // Bot activity can reorder the directory without changing names or faces.
  const projection = useMemo(() => ({
    before: entries[start - 1],
    visible: start ? entries.slice(start) : entries,
    names: Object.fromEntries(mentionBots.map(({ id, name }) => [botTarget(id), name])),
    faces: named ? Object.fromEntries(bots.map(({ id, avatar }) => [botTarget(id), avatar])) : undefined,
  }), [entries, start, mentionBots, named, bots])
  const [last, setLast] = useState(projection)
  const current = replaceEqualDeep(last, projection)
  if (current !== last) setLast(current)
  const { before, visible, names, faces } = current
  const registerRow = useChatArrivals(visible, onArrival, paging.through)
  const mentions = useMemo(() => {
    const targets = new Map<string, string>()
    for (const [target, name] of Object.entries(names)) {
      targets.set(name, targets.has(name) ? '' : target)
    }
    return targets
  }, [names])
  const rows = useMemo(() => {
    return visible.map((entry, index) => {
      const avatar = (entry.kind === 'bot' && entry.botId && faces?.[botTarget(entry.botId)]) || GONE
      const previous = visible[index - 1] ?? before
      const next = visible[index + 1]
      const stamped = previous ? Date.parse(entry.at) - Date.parse(previous.at) > QUIET_GAP_MS : !paging.hasEarlier
      const nextStamped = !next || Date.parse(next.at) - Date.parse(entry.at) > QUIET_GAP_MS
      const sameSpeaker = (other?: ChatEntry) =>
        other?.kind === entry.kind && (entry.kind !== 'bot' || (other.kind === 'bot' && other.botId === entry.botId))
      const opensRun = stamped || !sameSpeaker(previous)
      const closesRun = nextStamped || !sameSpeaker(next)
      return (
        <div
          key={entry.key}
          ref={(node) => registerRow(node, entry.key)}
          id={entry.seq ? `message-${entry.seq}` : undefined}
          data-message-seq={entry.seq}
          className={opensRun ? 'mt-4 first:mt-0' : 'mt-1'}
        >
          {stamped ? <p className="pb-3 text-center text-[12px] text-ink-3">{messageTime(entry.at)}</p> : null}
          {entry.kind === 'user' ? (
            <UserEntry entry={entry} mentions={mentions} />
          ) : entry.kind === 'activity' ? (
            <SystemEventRow event={entry.event} onOpen={entry.event.loop_created ? onOpenRoutines : undefined} />
          ) : entry.kind === 'app' ? (
            <MCPAppResult app={entry.app} />
          ) : entry.kind === 'deliverable' ? (
            <AppDeliverableCard result={entry.result} />
          ) : entry.kind === 'artifact' ? (
            entry.event.artifact ? <PresentedContent presentation={entry.event.artifact} onSendPrompt={onSendPrompt} /> : null
          ) : entry.kind === 'question' ? (
            <PermissionCard event={entry.event} resolution={entry.answer} />
          ) : (
            <div className="flex items-end gap-2.5">
              {faces ? (
                <span className="w-7 shrink-0">{closesRun ? <BotAvatar avatar={avatar} size={28} /> : null}</span>
              ) : null}
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                {faces && opensRun ? (
                  <span
                    className="px-1 text-[12px] font-medium"
                    style={{ color: botInk(avatar.color) }}
                  >
                    {entry.name}
                  </span>
                ) : null}
                <ChatBubble text={entry.text} at={entry.at} mentions={mentions} anchor={entry.anchor} reactions={entry.reactions} />
              </div>
            </div>
          )}
        </div>
      )
    })
  }, [visible, before, faces, registerRow, mentions, onOpenRoutines, onSendPrompt, paging.hasEarlier])
  return (
    <div ref={historyRef} className="@container relative flex flex-col [overflow-anchor:none]" aria-busy={paging.loading}>
      {rows}
      <div data-thread-status className="mt-2 flex min-h-[2lh] flex-col gap-4 text-sm first:mt-0">
        {working.map(({ bot, doing = 'working', more }) => (
          <div key={bot.id} role="status" className="flex items-start gap-2 text-ink-3">
            <BotAvatar avatar={bot.avatar} size={22} mood="working" live />
            <div className="flex min-w-0 items-end gap-1">
              <p className="line-clamp-2 min-w-0 wrap-anywhere">
                {bot.name} is {doing}{more ? '' : '…'}
              </p>
              {more ? <span className="shrink-0 whitespace-nowrap tabular-nums">{' '}and {more} more</span> : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

// The person's own message. A send still waiting on the server says so beside
// it, in the room its copy and time have, so nothing moves when that comes or
// goes; a narrow log keeps only the clock. A refused one gains a line for the
// way to send it again.
const UserEntry = memo(function UserEntry({ entry, mentions }: {
  entry: Extract<ChatEntry, { kind: 'user' }>
  mentions: ReadonlyMap<string, string>
}) {
  const sending = entry.delivery?.state === 'sending' ? <SendingStatus labelClassName="@max-xl:sr-only" /> : null
  const hasBubble = Boolean(entry.text || entry.contexts?.length)
  return (
    <>
      {entry.reply ? <div className="mb-1 flex justify-end"><ReplyQuote reply={entry.reply} /></div> : null}
      <div className="flex items-center justify-end gap-3">
        {hasBubble ? null : sending}
        <MessageAttachments attachments={entry.attachments ?? []} attachmentSessionId={entry.attachmentSessionId} />
      </div>
      {hasBubble ? <ChatBubble text={entry.text} contexts={entry.contexts} at={entry.at} mentions={mentions} status={sending} anchor={entry.anchor} reactions={entry.reactions} mine /> : null}
      {entry.delivery && entry.delivery.state !== 'sending' ? <div className="flex justify-end"><DeliveryStatus delivery={entry.delivery} /></div> : null}
    </>
  )
})

// One message, rounded like a messenger's: the person's own on the right in the
// brand tint, a bot's on the left, with its menu button beside it, its time
// there on hover and its reactions under it. A narrow log drops the time so it
// never squeezes the message.
const ChatBubble = memo(function ChatBubble({ text, contexts, at, mentions, status, anchor, reactions, mine = false }: {
  text: string
  contexts?: ComposerContext[]
  at: string
  mentions: ReadonlyMap<string, string>
  // Stands in the place of the menu button and time.
  status?: ReactNode
  // The key a reply names this message by.
  anchor?: string
  reactions?: Reaction[]
  mine?: boolean
}) {
  const menu = useMessageMenu(anchor, mine ? 'user' : 'assistant', text, reactions)
  return (
    <div {...menu.target} className="group/message flex flex-col gap-1">
      <div className={`flex items-center gap-3 ${mine ? 'flex-row-reverse' : ''}`}>
        <div
          className={`min-w-0 max-w-[84%] rounded-bubble px-4 py-2.5 text-sm [overflow-wrap:break-word] select-text ${
            mine ? 'bg-bubble-sent' : 'bg-surface'
          }`}
        >
          {contexts?.length ? <MessageContexts contexts={contexts} /> : null}
          {text ? <UserMessageMarkdown text={text} mentions={mentions} /> : null}
        </div>
        {status ?? <MessageActions button={menu.button} createdAt={at} mine={mine} beside />}
      </div>
      {menu.pills ? <div className={mine ? 'self-end' : 'self-start'}>{menu.pills}</div> : null}
      {menu.menu}
    </div>
  )
})

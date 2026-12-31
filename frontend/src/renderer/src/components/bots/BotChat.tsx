import { useQuery } from '@tanstack/react-query'
import { memo, useEffect, useMemo, useState } from 'react'
import { ReactionActions, useReactToMessage } from '@/components/session/Reactions'
import { ReplyActions } from '@/components/session/Reply'
import type { ThreadChatView } from '@/components/session/ThreadView'
import { activeBotChildrenQuery } from '@/lib/api/bots'
import { mcpEntrypointsQuery } from '@/lib/api/mcp'
import type { Bot, MCPEntrypoint } from '@/lib/api/types'
import { botChat, subtasksDoing, type ChatEntry } from '@/lib/bots'
import { useCloudSession, useIsCloudOnly } from '@/lib/cloudSession'
import { BotStarters } from './BotStarters'
import { ChatLog } from './ChatLog'

const NO_ENTRYPOINTS: MCPEntrypoint[] = []
const TYPING_MS = 900

// A bot's thread read as its chat, rebuilt only when the thread changes rather
// than on every render of the thread view around it. The chat opens with the
// bot's hello, as old as the bot; a bot you just created types it first.
export const BotChat = memo(function BotChat({
  bot, bots, newBot, empty, messages, events, scrollRef, onArrival, paging, working, send, showDetails, revealAll,
  isCloud, isReadOnly, startReply, jumpToReply,
}: ThreadChatView & { bot: Bot; bots: Bot[]; newBot: boolean }) {
  const isCloudOnly = useIsCloudOnly()
  const { capabilities } = useCloudSession()
  const start = !isReadOnly && (!isCloud || capabilities.message_replies === true) ? startReply : undefined
  const reply = useMemo(() => ({ start, jump: jumpToReply }), [start, jumpToReply])
  const { id, name } = bot
  const reactToMessage = useReactToMessage(id)
  const react = !isReadOnly && (!isCloud || capabilities.message_reactions === true) ? reactToMessage : null
  const entrypoints = useQuery({ ...mcpEntrypointsQuery, enabled: !isCloudOnly }).data ?? NO_ENTRYPOINTS
  const activeChildren = useQuery({ ...activeBotChildrenQuery(id), enabled: !isCloud })
  const chat = useMemo(() => botChat(messages, events, { id, name }, entrypoints), [messages, events, id, name, entrypoints])
  const [helloAt, setHelloAt] = useState(newBot ? '' : bot.created_at ?? bot.updated_at)
  useEffect(() => {
    if (helloAt) return
    const timer = setTimeout(() => setHelloAt(new Date().toISOString()), TYPING_MS)
    return () => clearTimeout(timer)
  }, [helloAt])
  const entries = useMemo(
    () => (helloAt && !paging.hasEarlier ? [hello(id, name, helloAt, newBot), ...chat.entries] : chat.entries),
    [helloAt, paging.hasEarlier, id, name, newBot, chat.entries],
  )
  const work = !helloAt ? { doing: 'typing' } :
    working && !chat.waiting ? chat.work :
    !isCloud && activeChildren.isSuccess ? subtasksDoing(activeChildren.data) : undefined
  const busy = work ? [{ bot, ...work }] : []
  return (
    <>
      <ReplyActions value={reply}>
        <ReactionActions value={react}>
          <ChatLog entries={entries} bots={bots} named={false} working={busy} onOpenRoutines={showDetails} onSendPrompt={send} scrollRef={scrollRef} onArrival={onArrival} paging={paging} revealAll={revealAll} />
        </ReactionActions>
      </ReplyActions>
      {helloAt && empty ? <BotStarters arriving={newBot} onPick={send} /> : null}
    </>
  )
})

function hello(id: string, name: string, at: string, newBot: boolean): ChatEntry {
  return { kind: 'bot', key: 'hello', localId: newBot ? 'hello' : undefined, at, botId: id, name, text: `Hi, I'm ${name}. Tell me what you need, or pick something to start with.` }
}

import { useQuery } from '@tanstack/react-query'
import { createFileRoute, useLocation } from '@tanstack/react-router'
import { useEffect } from 'react'
import { BotPill } from '@/components/bots/BotAvatar'
import { BotDetails } from '@/components/bots/BotDetails'
import { BotThreadQuestions } from '@/components/bots/BotThreads'
import { BotChat } from '@/components/bots/BotChat'
import { GroupChat } from '@/components/bots/GroupChat'
import { ThreadView } from '@/components/session/ThreadView'
import { EmptyState } from '@/components/ui/EmptyState'
import { botsQuery } from '@/lib/api/bots'
import { rememberBot } from '@/lib/bots'
import { useCloudSession } from '@/lib/cloudSession'

declare module '@tanstack/history' {
  interface HistoryState {
    newBot?: boolean
  }
}

export const Route = createFileRoute('/bots/$botId')({
  validateSearch: (search): { message?: number } => {
    const message = Number(search.message)
    return Number.isSafeInteger(message) && message > 0 ? { message } : {}
  },
  component: BotRoute,
})

function BotRoute() {
  const { botId } = Route.useParams()
  const { message } = Route.useSearch()
  const newBot = useLocation({ select: (location) => Boolean(location.state.newBot) })
  const { activeWorkspaceId } = useCloudSession()
  const bots = useQuery(botsQuery)
  const bot = bots.data?.find((item) => item.id === botId)
  useEffect(() => {
    if (bot) rememberBot(bot.id, activeWorkspaceId)
  }, [activeWorkspaceId, bot])
  if (!bot) return bots.isPending ? null : <EmptyState title="This bot is gone" />
  if (bot.kind === 'group') return <GroupChat key={bot.id} group={bot} bots={bots.data ?? []} />
  // A bot is a thread with a face: the thread view shown as a chat, its
  // identity in the titlebar, and its details where Overview would be.
  return (
    <ThreadView
      key={bot.id}
      sessionId={bot.id}
      message={message}
      header={(details) => <BotPill avatars={[bot.avatar]} name={bot.name} {...details} />}
      details={(view) => <BotDetails bot={bot} focusName={newBot} {...view} />}
      threadQuestions={(id) => <BotThreadQuestions botId={bot.id} threadId={id} />}
      openDetails={newBot}
      placeholder={`Message ${bot.name}`}
      chat={(view) => <BotChat bot={bot} bots={bots.data ?? []} newBot={newBot} {...view} />}
    />
  )
}

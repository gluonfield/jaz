import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { apiRequestRevision } from '@/lib/api/client'
import { openEventStream } from '@/lib/api/eventStream'
import type { Bot } from '@/lib/api/types'
import type { BotListEntry } from '@/lib/api/bots'
import { LOCAL_WORKSPACE_ID, useCloudAccount } from '@/lib/cloudAccount'
import { useConnection } from '@/lib/connection'
import { setLiveInvalidations } from '@/lib/query/liveInvalidations'
import { keys } from '@/lib/query/keys'

// Snapshots establish the baseline on every connection. Only live updates
// advance the completion marker, including runs shorter than a render frame.
function openBotEvents(client: QueryClient, local: boolean): () => void {
  const completions = new Map<string, string | undefined>()
  return openEventStream('/v1/bots/events', {
    snapshot: (event) => {
      const { bots } = JSON.parse(event.data) as { bots: Bot[] | null }
      completions.clear()
      for (const bot of bots ?? []) {
        completions.set(bot.id, bot.completed_at)
      }
      void client.cancelQueries({ queryKey: keys.bots, exact: true })
      client.setQueryData(keys.bots, bots ?? [])
      if (local) setLiveInvalidations(client, 'bots', true)
      else void client.invalidateQueries({ queryKey: keys.bots, predicate: (query) => query.queryKey.length > 1 })
    },
    changed: (event) => {
      const bot = JSON.parse(event.data) as Bot
      const completed = completions.has(bot.id) && bot.completed_at && bot.completed_at !== completions.get(bot.id)
      completions.set(bot.id, bot.completed_at)
      void client.cancelQueries({ queryKey: keys.bots, exact: true })
      client.setQueryData<BotListEntry[]>(keys.bots, (items = []) => {
        const previous = items.find((item) => item.id === bot.id)
        const celebrate = completed ? bot.completed_at : previous?.celebrate
        const next = { ...bot, celebrate }
        return previous ? items.map((item) => item.id === bot.id ? next : item) : [...items, next]
      })
      void client.invalidateQueries({ queryKey: keys.botActivity(bot.id) })
      if (local) void client.invalidateQueries({ queryKey: keys.activeBotChildren(bot.id) })
    },
    removed: (event) => {
      const id = JSON.parse(event.data) as string
      completions.delete(id)
      client.setQueryData<Bot[]>(keys.bots, (items = []) => items.filter((item) => item.id !== id))
    },
  }, (connected) => {
    if (local && !connected) setLiveInvalidations(client, 'bots', false)
  })
}

export function useBotEvents() {
  const client = useQueryClient()
  const { mode, status, user } = useConnection()
  const { activeWorkspaceId } = useCloudAccount()
  const revision = apiRequestRevision()
  const connected = status === 'connected' || status === 'reconnecting'
  const local = mode === 'local' && activeWorkspaceId === LOCAL_WORKSPACE_ID
  useEffect(() => {
    if (connected) return openBotEvents(client, local)
  }, [client, revision, connected, local, activeWorkspaceId, user?.id, user?.org_id])
}

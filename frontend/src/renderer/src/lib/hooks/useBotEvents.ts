import { useQueryClient, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query'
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
  const pending = new Map<Query, ReturnType<typeof setTimeout>>()
  function reset(id?: string) {
    for (const [query, timer] of pending) {
      if (id && !query.queryKey.includes(id)) continue
      clearTimeout(timer)
      pending.delete(query)
    }
    if (id) completions.delete(id)
    else completions.clear()
  }
  // Collapse a burst into one read per query. Changes during a read need
  // one more pass after it settles, even when it was the initial load.
  function refresh(queryKey: QueryKey) {
    for (const query of client.getQueryCache().findAll({ queryKey })) schedule(query)
  }
  function schedule(query: Query) {
    if (pending.has(query)) return
    const timer = setTimeout(async () => {
      if (query.state.fetchStatus === 'fetching') await query.promise?.catch(() => {})
      if (pending.get(query) !== timer) return
      pending.delete(query)
      if (client.getQueryCache().get(query.queryHash) === query) {
        void client.invalidateQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false })
      }
    }, 100)
    pending.set(query, timer)
  }
  return openEventStream('/v1/bots/events', {
    snapshot: (event) => {
      const { bots } = JSON.parse(event.data) as { bots: Bot[] | null }
      reset()
      for (const bot of bots ?? []) {
        completions.set(bot.id, bot.completed_at)
      }
      void client.cancelQueries({ queryKey: keys.bots, exact: true })
      client.setQueryData(keys.bots, bots ?? [])
      if (local) setLiveInvalidations(client, 'bots', true)
      else void client.invalidateQueries({ queryKey: keys.bots, predicate: (query) => query.queryKey.length > 1 })
    },
    changed: (event) => {
      const { activity_changed = true, ...bot } = JSON.parse(event.data) as Bot & { activity_changed?: boolean }
      const completed = completions.has(bot.id) && bot.completed_at && bot.completed_at !== completions.get(bot.id)
      completions.set(bot.id, bot.completed_at)
      void client.cancelQueries({ queryKey: keys.bots, exact: true })
      client.setQueryData<BotListEntry[]>(keys.bots, (items = []) => {
        const previous = items.find((item) => item.id === bot.id)
        const celebrate = completed ? bot.completed_at : previous?.celebrate
        const next = { ...bot, celebrate }
        return previous ? items.map((item) => item.id === bot.id ? next : item) : [...items, next]
      })
      if (activity_changed) {
        refresh(keys.botThreads(bot.id))
        if (local) refresh(keys.activeBotChildren(bot.id))
      }
    },
    removed: (event) => {
      const id = JSON.parse(event.data) as string
      reset(id)
      client.setQueryData<Bot[]>(keys.bots, (items = []) => items.filter((item) => item.id !== id))
    },
  }, (connected) => {
    if (!connected) {
      reset()
      if (local) setLiveInvalidations(client, 'bots', false)
    }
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

import { waitForWorkspaceSelection } from '@/lib/cloudAccount'
import { hasLiveInvalidations } from '@/lib/query/liveInvalidations'
import { queryOptions } from '@tanstack/react-query'
import { keys } from '@/lib/query/keys'
import type { PreparedSendMessage } from '@/lib/sendMessage'
import { ApiError, apiWorkspaceSignal, del, get, patch, post, put } from './client'
import type { Bot, BotActivity, BotAvatar, BotFile, BotFileName, BotOwed, BotThreadActivity, SessionEvent } from './types'

export type BotListEntry = Bot & { celebrate?: string }

export const botsQuery = queryOptions<BotListEntry[]>({
  queryKey: keys.bots,
  queryFn: async ({ signal }) => (await get<{ bots: Bot[] | null }>('/v1/bots', { signal })).bots ?? [],
  staleTime: 10_000,
})

export async function getPrimaryBot(): Promise<Bot | null> {
  await waitForWorkspaceSelection()
  const signal = apiWorkspaceSignal()
  try {
    const primary = await get<Bot>('/v1/bots/primary', { signal })
    signal.throwIfAborted()
    return primary
  } catch (error) {
    signal.throwIfAborted()
    if (!(error instanceof ApiError) || error.status !== 404) throw error
    const { bots } = await get<{ bots: Bot[] | null }>('/v1/bots', { signal })
    signal.throwIfAborted()
    return bots?.find((bot) => bot.kind === 'bot' && bot.main)
      ?? bots?.find((bot) => bot.kind === 'bot' && bot.name === 'Prime')
      ?? null
  }
}

export const activeBotChildrenQuery = (botId: string) =>
  queryOptions({
    queryKey: keys.activeBotChildren(botId),
    queryFn: ({ signal }) => get<string[]>(`/v1/sessions/${encodeURIComponent(botId)}/active-children`, { signal }),
    refetchInterval: () => hasLiveInvalidations('bots') ? false : 3_000,
    retry: false,
    gcTime: 0,
  })

export function createBot(input: {
  name: string
  avatar: BotAvatar
  prompt?: string
  agent?: string
  model?: string
  reasoning_effort?: string
}): Promise<Bot> {
  return post<Bot>('/v1/bots', input)
}

export function createGroup(input: { name: string; members: string[] }): Promise<Bot> {
  return post<Bot>('/v1/bots/groups', input)
}

export type BotPatch = Partial<
  Pick<Bot, 'name' | 'avatar' | 'members' | 'agent' | 'model' | 'reasoning_effort' | 'plugins'>
> & { inherit_plugins?: boolean }

export function updateBot(id: string, input: BotPatch): Promise<Bot> {
  return patch<Bot>(`/v1/bots/${id}`, input)
}

// Pins exactly ids, in that order, and unpins every other bot and group.
export function pinBots(ids: string[]): Promise<void> {
  return put<void>('/v1/bots/pins', { ids })
}

export function deleteBot(id: string): Promise<void> {
  return del<void>(`/v1/bots/${id}`)
}

export function sendGroupMessage(id: string, text: string, { attachments, contexts }: PreparedSendMessage): Promise<void> {
  return post<void>(`/v1/bots/${id}/messages`, { text, attachment_ids: attachments.map((attachment) => attachment.id), contexts })
}

const isThreadActivity = (item: { kind: string; thread_id?: string }): item is BotThreadActivity =>
  (item.kind === 'side_chat' || item.kind === 'routine') && Boolean(item.thread_id)

// What a bot owes, and the tasks it closed and threads it started, newest
// first; polled closely while anything runs. Rows of other kinds, which other
// server versions send, are not shown.
export const botActivityQuery = (botId: string) =>
  queryOptions({
    queryKey: keys.botActivity(botId),
    queryFn: async ({ signal }) => {
      const activity = await get<{
        items: { kind: string; thread_id?: string; task?: BotOwed }[] | null
        owed: BotOwed[] | null
        questions?: SessionEvent[]
        started?: Record<string, { kind: string; thread_id?: string }[] | null> | null
      }>(`/v1/bots/${botId}/activity`, { signal })
      const started: Record<string, BotThreadActivity[]> = {}
      for (const [parentId, children] of Object.entries(activity.started ?? {})) {
        const valid = (children ?? []).filter(isThreadActivity)
        if (valid.length) started[parentId] = valid
      }
      return {
        items: (activity.items ?? []).filter((item): item is BotActivity =>
          item.kind === 'task' ? Boolean(item.task) : isThreadActivity(item),
        ),
        owed: activity.owed ?? [],
        questions: activity.questions ?? [],
        started,
      }
    },
    refetchInterval: (query) => {
      if (hasLiveInvalidations('bots')) return false
      const data = query.state.data
      return data?.items.some((item) => item.kind !== 'task' && item.running) ||
        data?.owed.some((owed) => owed.moving || owed.threads?.some((thread) => thread.state === 'working' || thread.state === 'background')) ||
        Object.values(data?.started ?? {}).some((children) => children.some((child) => child.running))
        ? 3_000
        : 15_000
    },
  })

export const botFilesQuery = (botId: string) =>
  queryOptions({
    queryKey: keys.botFiles(botId),
    queryFn: async () => (await get<{ files: BotFile[] }>(`/v1/bots/${botId}/files`)).files,
  })

// Saves over the version read; a file changed since answers 409.
export function saveBotFile(botId: string, name: BotFileName, content: string, version: string): Promise<BotFile> {
  return put<BotFile>(`/v1/bots/${botId}/files/${name}`, { content, version })
}

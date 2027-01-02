import { waitForWorkspaceSelection } from '@/lib/cloudAccount'
import { hasLiveInvalidations } from '@/lib/query/liveInvalidations'
import { infiniteQueryOptions, keepPreviousData, queryOptions } from '@tanstack/react-query'
import { keys } from '@/lib/query/keys'
import { artifactInputFromEvent, artifactSourceKey } from '@/lib/artifacts'
import type { PreparedSendMessage } from '@/lib/sendMessage'
import { ApiError, apiWorkspaceSignal, del, get, patch, post, put } from './client'
import type { BotThreadPage, BotArtifactPage } from './canonicalThreadTypes'
import type { Bot, BotAvatar, BotFile, BotFileName } from './types'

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

export const botThreadsQuery = (id: string, limit = 50) =>
  queryOptions({
    queryKey: [...keys.botThreads(id), limit],
    queryFn: ({ signal }) => get<BotThreadPage>(`/v1/bots/${id}/threads?limit=${limit}`, { signal }),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => hasLiveInvalidations('bots') ? false
      : query.state.data?.threads.some((row) => row.section === 'working') ? 3000 : 15000,
  })

export function workerQuestionsQuery(botId: string | undefined, sessionId: string) {
  return queryOptions({
    ...botThreadsQuery(botId ?? ''),
    enabled: !!botId,
    placeholderData: undefined,
    select: (page) => {
      const questions = page.threads.find((row) => row.id === sessionId)?.questions ?? []
      return {
        saved: { sessionId, ids: questions.flatMap((q) => q.session_id === sessionId && q.permission ? [q.permission.id] : []) },
        forwarded: questions.filter((q) => q.session_id !== sessionId),
      }
    },
  })
}

export const botArtifactsQuery = (id: string) =>
  infiniteQueryOptions({
    queryKey: keys.botArtifacts(id),
    gcTime: 0,
    initialPageParam: '',
    queryFn: async ({ signal, pageParam }) => {
      const page = await get<BotArtifactPage>(`/v1/bots/${id}/artifacts?before=${encodeURIComponent(pageParam)}`, { signal })
      for (const item of page.items) {
        const input = artifactInputFromEvent(item.widget)
        if (input) item.source_key = artifactSourceKey(input)
      }
      return page
    },
    getNextPageParam: (page) => page.next,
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

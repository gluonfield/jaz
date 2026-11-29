import type { FetchQueryOptions, QueryKey } from '@tanstack/react-query'
import type { HistoryState, RouterHistory } from '@tanstack/history'
import type { AnyRouteMatch, RegisteredRouter } from '@tanstack/react-router'
import { appDetailQuery } from '@/lib/api/apps'
import { botsQuery } from '@/lib/api/bots'
import { spaceQuery } from '@/lib/api/cloudSpaces'
import { loopDetailQuery } from '@/lib/api/loops'
import { mcpEntrypointsQuery } from '@/lib/api/mcp'
import { pluginPageQuery } from '@/lib/api/plugins'
import { ApiError } from '@/lib/api/response'
import { projectsQuery, sessionQuery } from '@/lib/api/sessions'
import { LOCAL_WORKSPACE_ID, type CloudAccountState } from '@/lib/cloudAccount'
import type { ConnectionState } from '@/lib/connection'
import { queryClient } from '@/lib/query/queryClient'
import type { FileRoutesById } from '@/routeTree.gen'

declare module '@tanstack/history' {
  interface HistoryState {
    workspaceRouteKey?: string
  }
}

const CHATS = '/new'
const ROUTE_ORIGIN = 'https://jaz.invalid'

export interface WorkspaceRouteScope {
  owner: string
  storageKey: string | null
}

export interface WorkspaceHistory extends RouterHistory {
  setWorkspaceOwner(owner: string | undefined): void
}

export function createWorkspaceHistory(history: RouterHistory): WorkspaceHistory {
  let owner: string | undefined
  const scoped = (state?: HistoryState) => owner === undefined ? state : { ...state, workspaceRouteKey: owner }
  return {
    ...history,
    get location() { return history.location },
    get length() { return history.length },
    push: (href, state, options) => history.push(href, scoped(state), options),
    replace: (href, state, options) => history.replace(href, scoped(state), options),
    setWorkspaceOwner: (next) => { owner = next },
  }
}

export function workspaceRouteScope(connection: ConnectionState, attached: CloudAccountState): WorkspaceRouteScope | undefined {
  if (connection.status !== 'connected' && connection.status !== 'reconnecting') return
  const primaryCloud = connection.mode === 'cloud'
  if (!primaryCloud && !attached.loaded) return
  const id = JSON.stringify(primaryCloud
    ? [connection.url, 'cloud', connection.user?.org_id, connection.user?.id]
    : [connection.url, attached.activeWorkspaceId])
  const available = primaryCloud || attached.activeWorkspaceId === LOCAL_WORKSPACE_ID || attached.status === 'connected'
  return available
    ? { owner: id, storageKey: 'jaz.lastWorkspaceRoute.' + id }
    : { owner: 'signed-out:' + id, storageKey: null }
}

function matchRoute(router: RegisteredRouter, url: URL): AnyRouteMatch | undefined {
  const matches = router.matchRoutes(url.pathname, router.options.parseSearch(url.search))
  const route = matches.at(-1)
  if (matches.some((match) => match.globalNotFound || match.paramsError || match.searchError)) return
  if (route?.routeId === '/' || route?.routeId === '/launcher') return
  return route
}

function hasResource<T, TKey extends QueryKey>(
  query: FetchQueryOptions<T, Error, T, TKey>,
  present: (data: T) => boolean = () => true,
): Promise<boolean> {
  return queryClient.fetchQuery({ ...query, retry: false }).then(present)
}

type RouteCheck = (match: AnyRouteMatch) => boolean | Promise<boolean>
const routeChecks: Partial<Record<string, RouteCheck>> = {
  '/sessions/$sessionId': ({ params }) => hasResource(sessionQuery(params.sessionId)),
  '/spaces/$spaceId': ({ params }) => hasResource(spaceQuery(params.spaceId)),
  '/loops/$loopId': ({ params }) => hasResource(loopDetailQuery(params.loopId)),
  '/apps/$appId': ({ params }) => hasResource(appDetailQuery(params.appId)),
  '/plugins/$plugin': ({ params }) => hasResource(pluginPageQuery(params.plugin)),
  '/bots/$botId': ({ params }) => hasResource(botsQuery, (bots) => bots.some((bot) => bot.id === params.botId)),
  '/apps/$serverId/$tool': ({ params }) => hasResource(mcpEntrypointsQuery, (entries) => entries.some(
    (entry) => entry.type === 'global' && entry.server_id === params.serverId && entry.tool === params.tool,
  )),
  '/new': ({ search }) => {
    if (typeof search.space === 'string' && search.space) return hasResource(spaceQuery(search.space))
    if (typeof search.project === 'string' && search.project) {
      return hasResource(projectsQuery, (projects) => projects.some((project) => project.path === search.project))
    }
    return true
  },
} satisfies Partial<Record<keyof FileRoutesById, RouteCheck>>

async function routeAvailable(route: AnyRouteMatch): Promise<boolean> {
  try {
    return await routeChecks[route.routeId]?.(route) ?? true
  } catch (error) {
    return !(error instanceof ApiError && [400, 401, 403, 404, 410].includes(error.status))
  }
}

function routeUrl(href: string | null): URL | undefined {
  if (!href?.startsWith('/') || href.startsWith('//') || href.includes('\\')) return
  try {
    decodeURI(href)
    const url = new URL(href, ROUTE_ORIGIN)
    return url.origin === ROUTE_ORIGIN ? url : undefined
  } catch {
    return
  }
}

function hrefOf(url: URL): string {
  return url.pathname + url.search + url.hash
}

function readRoute(storage: Storage, key: string): string | null {
  try {
    return storage.getItem(key)
  } catch {
    return null
  }
}

function rememberRoute(router: RegisteredRouter, storage: Storage, key: string, href: string): void {
  const url = routeUrl(href)
  const route = url && matchRoute(router, url)
  if (!url || !route) return
  url.searchParams.delete('settings')
  url.searchParams.delete('plugin')
  if (route.routeId === '/apps/$serverId/$tool') url.searchParams.delete('input')
  try {
    storage.setItem(key, hrefOf(url))
  } catch {
    // Navigation also works when the browser denies storage.
  }
}

export function mountWorkspaceRoutes(router: RegisteredRouter, { owner, storageKey }: WorkspaceRouteScope, storage: Storage, ready: () => void): () => void {
  const { history } = router
  const location = history.location
  const locationOwner = location.state.workspaceRouteKey
  const useCurrent = storageKey !== null && (locationOwner === owner || locationOwner === undefined) && location.pathname !== '/'
  const current = routeUrl(location.href)
  const destination = useCurrent ? current : routeUrl(storageKey && readRoute(storage, storageKey))
  const match = destination && matchRoute(router, destination)
  const chats = new URL(CHATS, ROUTE_ORIGIN)
  const settings = current?.searchParams.get('settings')
  if (settings) chats.searchParams.set('settings', settings)
  const target = match && destination ? destination : chats
  if (settings && !useCurrent) target.searchParams.set('settings', settings)
  let lastLocation = hrefOf(target)
  const replace = (href: string, state?: HistoryState) => history.replace(href, state, { ignoreBlocker: true })

  history.setWorkspaceOwner(owner)
  if (lastLocation !== location.href || locationOwner !== owner) {
    replace(lastLocation, useCurrent && match ? location.state : undefined)
  }

  let active = true
  let restoring = true
  const unsubscribe = history.subscribe(({ location: next }) => {
    if (next.state.workspaceRouteKey !== owner || (restoring && next.href !== lastLocation)) {
      replace(lastLocation)
      return
    }
    lastLocation = next.href
    if (!restoring && storageKey) rememberRoute(router, storage, storageKey, lastLocation)
  })
  async function restore() {
    const available = !match || await routeAvailable(match)
    if (!active) return
    restoring = false
    if (!available) replace(hrefOf(chats))
    else if (storageKey) rememberRoute(router, storage, storageKey, lastLocation)
    await router.load()
    if (active) ready()
  }

  void restore()
  return () => {
    active = false
    unsubscribe()
    history.setWorkspaceOwner(undefined)
  }
}

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Loader2, MoreHorizontal, Plus, RefreshCw, Settings2 } from 'lucide-react'
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CloudSessionExpiredCard } from '@/components/settings/CloudSessionExpiredCard'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { PeekList } from '@/components/ui/PeekList'
import { MenuRow, Popover } from '@/components/ui/Popover'
import { SearchField } from '@/components/ui/SearchField'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { useToast } from '@/components/ui/toast'
import { isCloudAuthExpiredError } from '@/lib/api/cloudGitHub'
import {
  addPluginSource,
  disconnectPluginAccount,
  installPlugin,
  refreshPluginSources,
  removePlugin,
  removePluginSource,
  setPluginEnabled,
  updatePlugin,
  type Plugin,
  type PluginInstallInput,
  type PluginInstallResult,
} from '@/lib/api/plugins'
import { useCloudSession, useIsCloudViewer } from '@/lib/cloudSession'
import { activeCloudWorkspace } from '@/lib/cloudWorkspaceDisplay'
import { keys } from '@/lib/query/keys'
import { AddPluginModal, type AddPluginMode } from './AddPluginModal'
import { CloudGitHubPluginSection } from './CloudGitHubPluginSection'
import { ConnectionQRModal } from './ConnectionQRModal'
import { MarketplacesModal } from './MarketplacesModal'
import { PluginDetailModal } from './PluginDetailModal'
import { browsePlugins, type CatalogGroup, indexPlugins, PLUGIN_BATCH, revealedGroups } from '@/components/settings/pluginCatalogBrowse'
import { pluginCanConnect, pluginNeedsConfig, pluginSummary } from './pluginFormatting'
import { PluginAvatar } from './PluginVisuals'
import { CLOUD_GITHUB_ACCOUNT_ID, useCloudGitHubPlugin } from './useCloudGitHubPlugin'
import { usePluginSignIn } from './usePluginSignIn'

const CONNECTED_PREVIEW_LIMIT = 4
const PLUGIN_GRID = 'grid grid-cols-1 gap-x-8 sm:grid-cols-2'

export function PluginsSettings({
  selectedPlugin,
  onSelectPlugin,
}: {
  selectedPlugin?: string
  onSelectPlugin?: (pluginID: string | null) => void
} = {}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const cloud = useCloudSession()
  const isViewer = useIsCloudViewer()
  const workspace = activeCloudWorkspace(cloud)
  const isCloudActive = Boolean(workspace)
  const canManageOrgPlugins = !isCloudActive || (!isViewer && cloud.user?.role?.trim().toLowerCase() === 'admin')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [localSelectedID, setLocalSelectedID] = useState<string | null>(selectedPlugin ?? null)
  const [addMode, setAddMode] = useState<AddPluginMode | null>(null)
  const [managingSources, setManagingSources] = useState(false)
  const header = useRef<HTMLDivElement>(null)

  const selectedID = onSelectPlugin ? (selectedPlugin ?? null) : localSelectedID
  const setSelectedID = (next: string | null) => {
    if (onSelectPlugin) {
      onSelectPlugin(next)
      return
    }
    setLocalSelectedID(next)
  }

  const signIn = usePluginSignIn({ onStartAccepted: () => setSelectedID(null) })
  const catalog = signIn.catalog
  const cloudGitHub = useCloudGitHubPlugin(isCloudActive, isViewer)

  const allPlugins = useMemo(() => {
    if (!cloudGitHub.plugin) return signIn.plugins
    if (signIn.plugins.some((plugin) => plugin.id === cloudGitHub.id)) return signIn.plugins
    return [cloudGitHub.plugin, ...signIn.plugins]
  }, [cloudGitHub.id, cloudGitHub.plugin, signIn.plugins])

  const sources = useMemo(() => catalog.data?.sources ?? [], [catalog.data?.sources])

  const invalidateAll = () =>
    Promise.all([keys.plugins, keys.mcpServers, keys.mcpApps].map((queryKey) => queryClient.invalidateQueries({ queryKey })))

  const isCloudGitHub = (plugin: Pick<Plugin, 'id'> | null | undefined): boolean =>
    Boolean(isCloudActive && plugin?.id === cloudGitHub.id)

  const reportInstall = (result: PluginInstallResult, action: 'Installed' | 'Updated') => {
    if (result.plugins.length) {
      toast(`${action} ${result.plugins.map((plugin) => plugin.display_name).join(', ')}`)
    }
    if (result.skipped?.length) {
      toast(`Skipped ${result.skipped.map((plugin) => `${plugin.name}: ${plugin.reason}`).join('; ')}`)
    }
  }

  const install = useMutation({
    mutationFn: (input: PluginInstallInput) => installPlugin(input),
    onSuccess: (result) => {
      reportInstall(result, 'Installed')
      setAddMode(null)
      const needsConfig = result.plugins.find(pluginNeedsConfig)
      if (needsConfig) setSelectedID(needsConfig.id)
    },
    onError: (error: Error) => toast(`Couldn't install: ${error.message}`, 'danger'),
    onSettled: invalidateAll,
  })

  const update = useMutation({
    mutationFn: (id: string) => updatePlugin(id),
    onSuccess: (result) => reportInstall(result, 'Updated'),
    onError: (error: Error) => toast(`Couldn't update: ${error.message}`, 'danger'),
    onSettled: invalidateAll,
  })

  const remove = useMutation({
    mutationFn: (id: string) => removePlugin(id),
    onSuccess: () => {
      setSelectedID(null)
      toast('Removed plugin')
    },
    onError: (error: Error) => toast(`Couldn't remove: ${error.message}`, 'danger'),
    onSettled: invalidateAll,
  })

  const disconnect = useMutation({
    mutationFn: (accountID: string) => disconnectPluginAccount(accountID),
    onSuccess: () => toast('Disconnected'),
    onError: (error: Error) => toast(`Couldn't disconnect: ${error.message}`, 'danger'),
    onSettled: invalidateAll,
  })

  const toggleEnabled = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => setPluginEnabled(id, enabled),
    onSuccess: (updated) => toast(`${updated.enabled ? 'Enabled' : 'Disabled'} ${updated.display_name}`),
    onError: (error: Error) => toast(`Couldn't update plugin: ${error.message}`, 'danger'),
    onSettled: invalidateAll,
  })

  const addSource = useMutation({
    mutationFn: (input: PluginInstallInput) => addPluginSource(input),
    onSuccess: (source) => {
      setAddMode(null)
      toast(`Added marketplace ${source.repository}`)
    },
    onError: (error: Error) => toast(`Couldn't add marketplace: ${error.message}`, 'danger'),
    onSettled: invalidateAll,
  })

  const removeSource = useMutation({
    mutationFn: (id: string) => removePluginSource(id),
    onSuccess: () => toast('Removed marketplace'),
    onError: (error: Error) => toast(`Couldn't remove marketplace: ${error.message}`, 'danger'),
    onSettled: invalidateAll,
  })

  const refresh = useMutation({
    mutationFn: refreshPluginSources,
    onSuccess: (updated) => {
      queryClient.setQueryData(keys.plugins, updated)
      void queryClient.invalidateQueries({ queryKey: keys.mcpServers })
      void queryClient.invalidateQueries({ queryKey: keys.mcpApps })
      toast('Checked plugin catalogs for updates')
    },
    onError: (error: Error) => toast(`Couldn't refresh catalogs: ${error.message}`, 'danger'),
  })

  const autoRefreshed = useRef(false)
  useEffect(() => {
    if (autoRefreshed.current || !catalog.isSuccess || !canManageOrgPlugins) return
    const staleBefore = Date.now() - 60_000
    const isStale =
      sources.length === 0 ||
      sources.some((source) => !source.checked_at || !(Date.parse(source.checked_at) >= staleBefore))
    if (!isStale) return
    autoRefreshed.current = true
    void refreshPluginSources()
      .then((updated) => {
        queryClient.setQueryData(keys.plugins, updated)
      })
      .catch(() => undefined)
  }, [canManageOrgPlugins, catalog.isSuccess, queryClient, sources])

  const index = useMemo(() => indexPlugins(allPlugins), [allPlugins])
  const categories = useMemo(() => [...new Set(index.map((item) => item.category))].sort(), [index])
  const activeCategory = categories.includes(category) ? category : ''
  const { connectedPlugins, groups, total } = useMemo(
    () => browsePlugins(index, query, activeCategory),
    [index, query, activeCategory],
  )

  const selected = useMemo(
    () => allPlugins.find((plugin) => plugin.id === selectedID) ?? null,
    [allPlugins, selectedID],
  )

  const installMarketplacePlugin = (plugin: Plugin) => {
    if (!plugin.source?.repository) return
    install.mutate({
      repository: plugin.source.repository,
      ref: plugin.source.ref,
      paths: plugin.source.path ? [plugin.source.path] : undefined,
      plugin_id: plugin.id,
      source_id: plugin.source.id,
    })
  }

  const quickAdd = (plugin: Plugin) => {
    if (isCloudGitHub(plugin)) {
      if (cloudGitHub.canQuickConnect) {
        cloudGitHub.connect()
        return
      }
      setSelectedID(plugin.id)
      return
    }
    if (plugin.auth && pluginCanConnect(plugin)) {
      if (!isViewer) signIn.start(plugin)
      return
    }
    if (!plugin.installed) {
      if (canManageOrgPlugins) installMarketplacePlugin(plugin)
      return
    }
    if (isCloudActive && !isViewer && !plugin.enabled) {
      toggleEnabled.mutate({ id: plugin.id, enabled: true })
      return
    }
    setSelectedID(plugin.id)
  }

  const canQuickAdd = (plugin: Plugin): boolean => {
    if (isViewer) return false
    if (isCloudGitHub(plugin)) return cloudGitHub.canQuickConnect
    if (plugin.auth) return pluginCanConnect(plugin)
    if (!plugin.installed) return canManageOrgPlugins
    return isCloudActive && !plugin.enabled
  }

  const disconnectingAccountID = disconnect.isPending ? disconnect.variables : undefined

  const renderConnectedRow = (plugin: Plugin) => {
    const githubPlugin = isCloudGitHub(plugin)
    const accounts = plugin.auth?.accounts ?? []
    const singleAccount = accounts.length === 1 ? accounts[0] : null
    const hasSkillsOrViews = (plugin.skills?.length ?? 0) > 0 || (plugin.views?.length ?? 0) > 0
    const canRemove =
      canManageOrgPlugins &&
      plugin.installed &&
      plugin.origin !== 'builtin' &&
      (!plugin.auth || hasSkillsOrViews)
    return (
      <ConnectedPluginRow
        key={plugin.id}
        plugin={plugin}
        busy={
          (githubPlugin && cloudGitHub.disconnecting) ||
          Boolean(!githubPlugin && singleAccount && disconnectingAccountID === singleAccount.id) ||
          (remove.isPending && remove.variables === plugin.id) ||
          (update.isPending && update.variables === plugin.id)
        }
        onOpen={() => setSelectedID(plugin.id)}
        onAddAccount={!isViewer && plugin.auth?.multi_account && pluginCanConnect(plugin) ? () => signIn.start(plugin) : undefined}
        onDisconnect={
          singleAccount && !isViewer
            ? () => (githubPlugin ? cloudGitHub.disconnect() : disconnect.mutate(singleAccount.id))
            : undefined
        }
        onRemove={canRemove ? () => remove.mutate(plugin.id) : undefined}
        onUpdate={canManageOrgPlugins && !isCloudActive && plugin.installed && plugin.source ? () => update.mutate(plugin.id) : undefined}
      />
    )
  }

  const catalogAuthExpired = catalog.isError && isCloudAuthExpiredError(catalog.error)
  const catalogError = catalog.isError && !catalogAuthExpired ? (
    <div className="flex items-center justify-between gap-3" role="alert">
      <p className="text-[13px] text-danger">{catalog.error.message}</p>
      <Button variant="ghost" size="sm" disabled={catalog.isFetching} onClick={() => void catalog.refetch()}>
        Retry
      </Button>
    </div>
  ) : null
  const selectedIsCloudGitHub = isCloudGitHub(selected)

  return (
    <section className="pb-10">
      <div ref={header} className="flex flex-wrap items-center justify-between gap-4 pb-6 pt-3">
        <div className="min-w-0">
          <h2 className="text-[20px] font-semibold tracking-tight text-ink">Plugins</h2>
          <p className="mt-0.5 text-[13px] text-ink-2">
            Connect plugins to let Jaz work across your tools
          </p>
        </div>

        <div className="flex items-center gap-2">
          <SearchField
            value={query}
            onChange={setQuery}
            placeholder="Search plugins"
            className="h-8 w-48 max-sm:w-full"
          />
          {canManageOrgPlugins ? (
            <>
              <IconButton
                variant="ghost"
                size="sm"
                aria-label="Refresh plugin catalogs"
                title="Refresh plugin catalogs"
                disabled={refresh.isPending}
                onClick={() => refresh.mutate()}
              >
                <RefreshCw size={14} className={refresh.isPending ? 'animate-spin' : undefined} />
              </IconButton>
              <IconButton
                variant="ghost"
                size="sm"
                aria-label="Manage Git marketplaces"
                title="Manage Git marketplaces"
                onClick={() => setManagingSources(true)}
              >
                <Settings2 size={14} />
              </IconButton>
              <Button variant="primary" size="sm" onClick={() => setAddMode('install')}>
                <Plus size={14} />
                Add
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {catalog.isPending ? (
        <SkeletonRows count={5} />
      ) : catalogAuthExpired && workspace ? (
        <CloudSessionExpiredCard
          workspace={workspace}
          description="Sign in again to manage plugins and connections."
          onRetry={catalog.refetch}
        />
      ) : catalogError && !catalog.data ? (
        catalogError
      ) : (
        <div className="space-y-5">
          {catalogError}
          {index.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative">
                <select
                  aria-label="Plugin category"
                  value={activeCategory}
                  onChange={(event) => setCategory(event.target.value)}
                  className="h-8 appearance-none rounded-control border border-border bg-surface pl-2.5 pr-7 text-[12px] text-ink"
                >
                  <option value="">All categories</option>
                  {categories.map((label) => <option key={label}>{label}</option>)}
                </select>
                <ChevronDown aria-hidden size={13} className="pointer-events-none absolute right-2 top-2.5 text-ink-3" />
              </div>
              {total > 0 ? (
                <span className="text-[12px] tabular-nums text-ink-2" role="status">
                  {total} available
                </span>
              ) : null}
            </div>
          ) : null}
          {connectedPlugins.length === 0 && total === 0 ? (
            <p className="rounded-card bg-surface px-4 py-10 text-center text-[13px] text-ink-3" role="status">
              {query.trim() || activeCategory ? 'No plugins match your filters.' : 'No plugins available.'}
            </p>
          ) : null}
          {connectedPlugins.length > 0 ? (
            <section className="space-y-2">
              <h3 className="text-[13px] font-semibold text-ink">Connected</h3>
              <PeekList
                items={connectedPlugins.map(renderConnectedRow)}
                limit={query.trim() ? Infinity : CONNECTED_PREVIEW_LIMIT}
                className={PLUGIN_GRID}
              />
            </section>
          ) : null}

          <CatalogSections
            key={`${activeCategory}\n${query}`}
            top={header}
            groups={groups}
            total={total}
            renderPlugin={(plugin) => (
              <CatalogPluginRow
                key={plugin.id}
                plugin={plugin}
                busy={
                  (isCloudGitHub(plugin) && cloudGitHub.connecting) ||
                  (signIn.isConnecting && signIn.connectingPluginID === plugin.id) ||
                  (install.isPending && install.variables?.plugin_id === plugin.id) ||
                  (toggleEnabled.isPending && toggleEnabled.variables?.id === plugin.id)
                }
                onOpen={() => setSelectedID(plugin.id)}
                onAdd={canQuickAdd(plugin) ? () => quickAdd(plugin) : undefined}
              />
            )}
          />
        </div>
      )}

      <PluginDetailModal
        plugin={catalogAuthExpired ? null : selected}
        canManage={canManageOrgPlugins}
        canDisconnect={!isViewer}
        canToggleEnabled={isCloudActive && !isViewer}
        togglingEnabled={toggleEnabled.isPending && toggleEnabled.variables?.id === selected?.id}
        connecting={selectedIsCloudGitHub ? cloudGitHub.connecting : (signIn.isConnecting && signIn.connectingPluginID === selected?.id)}
        disconnectingAccountID={
          selectedIsCloudGitHub
            ? (cloudGitHub.disconnecting ? CLOUD_GITHUB_ACCOUNT_ID : undefined)
            : disconnectingAccountID
        }
        installing={install.isPending && install.variables?.plugin_id === selected?.id}
        updating={update.isPending && update.variables === selected?.id}
        removing={remove.isPending && remove.variables === selected?.id}
        extraContent={
          selectedIsCloudGitHub ? (
            <CloudGitHubPluginSection
              statusQuery={cloudGitHub.statusQuery}
              onInstallStarted={cloudGitHub.startInstallRefresh}
            />
          ) : undefined
        }
        onClose={() => setSelectedID(null)}
        onConnect={(plugin) => {
          if (isCloudGitHub(plugin)) {
            cloudGitHub.connect()
            return
          }
          if (!isViewer) signIn.start(plugin)
        }}
        onDisconnect={(accountID) => {
          if (selectedIsCloudGitHub) {
            cloudGitHub.disconnect()
            return
          }
          if (!isViewer) disconnect.mutate(accountID)
        }}
        onToggleEnabled={(plugin, enabled) => toggleEnabled.mutate({ id: plugin.id, enabled })}
        onInstall={installMarketplacePlugin}
        onUpdate={(plugin) => update.mutate(plugin.id)}
        onRemove={(plugin) => remove.mutate(plugin.id)}
      />

      {addMode ? (
        <AddPluginModal
          key={addMode}
          open
          initialMode={addMode}
          busy={install.isPending || addSource.isPending}
          onClose={() => setAddMode(null)}
          onInstall={(input) => install.mutate(input)}
          onAddSource={(input) => addSource.mutate(input)}
        />
      ) : null}

      {managingSources ? (
        <MarketplacesModal
          sources={sources}
          removingID={removeSource.isPending ? removeSource.variables : undefined}
          onClose={() => setManagingSources(false)}
          onAdd={() => {
            setManagingSources(false)
            setAddMode('marketplace')
          }}
          onRemove={(id) => removeSource.mutate(id)}
        />
      ) : null}

      <ConnectionQRModal {...signIn.qrModal} />
    </section>
  )
}

function ConnectedPluginRow({
  plugin,
  busy,
  onOpen,
  onAddAccount,
  onDisconnect,
  onRemove,
  onUpdate,
}: {
  plugin: Plugin
  busy: boolean
  onOpen: () => void
  onAddAccount?: () => void
  onDisconnect?: () => void
  onRemove?: () => void
  onUpdate?: () => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const multipleAccounts = (plugin.auth?.accounts?.length ?? 0) > 1
  const hasTopActions = Boolean(onUpdate || onAddAccount)
  const hasDestructive = Boolean(onDisconnect || onRemove || multipleAccounts)
  const hasMenuActions = hasTopActions || hasDestructive

  const run = (action: () => void) => {
    setMenuOpen(false)
    action()
  }

  return (
    <PluginRow plugin={plugin} subtitle={pluginSummary(plugin)} onOpen={onOpen}>
      {hasMenuActions ? (
        <Popover
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          placement="below"
          align="end"
          trigger={
            <IconButton
              variant="ghost"
              size="sm"
              aria-label={`${plugin.display_name} options`}
              aria-expanded={menuOpen}
              disabled={busy}
              onClick={() => setMenuOpen((open) => !open)}
            >
              {busy ? <Loader2 size={15} className="animate-spin" /> : <MoreHorizontal size={16} />}
            </IconButton>
          }
        >
          <div role="menu" className="flex flex-col gap-0.5">
            {onUpdate ? (
              <MenuRow role="menuitem" onClick={() => run(onUpdate)}>
                {plugin.source?.update_available ? 'Update plugin' : 'Check for updates'}
              </MenuRow>
            ) : null}
            {onAddAccount ? (
              <MenuRow role="menuitem" onClick={() => run(onAddAccount)}>
                Add account
              </MenuRow>
            ) : null}
            {hasTopActions && hasDestructive ? <div className="my-1 h-px bg-border/60" /> : null}
            {multipleAccounts ? (
              <MenuRow role="menuitem" onClick={() => run(onOpen)}>
                Manage accounts
              </MenuRow>
            ) : null}
            {onDisconnect ? (
              <MenuRow role="menuitem" onClick={() => run(onDisconnect)}>
                Disconnect
              </MenuRow>
            ) : null}
            {onRemove ? (
              <MenuRow role="menuitem" onClick={() => run(onRemove)}>
                Remove
              </MenuRow>
            ) : null}
          </div>
        </Popover>
      ) : null}
    </PluginRow>
  )
}

function CatalogSections({
  top,
  groups,
  total,
  renderPlugin,
}: {
  top: RefObject<HTMLElement | null>
  groups: CatalogGroup[]
  total: number
  renderPlugin: (plugin: Plugin) => ReactNode
}) {
  const [limit, setLimit] = useState(PLUGIN_BATCH)
  const end = useRef<HTMLDivElement>(null)
  const hasMore = limit < total

  useLayoutEffect(() => {
    top.current?.scrollIntoView({ block: 'nearest' })
  }, [top])

  useEffect(() => {
    const target = end.current
    if (!target || !hasMore) return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setLimit(limit + PLUGIN_BATCH)
    })
    observer.observe(target)
    return () => observer.disconnect()
  }, [hasMore, limit])

  return (
    <div className="relative flex flex-col gap-5">
      {revealedGroups(groups, limit).map((group) => (
        <section key={group.label} className="space-y-2">
          <h3 className="text-[13px] font-semibold text-ink">{group.label}</h3>
          <div className={PLUGIN_GRID}>{group.plugins.map(renderPlugin)}</div>
        </section>
      ))}
      {hasMore ? <div ref={end} aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-[50vh]" /> : null}
    </div>
  )
}

function CatalogPluginRow({
  plugin,
  busy,
  onOpen,
  onAdd,
}: {
  plugin: Plugin
  busy: boolean
  onOpen: () => void
  onAdd?: () => void
}) {
  const actionLabel = plugin.auth
    ? `Connect ${plugin.display_name}`
    : plugin.installed && !plugin.enabled
      ? `Enable ${plugin.display_name}`
      : `Install ${plugin.display_name}`
  return (
    <PluginRow plugin={plugin} subtitle={plugin.description} onOpen={onOpen}>
      {onAdd ? (
        <IconButton
          variant="ghost"
          size="sm"
          aria-label={actionLabel}
          title={actionLabel}
          disabled={busy}
          onClick={onAdd}
        >
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Plus size={16} />}
        </IconButton>
      ) : null}
    </PluginRow>
  )
}

function PluginRow({
  plugin,
  subtitle,
  onOpen,
  children,
}: {
  plugin: Plugin
  subtitle?: string
  onOpen: () => void
  children: ReactNode
}) {
  return (
    <div className="flex items-center gap-3 rounded-[10px] px-2 py-2.5 transition-colors hover:bg-surface">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3.5 text-left">
        <PluginAvatar plugin={plugin} size="md" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate text-[13.5px] font-medium text-ink">{plugin.display_name}</p>
            {plugin.source?.update_available ? (
              <span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                Update
              </span>
            ) : null}
          </div>
          {subtitle ? <p className="mt-0.5 truncate text-[12.5px] text-ink-2">{subtitle}</p> : null}
        </div>
      </button>
      {children}
    </div>
  )
}

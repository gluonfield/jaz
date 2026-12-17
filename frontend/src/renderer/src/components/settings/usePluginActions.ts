import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { useToast } from '@/components/ui/toast'
import { installPlugin, setPluginEnabled, type Plugin, type PluginInstallResult } from '@/lib/api/plugins'
import { useCloudSession, useIsCloudViewer } from '@/lib/cloudSession'
import { activeCloudWorkspace } from '@/lib/cloudWorkspaceDisplay'
import { keys } from '@/lib/query/keys'
import { pluginCanConnect, pluginNeedsConfig } from './pluginFormatting'
import { useCloudGitHubPlugin } from './useCloudGitHubPlugin'
import { usePluginSignIn } from './usePluginSignIn'

export function usePluginActions(select: (id: string | null) => void, onInstalled?: () => void, includeGitHub = true) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const cloud = useCloudSession()
  const isViewer = useIsCloudViewer()
  const workspace = activeCloudWorkspace(cloud)
  const isCloudActive = Boolean(workspace)
  const canManageOrgPlugins = !isCloudActive || (!isViewer && cloud.user?.role?.trim().toLowerCase() === 'admin')
  const signIn = usePluginSignIn({ onStartAccepted: () => select(null) })
  const catalog = signIn.catalog
  const cloudGitHub = useCloudGitHubPlugin(isCloudActive && includeGitHub, isViewer)

  const allPlugins = useMemo(() => {
    if (!cloudGitHub.plugin) return signIn.plugins
    if (signIn.plugins.some((plugin) => plugin.id === cloudGitHub.id)) return signIn.plugins
    return [cloudGitHub.plugin, ...signIn.plugins]
  }, [cloudGitHub.id, cloudGitHub.plugin, signIn.plugins])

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
    mutationFn: installPlugin,
    onSuccess: (result) => {
      reportInstall(result, 'Installed')
      onInstalled?.()
      const needsConfig = result.plugins.find(pluginNeedsConfig)
      if (needsConfig) select(needsConfig.id)
    },
    onError: (error: Error) => toast(`Couldn't install: ${error.message}`, 'danger'),
    onSettled: invalidateAll,
  })

  const toggleEnabled = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => setPluginEnabled(id, enabled),
    onSuccess: (updated) => toast(`${updated.enabled ? 'Enabled' : 'Disabled'} ${updated.display_name}`),
    onError: (error: Error) => toast(`Couldn't update plugin: ${error.message}`, 'danger'),
    onSettled: invalidateAll,
  })

  const installMarketplacePlugin = (plugin: Plugin) => {
    if (!canManageOrgPlugins || !plugin.source?.repository) return
    install.mutate({
      repository: plugin.source.repository,
      ref: plugin.source.ref,
      paths: plugin.source.path ? [plugin.source.path] : undefined,
      plugin_id: plugin.id,
      source_id: plugin.source.id,
    })
  }

  const quickAction = (plugin: Plugin) => {
    if (isViewer) return
    if (isCloudGitHub(plugin)) {
      if (cloudGitHub.canQuickConnect) return { run: cloudGitHub.connect, busy: cloudGitHub.connecting }
      return
    }
    if (plugin.auth) {
      if (pluginCanConnect(plugin)) return { run: () => signIn.start(plugin), busy: signIn.isConnecting && signIn.connectingPluginID === plugin.id }
      return
    }
    if (!plugin.installed) {
      if (canManageOrgPlugins && plugin.source?.repository) {
        return { run: () => installMarketplacePlugin(plugin), busy: install.isPending && install.variables?.plugin_id === plugin.id }
      }
      return
    }
    if (isCloudActive && !plugin.enabled) {
      return { run: () => toggleEnabled.mutate({ id: plugin.id, enabled: true }), busy: toggleEnabled.isPending && toggleEnabled.variables?.id === plugin.id }
    }
  }

  return {
    workspace, isViewer, isCloudActive, canManageOrgPlugins, catalog, allPlugins, signIn, cloudGitHub,
    isCloudGitHub, quickAction, install, installMarketplacePlugin, toggleEnabled, invalidateAll, reportInstall,
  }
}

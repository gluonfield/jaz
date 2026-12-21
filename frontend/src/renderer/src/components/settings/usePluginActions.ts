import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { useToast } from '@/components/ui/toast'
import { installPlugin, setPluginEnabled, type Plugin, type PluginInstallResult } from '@/lib/api/plugins'
import { useCloudSession, useIsCloudViewer } from '@/lib/cloudSession'
import { activeCloudWorkspace } from '@/lib/cloudWorkspaceDisplay'
import { MODEL_VIEWER_PLUGIN_ID, modelViewerPlugin, setModelViewerConnected, useModelViewerConnected } from '@/lib/modelViewer'
import { keys } from '@/lib/query/keys'
import { pluginActionLabel, pluginCanConnect, pluginConnected, pluginNeedsConfig } from './pluginFormatting'
import { useCloudGitHubPlugin } from './useCloudGitHubPlugin'
import { usePluginSignIn } from './usePluginSignIn'

export type PluginAction = {
  label: string
  busy: boolean
  run: () => void
}

export function usePluginActions({ select, onInstalled, requested }: {
  select: (id: string | null) => void
  onInstalled?: () => void
  requested?: string[]
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const cloud = useCloudSession()
  const isViewer = useIsCloudViewer()
  const workspace = activeCloudWorkspace(cloud)
  const isCloudActive = Boolean(workspace)
  const canManageOrgPlugins = !isCloudActive || (!isViewer && cloud.user?.role?.trim().toLowerCase() === 'admin')
  const signIn = usePluginSignIn({ onStartAccepted: () => select(null) })
  const cloudGitHub = useCloudGitHubPlugin(isCloudActive && (!requested || requested.includes('github')), isViewer)
  const modelViewer = useModelViewerConnected()

  const allPlugins = useMemo(() => {
    const github = cloudGitHub.plugin && !signIn.plugins.some((plugin) => plugin.id === cloudGitHub.id) ? [cloudGitHub.plugin] : []
    return [modelViewerPlugin(modelViewer), ...github, ...signIn.plugins]
  }, [cloudGitHub.id, cloudGitHub.plugin, modelViewer, signIn.plugins])

  const invalidateAll = () =>
    Promise.all([keys.plugins, keys.mcpServers, keys.mcpApps].map((queryKey) => queryClient.invalidateQueries({ queryKey })))

  const isCloudGitHub = (plugin: Pick<Plugin, 'id'> | null | undefined): boolean =>
    Boolean(isCloudActive && plugin?.id === cloudGitHub.id)

  const reportInstall = (result: PluginInstallResult, action: 'Connected' | 'Added' | 'Updated') => {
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
      reportInstall(result, result.plugins.every(pluginConnected) ? 'Connected' : 'Added')
      onInstalled?.()
      const needsConfig = result.plugins.find(pluginNeedsConfig)
      if (needsConfig) select(needsConfig.id)
    },
    onError: (error: Error) => toast(`Couldn't connect: ${error.message}`, 'danger'),
    onSettled: invalidateAll,
  })

  const toggleEnabled = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => setPluginEnabled(id, enabled),
    onSuccess: (updated) => toast(`${updated.enabled ? 'Enabled' : 'Disabled'} ${updated.display_name}`),
    onError: (error: Error) => toast(`Couldn't update plugin: ${error.message}`, 'danger'),
    onSettled: invalidateAll,
  })

  const quickAction = (plugin: Plugin): PluginAction | undefined => {
    // The 3D model viewer belongs to this device, so anyone may connect it, without the backend.
    if (plugin.id === MODEL_VIEWER_PLUGIN_ID) {
      return plugin.installed ? undefined : { label: 'Connect', busy: false, run: () => setModelViewerConnected(true) }
    }
    if (isViewer) return
    const { id, source } = plugin
    if (!plugin.installed && (!canManageOrgPlugins || plugin.origin !== 'marketplace')) return
    if (plugin.installed && !plugin.enabled) {
      const busy = toggleEnabled.isPending && toggleEnabled.variables?.id === id
      return {
        label: busy ? 'Enabling…' : 'Enable',
        busy,
        run: () => toggleEnabled.mutate({ id, enabled: true }),
      }
    }
    if (plugin.auth) {
      const github = isCloudGitHub(plugin)
      if (github ? !cloudGitHub.canQuickConnect : !pluginCanConnect(plugin)) return
      const busy = github ? cloudGitHub.connecting : signIn.isConnecting && signIn.connectingPluginID === id
      return { label: pluginActionLabel(plugin, busy), busy, run: github ? cloudGitHub.connect : () => signIn.start(plugin) }
    }
    if (plugin.installed || !source?.repository) return
    const busy = install.isPending && install.variables?.plugin_id === id
    return {
      label: pluginActionLabel(plugin, busy),
      busy,
      run: () => install.mutate({
        repository: source.repository,
        ref: source.ref,
        paths: source.path ? [source.path] : undefined,
        plugin_id: id,
        source_id: source.id,
      }, {
        // Cloud says whether a plugin needs a sign-in only once it is added.
        onSuccess: ({ plugins }) => plugins.forEach(signIn.start),
      }),
    }
  }

  // Disconnects a plugin as a whole, where that has no account to drop.
  const disconnectPlugin = (plugin: Plugin) =>
    plugin.id === MODEL_VIEWER_PLUGIN_ID && plugin.installed ? () => setModelViewerConnected(false) : undefined

  return {
    workspace, isViewer, canManageOrgPlugins, allPlugins, signIn, cloudGitHub,
    isCloudGitHub, quickAction, disconnectPlugin, install, toggleEnabled, invalidateAll, reportInstall,
  }
}

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { useToast } from '@/components/ui/toast'
import { installPlugin, savePluginConfig, setPluginEnabled, type Plugin, type PluginInstallInput, type PluginInstallResult } from '@/lib/api/plugins'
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
  configure?: (values: Record<string, string>) => Promise<void>
}

function offerVariables(plugin: Plugin) {
  return Boolean(plugin.config_variables?.length) && !pluginConnected(plugin)
}

function marketplaceInput({ id, installed, auth, source }: Plugin): PluginInstallInput | undefined {
  if (installed || auth || !source?.repository) return
  return {
    repository: source.repository,
    ref: source.ref,
    paths: source.path ? [source.path] : undefined,
    plugin_id: id,
    source_id: source.id,
  }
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
    onSuccess: (result, input) => {
      reportInstall(result, result.plugins.every(pluginConnected) ? 'Connected' : 'Added')
      onInstalled?.()
      // Some catalogs first reveal variables or sign-in when the plugin is added.
      const setup = result.plugins.find(pluginNeedsConfig) ?? result.plugins.find(offerVariables)
      if (setup) select(setup.id)
      else if (input.plugin_id) result.plugins.forEach(signIn.start)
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

  async function configure(plugin: Plugin, input: PluginInstallInput | undefined, values: Record<string, string>) {
    // Some marketplaces create the plugin before accepting per-user settings.
    let ready = plugin
    if (input) {
      const result = await installPlugin(input)
      const added = result.plugins.find((item) => item.id === plugin.id)
      if (!added) throw new Error(result.skipped?.[0]?.reason ?? 'Plugin unavailable')
      ready = added
    }
    if (Object.keys(values).length) ready = await savePluginConfig(plugin.id, values)
    if (pluginConnected(ready)) toast(`Connected ${ready.display_name}`)
    else if (pluginCanConnect(ready)) signIn.start(ready)
    else throw new Error(ready.auth?.reason || 'Check the required variables and try again.')
  }

  const quickAction = (plugin: Plugin): PluginAction | undefined => {
    // The 3D model viewer belongs to this device, so anyone may connect it, without the backend.
    if (plugin.id === MODEL_VIEWER_PLUGIN_ID) {
      return plugin.installed ? undefined : { label: 'Connect', busy: false, run: () => setModelViewerConnected(true) }
    }
    if (isViewer) return
    const { id } = plugin
    if (!plugin.installed && (!canManageOrgPlugins || plugin.origin !== 'marketplace')) return
    if (plugin.installed && !plugin.enabled) {
      const busy = toggleEnabled.isPending && toggleEnabled.variables?.id === id
      return {
        label: busy ? 'Enabling…' : 'Enable',
        busy,
        run: () => toggleEnabled.mutate({ id, enabled: true }),
      }
    }
    if (plugin.auth && isCloudGitHub(plugin)) {
      if (!cloudGitHub.canQuickConnect) return
      const busy = cloudGitHub.connecting
      return { label: pluginActionLabel(plugin, busy), busy, run: cloudGitHub.connect }
    }
    const input = marketplaceInput(plugin)
    const canConfigure = plugin.installed && pluginNeedsConfig(plugin)
    if (!input && !canConfigure && !pluginCanConnect(plugin)) return
    const busy = (signIn.isConnecting && signIn.connectingPluginID === id) ||
      (install.isPending && install.variables?.plugin_id === id)
    const label = pluginActionLabel(plugin, busy)
    if (offerVariables(plugin)) {
      return {
        label,
        busy,
        run: () => select(id),
        configure: (values) => configure(plugin, input, values),
      }
    }
    return { label, busy, run: input ? () => install.mutate(input) : () => signIn.start(plugin) }
  }

  // Disconnects a plugin as a whole, where that has no account to drop.
  const disconnectPlugin = (plugin: Plugin) =>
    plugin.id === MODEL_VIEWER_PLUGIN_ID && plugin.installed ? () => setModelViewerConnected(false) : undefined

  return {
    workspace, isViewer, canManageOrgPlugins, allPlugins, signIn, cloudGitHub,
    isCloudGitHub, quickAction, disconnectPlugin, install, toggleEnabled, invalidateAll, reportInstall,
  }
}

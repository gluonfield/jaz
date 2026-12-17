import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowUpRight, Check } from 'lucide-react'
import { ConnectionQRModal } from '@/components/settings/ConnectionQRModal'
import { PluginAvatar, PluginGlyph } from '@/components/settings/PluginVisuals'
import { accountsSummary, pluginActionLabel, pluginNeedsConfig } from '@/components/settings/pluginFormatting'
import { usePluginActions } from '@/components/settings/usePluginActions'
import { Button } from '@/components/ui/Button'
import { Skeleton } from '@/components/ui/Skeleton'
import { pluginSettingsSearch, type Plugin } from '@/lib/api/plugins'

function pluginStatus(plugin: Plugin, isViewer: boolean) {
  if (!plugin.installed) return isViewer ? 'View only' : 'Admin required'
  if (!plugin.enabled) return 'Disabled'
  if (plugin.auth?.connected) return 'Connected'
  if (pluginNeedsConfig(plugin)) return 'Setup required'
  if (!plugin.auth) return 'Installed'
  return isViewer ? 'View only' : 'Unavailable'
}

export function PluginSuggestions({ ids }: { ids: string }) {
  const navigate = useNavigate()
  const requested = ids.split(' ')
  const open = (id: string | null) => {
    if (id) void navigate({ to: '.', search: pluginSettingsSearch(id) })
  }
  const { catalog, allPlugins, quickAction, signIn, isViewer, cloudGitHub } = usePluginActions(open, undefined, requested.includes('github'))
  if (catalog.isPending || (cloudGitHub.plugin && cloudGitHub.statusQuery.isPending)) {
    return <Skeleton className="my-2 h-28 max-w-md rounded-card" />
  }
  if (catalog.isError) {
    return <Button variant="soft" size="sm" onClick={() => void catalog.refetch()}>Retry loading plugins</Button>
  }
  const more = allPlugins.filter((p) => p.icon.kind === 'asset' && !requested.includes(p.id)).slice(0, 4)
  return (
    <section aria-label="Suggested plugins" className="not-prose my-3 w-full max-w-md rounded-card border border-border bg-bg text-[13px] leading-5 text-ink">
      <div className="border-b border-border px-3.5 py-2.5 font-medium">Suggested plugins</div>
      <div className="px-3.5 pt-1.5">
        {requested.map((id) => {
          const plugin = allPlugins.find((p) => p.id === id)
          if (!plugin) return <div key={id} className="break-words py-2 text-ink-2">{id} is unavailable</div>
          const action = quickAction(plugin)
          const status = pluginStatus(plugin, isViewer)
          const label = plugin.auth ? pluginActionLabel(plugin, Boolean(action?.busy)) : plugin.installed ? 'Enable' : 'Install'
          return (
            <div key={id} className="flex items-center gap-2 py-1">
              <Link to="." search={pluginSettingsSearch(id)} title={plugin.description}
                className="flex min-h-10 min-w-0 flex-1 items-center gap-2.5 rounded-control text-ink hover:underline">
                <PluginAvatar plugin={plugin} size="sm" />
                <span className="min-w-0 truncate">
                  <span className="block truncate font-medium">{plugin.display_name}</span>
                  {plugin.auth?.connected && <span className="block truncate text-xs text-ink-2">{accountsSummary(plugin)}</span>}
                </span>
              </Link>
              {action ? (
                <Button variant="soft" size="sm" disabled={action.busy} onClick={action.run}>
                  {action.busy && !plugin.auth ? 'Adding…' : label}
                </Button>
              ) : (
                <span className="inline-flex items-center gap-1 text-xs text-ink-2">
                  {(status === 'Installed' || status === 'Connected') && <Check size={13} aria-hidden />}
                  {status}
                </span>
              )}
            </div>
          )
        })}
        <Link to="." search={(prev) => ({ ...prev, settings: 'plugins', plugin: undefined })}
          className="flex min-h-10 items-center gap-1.5 pb-1 text-[12.5px] text-ink-2 hover:text-ink">
          {more.length > 0 && <span className="mr-1 flex -space-x-1" aria-hidden>
            {more.map((p) => <span key={p.id} className="rounded-md bg-surface p-1 ring-1 ring-border">
              <PluginGlyph plugin={p} size={14} />
            </span>)}
          </span>}
          Browse more plugins <ArrowUpRight size={14} aria-hidden />
        </Link>
      </div>
      <ConnectionQRModal {...signIn.qrModal} />
    </section>
  )
}

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, ExternalLink, Loader2, Plug, Plus, QrCode, RefreshCw, Unplug } from 'lucide-react'
import { type FormEvent, type ReactNode, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Switch } from '@/components/ui/Switch'
import { useToast } from '@/components/ui/toast'
import { githubRepoWebUrl } from '@/lib/api/cloudGitHub'
import {
  savePluginConfig,
  type IntegrationConnectionAccount,
  type Plugin,
  type PluginConfigVariable,
} from '@/lib/api/plugins'
import { openExternal } from '@/lib/clientRuntime'
import { keys } from '@/lib/query/keys'
import {
  accountDetail,
  accountLabel,
  categoryLabel,
  pluginRemovable,
} from './pluginFormatting'
import type { PluginAction } from './usePluginActions'
import { PluginAvatar } from './PluginVisuals'

export function PluginDetailModal({
  plugin,
  canManage = true,
  canManageConnections,
  canToggleEnabled = false,
  togglingEnabled = false,
  action,
  disconnectLabel,
  onDisconnectPlugin,
  disconnectingAccountID,
  updating,
  removing,
  extraContent,
  onClose,
  onDisconnect,
  onToggleEnabled,
  onUpdate,
  onRemove,
}: {
  plugin: Plugin | null
  canManage?: boolean
  canManageConnections: boolean
  canToggleEnabled?: boolean
  togglingEnabled?: boolean
  action?: PluginAction
  disconnectLabel: string
  onDisconnectPlugin?: () => void
  disconnectingAccountID?: string
  updating: boolean
  removing: boolean
  extraContent?: ReactNode
  onClose: () => void
  onDisconnect: (accountID: string) => void
  onToggleEnabled?: (plugin: Plugin, enabled: boolean) => void
  onUpdate: (plugin: Plugin) => void
  onRemove: (plugin: Plugin) => void
}) {
  if (!plugin) return null

  const accounts = plugin.auth?.accounts ?? []
  const hasAccounts = accounts.length > 0
  const variables = canManageConnections && (plugin.installed || action?.configure) ? plugin.config_variables : undefined
  const hasPrompts = (plugin.suggested_prompts?.length ?? 0) > 0
  const hasSkills = (plugin.skills?.length ?? 0) > 0
  const hasTools = (plugin.tools?.length ?? 0) > 0
  const hasMCP = (plugin.mcp_servers?.length ?? 0) > 0
  const singleConnectedAccount =
    plugin.auth?.connected && !plugin.auth.multi_account && accounts.length === 1 ? accounts[0] : null
  const canRemove = canManage && pluginRemovable(plugin)

  return (
    <Modal open onClose={onClose} title={plugin.display_name} size="wide" chromeless>
      <div className="px-8 pb-7 pt-8">
        <div className="flex items-start justify-between gap-4">
          <PluginAvatar plugin={plugin} size="lg" />
          <div className="flex items-center gap-2">
            {canManage && !canToggleEnabled && plugin.installed && plugin.source ? (
              <Button variant="secondary" size="sm" disabled={updating || removing} onClick={() => onUpdate(plugin)}>
                <RefreshCw size={13} className={updating ? 'animate-spin' : undefined} />
                {updating ? 'Updating…' : plugin.source.update_available ? 'Update' : 'Check update'}
              </Button>
            ) : null}
            {canRemove ? (
              <Button variant="ghost" size="sm" disabled={removing || updating} onClick={() => onRemove(plugin)}>
                <Unplug size={13} />
                {disconnectLabel}
              </Button>
            ) : null}
          </div>
        </div>

        <div className="mt-5 flex items-start justify-between gap-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-2">
              <h2 className="truncate text-2xl font-semibold leading-tight text-ink">{plugin.display_name}</h2>
              {plugin.version ? (
                <span className="text-[12px] tabular-nums text-ink-3">v{plugin.version}</span>
              ) : null}
            </div>
            {plugin.description ? (
              <p className="mt-1.5 max-w-[58ch] text-[14px] leading-6 text-ink-2">{plugin.description}</p>
            ) : null}
            {plugin.auth?.reason ? (
              <p className="mt-1.5 max-w-[58ch] text-[13px] leading-5 text-ink-3">{plugin.auth.reason}</p>
            ) : null}
          </div>

          {action?.configure ? null : singleConnectedAccount && canManageConnections ? (
            <Button
              variant="secondary"
              size="lg"
              disabled={disconnectingAccountID === singleConnectedAccount.id}
              onClick={() => onDisconnect(singleConnectedAccount.id)}
              className="shrink-0"
            >
              {disconnectingAccountID === singleConnectedAccount.id ? <Loader2 size={14} className="animate-spin" /> : <Unplug size={14} />}
              {disconnectingAccountID === singleConnectedAccount.id ? 'Disconnecting…' : canRemove ? 'Disconnect account' : 'Disconnect'}
            </Button>
          ) : onDisconnectPlugin ? (
            <Button variant="secondary" size="lg" onClick={onDisconnectPlugin} className="shrink-0">
              <Unplug size={14} />
              Disconnect
            </Button>
          ) : canToggleEnabled && plugin.installed && !plugin.auth && onToggleEnabled ? (
            <div className="flex shrink-0 items-center gap-2 pt-1 text-[13px] text-ink-2">
              <Switch
                checked={plugin.enabled}
                disabled={togglingEnabled}
                aria-label={`Enable ${plugin.display_name}`}
                onChange={(next) => onToggleEnabled(plugin, next)}
              />
              <span>{plugin.enabled ? 'Enabled' : 'Disabled'}</span>
            </div>
          ) : action ? (
            <ActionButton plugin={plugin} action={action} />
          ) : null}
        </div>
      </div>

      <div className="space-y-8 px-8 pb-9">
        {hasAccounts ? (
          <AccountsSection
            accounts={accounts}
            canDisconnect={canManageConnections}
            disconnectingAccountID={disconnectingAccountID}
            onDisconnect={onDisconnect}
          />
        ) : null}
        {extraContent}
        {variables?.length ? <ConfigSection key={plugin.id} plugin={plugin} variables={variables} action={action} /> : null}
        {hasPrompts ? <SuggestedPromptsSection prompts={plugin.suggested_prompts!} /> : null}
        {hasSkills ? (
          <section className="space-y-2.5">
            <h3 className="text-[12px] font-medium uppercase tracking-wide text-ink-3">Skills</h3>
            <div className="divide-y divide-border/60 rounded-card bg-surface">
              {plugin.skills!.map((skill) => (
                <div key={skill.name} className="px-3.5 py-2.5">
                  <p className="font-mono text-[12.5px] font-medium text-ink">{skill.name}</p>
                  {skill.description ? <p className="mt-0.5 text-[12px] text-ink-2">{skill.description}</p> : null}
                </div>
              ))}
            </div>
          </section>
        ) : null}
        {hasMCP ? (
          <section className="space-y-2.5">
            <h3 className="text-[12px] font-medium uppercase tracking-wide text-ink-3">MCP servers</h3>
            <div className="flex flex-wrap gap-2">
              {plugin.mcp_servers!.map((srv) => (
                <span key={srv.name} className="inline-flex items-center gap-1.5 rounded-full bg-surface px-3 py-1 text-[12px] text-ink">
                  <Plug size={12} className="text-ink-3" />
                  {srv.name}
                  <span className="text-ink-3">({srv.transport})</span>
                </span>
              ))}
            </div>
          </section>
        ) : null}
        {hasTools ? (
          <section className="space-y-2.5">
            <h3 className="text-[12px] font-medium uppercase tracking-wide text-ink-3">Tools</h3>
            <div className="divide-y divide-border/60 rounded-card bg-surface">
              {plugin.tools!.map((tool) => (
                <div key={tool.name} className="px-3.5 py-2.5">
                  <p className="font-mono text-[12.5px] font-medium text-ink">{tool.name}</p>
                  {tool.description ? <p className="mt-0.5 text-[12px] text-ink-2">{tool.description}</p> : null}
                </div>
              ))}
            </div>
          </section>
        ) : null}
        {plugin.warnings?.length ? (
          <section className="space-y-1.5 rounded-card bg-surface px-3.5 py-3">
            <h3 className="text-[12px] font-medium text-ink-2">Warnings</h3>
            {plugin.warnings.map((warning) => (
              <p key={warning} className="text-[12px] text-ink-3">{warning}</p>
            ))}
          </section>
        ) : null}
        <InformationSection plugin={plugin} />
      </div>
    </Modal>
  )
}

function ActionButton({ plugin, action }: { plugin: Plugin; action: PluginAction }) {
  let Icon = plugin.auth?.kind === 'session' ? QrCode : Plug
  if (plugin.auth?.connected) Icon = Plus
  if (action.busy) Icon = Loader2
  return (
    <Button variant="primary" size="lg" disabled={action.busy} onClick={action.run} className="shrink-0">
      <Icon size={14} className={action.busy ? 'animate-spin' : undefined} />
      {action.label}
    </Button>
  )
}

function AccountsSection({
  accounts,
  canDisconnect = true,
  disconnectingAccountID,
  onDisconnect,
}: {
  accounts: IntegrationConnectionAccount[]
  canDisconnect?: boolean
  disconnectingAccountID?: string
  onDisconnect: (accountID: string) => void
}) {
  return (
    <section className="space-y-2.5">
      <h3 className="text-[12px] font-medium uppercase tracking-wide text-ink-3">Connected accounts</h3>
      <div className="divide-y divide-border/60 rounded-card bg-surface">
        {accounts.map((account) => {
          const detail = accountDetail(account)
          return (
            <div key={account.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-[13px] font-medium text-ink">{accountLabel(account)}</p>
                {detail ? <p className="truncate text-[12px] text-ink-3">{detail}</p> : null}
              </div>
              {canDisconnect ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disconnectingAccountID === account.id}
                  onClick={() => onDisconnect(account.id)}
                >
                  {disconnectingAccountID === account.id ? 'Disconnecting…' : 'Disconnect'}
                </Button>
              ) : null}
            </div>
          )
        })}
      </div>
    </section>
  )
}

function ConfigSection({ plugin, variables, action }: { plugin: Plugin; variables: PluginConfigVariable[]; action?: PluginAction }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [draft, setDraft] = useState<Record<string, string>>({})
  const values = Object.fromEntries(Object.entries(draft).filter(([, value]) => value.trim()))
  const connect = action?.configure
  const save = useMutation({
    mutationFn: async () => {
      if (connect) await connect(values)
      else await savePluginConfig(plugin.id, values)
    },
    onSuccess: () => {
      setDraft({})
      if (!connect) toast(`Saved ${plugin.display_name} settings`)
    },
    onSettled: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: keys.plugins }),
      queryClient.invalidateQueries({ queryKey: keys.mcpServers }),
    ]),
  })
  const busy = save.isPending || action?.busy
  const label = connect ? 'Connect' : 'Save configuration'
  const progress = connect ? 'Connecting…' : 'Saving…'
  const disabled = busy || (!connect && !Object.keys(values).length)
  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (!disabled) save.mutate()
  }

  return (
    <form className="space-y-3" onSubmit={onSubmit}>
      <h3 className="text-[12px] font-medium uppercase tracking-wide text-ink-3">Variables</h3>
      <div className="space-y-3.5 rounded-card bg-surface p-3.5">
        {variables.map((variable) => {
          const configured = plugin.config_set?.[variable.name] === true
          const required = variable.required && !configured
          return (
            <label key={variable.name} className="flex flex-col gap-1.5 text-[12px] text-ink-2">
              <span className="flex flex-wrap items-center gap-x-2 font-medium text-ink">
                <span className="font-mono [overflow-wrap:anywhere]">{variable.name}</span>
                {configured ? <span className="text-ok">Configured</span> : (
                  <span className="font-normal text-ink-2">{required ? 'Required' : 'Optional'}</span>
                )}
              </span>
              {variable.description ? <span>{variable.description}</span> : null}
              <Input
                name={variable.name}
                type={variable.secret ? 'password' : 'text'}
                required={required}
                pattern={required ? '.*\\S.*' : undefined}
                disabled={busy}
                value={Object.hasOwn(draft, variable.name) ? draft[variable.name] : ''}
                placeholder={configured ? 'Leave blank to keep saved value' : `Enter ${variable.name}`}
                autoComplete="off"
                onChange={(event) => setDraft({ ...draft, [variable.name]: event.target.value })}
              />
            </label>
          )
        })}
      </div>
      {save.error ? <p role="alert" className="text-[13px] text-danger">{save.error.message}</p> : null}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" disabled={disabled}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : connect ? <Plug size={14} /> : null}
          {busy ? progress : label}
        </Button>
      </div>
    </form>
  )
}

function SuggestedPromptsSection({ prompts }: { prompts: string[] }) {
  const [copied, setCopied] = useState<string | null>(null)
  const copy = (prompt: string) => {
    void navigator.clipboard?.writeText(prompt)
    setCopied(prompt)
    window.setTimeout(() => setCopied((current) => (current === prompt ? null : current)), 1500)
  }

  return (
    <section className="space-y-2.5">
      <h3 className="text-[12px] font-medium uppercase tracking-wide text-ink-3">Try asking</h3>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {prompts.map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => copy(prompt)}
            className="flex items-start justify-between gap-2 rounded-card bg-surface px-3.5 py-2.5 text-left text-[13px] text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
          >
            <span className="line-clamp-2">{prompt}</span>
            {copied === prompt ? <Check size={13} className="mt-0.5 shrink-0 text-ok" /> : <Copy size={13} className="mt-0.5 shrink-0 text-ink-3" />}
          </button>
        ))}
      </div>
    </section>
  )
}

function webURL(value?: string): URL | undefined {
  const url = value && URL.parse(value)
  if (url && (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) {
    return url
  }
}

function repositoryHref(value?: string): string | undefined {
  if (!value) return
  const url = webURL(githubRepoWebUrl(value) || value
    .replace(/^git\+(?=https?:)/i, '')
    .replace(/^(?:git@github\.com:|ssh:\/\/git@github\.com\/)/i, 'https://github.com/'))
  if (url?.host === 'github.com' && /^\/[^/]+\/[^/]+\/?$/.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/$/, '').replace(/\.git$/i, '').toLowerCase()
  }
  return url?.href
}

function pluginSourceDetail(plugin: Plugin, homepage?: string): { value: string; href?: string } {
  if (plugin.origin === 'builtin') return { value: 'Built-in' }
  const install = plugin.source
  const installedFrom = repositoryHref(install?.repository)
  const upstream = repositoryHref(plugin.repository)
  const href = (upstream !== installedFrom ? upstream : undefined) || homepage || installedFrom
  const value = href?.replace(/^https?:\/\//, '') || install?.repository || plugin.origin
  if (!install || href !== installedFrom) return { value, href }
  const ref = install.ref ? `@${install.ref}` : ''
  const commit = install.commit ? ` (${install.commit.slice(0, 8)})` : ''
  return { value: `${value}${ref}${commit}`, href }
}

function InformationSection({ plugin }: { plugin: Plugin }) {
  const homepage = webURL(plugin.homepage)?.href
  const source = pluginSourceDetail(plugin, homepage)
  const rows: { label: string; value: string; href?: string }[] = []
  if (plugin.author) rows.push({ label: 'Author', value: plugin.author, href: webURL(plugin.author_url)?.href })
  if (plugin.category) rows.push({ label: 'Category', value: categoryLabel(plugin.category) })
  rows.push({ label: 'Source', ...source })
  if (homepage && homepage !== source.href) rows.push({ label: 'Homepage', value: homepage, href: homepage })

  return (
    <section className="space-y-2.5">
      <h3 className="text-[12px] font-medium uppercase tracking-wide text-ink-3">Details</h3>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2.5 rounded-card bg-surface px-4 py-3 text-[12.5px]">
        {rows.map((row) => (
          <div key={row.label} className="min-w-0">
            <dt className="text-ink-3">{row.label}</dt>
            <dd className="mt-0.5 text-ink [overflow-wrap:anywhere]">
              {row.href ? (
                <a
                  href={row.href}
                  target="_blank"
                  rel="noreferrer"
                  title={row.href}
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                    event.preventDefault()
                    openExternal(event.currentTarget.href)
                  }}
                  className="link-line inline-flex max-w-full items-baseline gap-1 text-ink"
                >
                  <span>{row.value}</span>
                  <ExternalLink aria-hidden size={11} className="shrink-0 text-ink-3" />
                </a>
              ) : (
                row.value
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

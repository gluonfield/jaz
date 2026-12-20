import type { IntegrationConnectionAccount, Plugin } from '@/lib/api/plugins'

export function pluginCanConnect(plugin: Plugin): boolean {
  const auth = plugin.auth
  if (!auth) return false
  if (auth.status === 'local_sign_in_required' || auth.status === 'unavailable') return false
  if (auth.connected && !auth.multi_account) return false
  return auth.kind === 'oauth' || auth.kind === 'session' || auth.kind === 'mcp_oauth' || auth.kind === 'mcp_connection'
}

// A plugin that is only a remote sign-in goes with its last account.
export function pluginRemovable(plugin: Plugin): boolean {
  return plugin.installed && plugin.origin !== 'builtin' &&
    (!plugin.auth || Boolean(plugin.skills?.length || plugin.views?.length))
}

export function pluginNeedsConfig(plugin: Plugin): boolean {
  return plugin.config_variables?.some((variable) => variable.required && !plugin.config_set?.[variable.name]) ?? false
}

// Ready to use: an account is linked, or there is none to link and nothing left to set up.
export function pluginConnected(plugin: Plugin): boolean {
  return plugin.auth?.connected ??
    (plugin.installed && plugin.enabled && plugin.origin !== 'builtin' && !pluginNeedsConfig(plugin))
}

export function pluginActionLabel(plugin: Plugin, connecting: boolean): string {
  if (connecting) return 'Connecting…'
  return plugin.auth?.connected ? 'Add account' : 'Connect'
}

export function accountAddress(account: IntegrationConnectionAccount): string {
  return account.account_id || account.account_name || account.alias || account.id
}

export function accountLabel(account: IntegrationConnectionAccount): string {
  const parts = [account.alias, account.account_name, account.account_id].filter(Boolean)
  const unique = Array.from(new Set(parts))
  return unique[0] ?? account.id
}

export function accountDetail(account: IntegrationConnectionAccount): string {
  const label = accountLabel(account)
  const secondary = [account.account_id, account.account_name].find((value) => value && value !== label)
  return secondary ?? ''
}

export function accountsSummary(plugin: Plugin): string {
  const accounts = plugin.auth?.accounts ?? []
  if (accounts.length === 0) return ''
  return accounts.map(accountLabel).filter(Boolean).join(', ')
}

export function pluginSummary(plugin: Plugin): string {
  const parts: string[] = []
  const accounts = plugin.auth?.accounts ?? []
  if (accounts.length > 1) {
    parts.push(`${accounts.length} accounts`)
  } else if (accounts.length === 1) {
    const address = accountAddress(accounts[0])
    if (address && !/^https?:\/\//i.test(address)) {
      parts.push(address)
    }
  }
  const skillCount = plugin.skills?.length ?? 0
  if (skillCount > 0) {
    parts.push(`${skillCount} ${skillCount === 1 ? 'skill' : 'skills'}`)
  }
  const viewCount = plugin.views?.length ?? 0
  if (viewCount > 0) {
    parts.push(`${viewCount} ${viewCount === 1 ? 'view' : 'views'}`)
  }
  if (parts.length > 0) return parts.join(' · ')
  if (accounts.length > 0) return 'Connected'
  return plugin.description || ''
}

export function titleCase(value: string): string {
  return value
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

export function categoryLabel(category?: string): string {
  if (!category) return 'Other'
  if (category === 'ai' || category === 'crm') return category.toUpperCase()
  return titleCase(category)
}

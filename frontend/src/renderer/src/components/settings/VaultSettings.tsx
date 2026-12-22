import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CreditCard, KeyRound, LockKeyhole, Plus, Trash2, UserRound } from 'lucide-react'
import { useMemo, useState } from 'react'
import { SettingsHeader } from '@/components/settings/SettingsCard'
import { VaultItemModal } from '@/components/settings/VaultItemModal'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { IconButton } from '@/components/ui/IconButton'
import { SearchField } from '@/components/ui/SearchField'
import { Segmented } from '@/components/ui/Segmented'
import { Skeleton } from '@/components/ui/Skeleton'
import { useToast } from '@/components/ui/toast'
import { PaymentCardFace } from '@/components/vault/PaymentCardFace'
import {
  createVaultItem,
  deleteVaultItem,
  updateVaultItem,
  vaultItemsQuery,
  type VaultItem,
  type VaultItemInput,
  type VaultKind,
} from '@/lib/api/vault'
import { useCloudSession } from '@/lib/cloudSession'
import { activeCloudWorkspace } from '@/lib/cloudWorkspaceDisplay'
import { keys } from '@/lib/query/keys'

type FilterKind = 'all' | VaultItem['kind']

const FILTERS: { value: FilterKind; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'login', label: 'Logins' },
  { value: 'card', label: 'Cards' },
  { value: 'identity', label: 'Identities' },
  { value: 'secret', label: 'Secrets' },
]

const KIND_ICON = { login: KeyRound, card: CreditCard, identity: UserRound, secret: LockKeyhole }

function itemSubtitle(item: VaultItem): string {
  if (item.kind === 'login') {
    return [item.origins?.[0]?.replace(/^https:\/\//, ''), item.username, item.has_totp ? '2FA' : ''].filter(Boolean).join(' · ')
  }
  if (item.kind === 'secret') return item.secret_key === item.label ? '' : item.secret_key ?? ''
  return [item.email, item.city_country].filter(Boolean).join(' · ')
}

function ApprovedSites({ item, workspaceID }: { item: VaultItem; workspaceID?: string }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const revoke = useMutation({
    mutationFn: (origin: string) => updateVaultItem(item.id, {
      replace_origins: true,
      origins: item.origins?.filter((site) => site !== origin),
    }, workspaceID),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.vaultRoot }),
    onError: (err: Error) => toast(`Couldn't revoke site: ${err.message}`, 'danger'),
  })

  return (
    <div className="relative mt-2 text-[12px]">
      <p className="text-ink-3">Approved sites</p>
      {item.origins?.map((origin) => (
        <div key={origin} className="flex items-center justify-between gap-2">
          <span className="min-w-0 text-ink-2 [overflow-wrap:anywhere]">{origin}</span>
          <Button
            size="sm"
            variant="danger"
            aria-label={`Revoke ${origin} for ${item.label}`}
            disabled={revoke.isPending}
            onClick={() => revoke.mutate(origin)}
          >
            Revoke
          </Button>
        </div>
      ))}
    </div>
  )
}

export function VaultSettings() {
  const queryClient = useQueryClient()
  const toast = useToast()
  const cloud = useCloudSession()
  const workspaceID = activeCloudWorkspace(cloud)?.id
  const itemsQuery = useQuery({ ...vaultItemsQuery('', '', workspaceID), staleTime: 0 })

  const [filter, setFilter] = useState<FilterKind>('all')
  const [search, setSearch] = useState('')
  // The item being edited, or 'new' while adding one.
  const [editing, setEditing] = useState<VaultItem | 'new' | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  const invalidate = () => queryClient.invalidateQueries({ queryKey: keys.vaultRoot })

  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const save = async (input: VaultItemInput & { kind: VaultKind }) => {
    if (!editing || saving) return
    setSaving(true)
    setSaveError('')
    try {
      if (editing === 'new') await createVaultItem(input, workspaceID)
      else await updateVaultItem(editing.id, input, workspaceID)
      void invalidate()
      setEditing(null)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Could not save Vault entry.')
    } finally {
      setSaving(false)
    }
  }
  const edit = (target: VaultItem | 'new') => {
    setSaveError('')
    setEditing(target)
  }

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteVaultItem(id, workspaceID),
    onSuccess: () => {
      void invalidate()
      setConfirmDeleteId(null)
    },
    onError: (err: Error) => toast(`Couldn't delete item: ${err.message}`, 'danger'),
  })

  const filtered = useMemo(() => {
    const items = itemsQuery.data ?? []
    const needle = search.trim().toLowerCase()
    return items.filter((item) => {
      if (filter !== 'all' && item.kind !== filter) return false
      if (!needle) return true
      const haystack = [
        item.label,
        item.secret_key,
        ...(item.origins ?? []),
        item.username,
        item.card_brand,
        item.card_last4,
        item.cardholder_name,
        item.email,
        item.city_country,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return haystack.includes(needle)
    })
  }, [itemsQuery.data, filter, search])

  return (
    <section>
      <SettingsHeader title="Vault">
        <Button variant="primary" disabled={!itemsQuery.isSuccess} onClick={() => edit('new')}>
          <Plus size={14} aria-hidden />
          Add
        </Button>
      </SettingsHeader>

      {itemsQuery.isPending ? (
        <Skeleton className="mt-4 h-36" />
      ) : itemsQuery.isError ? (
        <EmptyState title="Couldn't load personal Vault">{itemsQuery.error.message}</EmptyState>
      ) : itemsQuery.data.length === 0 ? (
        <EmptyState title="Nothing saved yet">Agents fill in what you save here without seeing it.</EmptyState>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <Segmented value={filter} options={cloud.active ? FILTERS : FILTERS.filter(({ value }) => value !== 'secret')} onChange={setFilter} layoutId="vault-filter" />
            <SearchField value={search} onChange={setSearch} placeholder="Search…" className="h-8 sm:w-[220px]" />
          </div>
          {filtered.length === 0 ? (
            <EmptyState title="No matches" />
          ) : (
            <ul className="mt-3">
              {filtered.map((item) => {
                const Icon = KIND_ICON[item.kind]
                const subtitle = itemSubtitle(item)
                const confirming = confirmDeleteId === item.id
                return (
                  <li
                    key={item.id}
                    className="group/row relative flex items-center gap-3 rounded-control px-2.5 py-2 transition-colors duration-150 hover:bg-list-hover"
                  >
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
                      {item.kind === 'card' ? (
                        <PaymentCardFace card={item} className="max-w-[13rem]" />
                      ) : (
                        <Icon className="size-4 shrink-0 text-ink-3" aria-hidden />
                      )}
                      <div className="min-w-0 flex-[1_1_13rem]">
                        <button
                          type="button"
                          onClick={() => edit(item)}
                          className="block w-full cursor-pointer text-left after:absolute after:inset-0"
                        >
                          <span className="block truncate text-[13.5px] font-medium text-ink">{item.label}</span>
                          {subtitle ? <span className="block truncate text-[12px] text-ink-2">{subtitle}</span> : null}
                        </button>
                        {item.kind === 'card' && item.origins?.length ? (
                          <ApprovedSites item={item} workspaceID={workspaceID} />
                        ) : null}
                      </div>
                    </div>
                    <div className="relative flex shrink-0 items-center gap-1">
                      {confirming ? (
                        <>
                          <Button size="sm" onClick={() => setConfirmDeleteId(null)}>
                            Cancel
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={deleteMutation.isPending}
                            onClick={() => deleteMutation.mutate(item.id)}
                          >
                            Delete
                          </Button>
                        </>
                      ) : (
                        <IconButton
                          size="sm"
                          variant="danger"
                          aria-label={`Delete ${item.label}`}
                          onClick={() => setConfirmDeleteId(item.id)}
                          className="opacity-0 transition-opacity duration-150 group-hover/row:opacity-100 focus-visible:opacity-100"
                        >
                          <Trash2 size={14} />
                        </IconButton>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}

      {editing && itemsQuery.isSuccess ? (
        <VaultItemModal
          item={editing === 'new' ? null : editing}
          initialKind={filter === 'all' ? 'login' : filter}
          allowSecrets={cloud.active}
          saving={saving}
          error={saveError}
          onClose={() => setEditing(null)}
          onSubmit={(input) => void save(input)}
        />
      ) : null}
    </section>
  )
}

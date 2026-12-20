import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { SettingsCard, SettingsHeader, SettingsRow } from '@/components/settings/SettingsCard'
import { Button } from '@/components/ui/Button'
import { get, post } from '@/lib/api/client'
import { formatBytes } from '@/lib/format/bytes'

type Inventory = {
  free_bytes: number
  floor_bytes: number
  items: { kind: string; path: string; bytes: number; reason?: string; token?: string }[]
}

const endpoint = '/v1/local/storage'
const size = (n: number) => n < 2 ** 30 ? formatBytes(n) : `${(n / 2 ** 30).toFixed(1)} GiB`

export function StorageSettings() {
  const [selected, select] = useState<string>()
  const inventory = useQuery({
    queryKey: ['local-storage'],
    queryFn: ({ signal }) => get<Inventory>(endpoint, { signal, scope: 'session' }),
    refetchOnWindowFocus: false,
    retry: false,
    gcTime: 0,
  })
  const reclaim = useMutation({
    mutationFn: (token: string) => post(endpoint, { token }, undefined, 'session'),
    onSettled: async () => {
      select(undefined)
      await inventory.refetch()
    },
  })
  const busy = inventory.isFetching || reclaim.isPending
  const data = inventory.data
  const error = inventory.error ?? reclaim.error

  return (
    <section className="space-y-4">
      <SettingsHeader title="Storage" description="Worktree sizes include their runs and dependencies.">
        <Button size="sm" variant="soft" disabled={busy} onClick={() => {
          select(undefined)
          reclaim.reset()
          void inventory.refetch()
        }}>
          {inventory.isFetching ? 'Scanning…' : 'Refresh'}
        </Button>
      </SettingsHeader>
      {error && <p role="alert" className="text-sm text-danger">{error.message}</p>}
      {data && (
        <>
          <p className="text-sm text-ink">
            {size(data.free_bytes)} free · {size(data.floor_bytes)} required for new build jobs
          </p>
          <SettingsCard className="[overflow-wrap:anywhere]">
            {data.items.map(({ kind, path, bytes, reason, token }) => (
              <SettingsRow key={path} title={`${kind} · ${size(bytes)}`} description={path}>
                {!token ? <span className="text-xs text-ink-3">{reason}</span> : selected === token ? (
                  <div className="space-y-2 text-right">
                    <p className="text-xs text-danger">Permanently delete this folder and everything inside it?</p>
                    <Button size="sm" disabled={busy} onClick={() => select(undefined)}>Cancel</Button>
                    <Button size="sm" variant="danger" disabled={busy} onClick={() => reclaim.mutate(token)}>
                      Delete permanently
                    </Button>
                  </div>
                ) : (
                  <Button size="sm" variant="soft" disabled={busy} onClick={() => select(token)}>Review</Button>
                )}
              </SettingsRow>
            ))}
          </SettingsCard>
        </>
      )}
    </section>
  )
}

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/toast'
import { allowMachineAccess, machineBridgeQueryKey, machineFolderQuery, type MachineBridgeStatus, type MachinePermission } from '@/lib/api/machineBridge'
import { keys } from '@/lib/query/keys'

function PermissionButton({ permission, label }: { permission: MachinePermission; label: string }) {
  const client = useQueryClient()
  const toast = useToast()
  const save = useMutation({
    mutationFn: allowMachineAccess,
    onSuccess: async (status) => {
      client.setQueryData(machineBridgeQueryKey, status)
      await Promise.all([
        client.invalidateQueries({ queryKey: machineBridgeQueryKey }),
        client.invalidateQueries({ queryKey: keys.cloudMachines }),
      ])
    },
    onError: (error) => toast(error.message, 'danger'),
  })
  return (
    <Button
      variant="soft"
      className="relative after:absolute after:-inset-y-1 after:inset-x-0"
      disabled={save.isPending}
      onClick={() => save.mutate(permission)}
    >
      {save.isPending ? 'Saving…' : label}
    </Button>
  )
}

function notice(message: React.ReactNode, action?: React.ReactNode) {
  return {
    notice: (
      <div role="status" className="flex min-h-10 cursor-default items-center gap-3 pl-2 text-[13px] leading-5 text-ink-2">
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{message}</span>
        {action}
      </div>
    ),
  }
}

export function useMachineAccess(
  bridge: UseQueryResult<MachineBridgeStatus> | undefined,
  directory: string | undefined,
): { grantId?: string; notice?: React.ReactNode } {
  const data = bridge?.data
  const access = useQuery({
    ...machineFolderQuery(directory ?? '', data?.config.grants ?? []),
    enabled: Boolean(directory && data?.connected),
  })
  if (!bridge) return {}
  if (bridge.isError) return notice('Couldn’t reach this machine. Check Connected machines.')
  if (!data || directory === undefined) return notice('Checking folder access…')
  const { config } = data
  if (!config.enabled) return notice('Sharing is paused. Turn it on in Connected machines.')
  if (!data.connected || !data.device_id) {
    return notice(data.last_error ? 'This machine is offline. Check Connected machines.' : 'Connecting to this machine…')
  }
  let grant = config.grants.length === 1 ? config.grants[0] : undefined
  if (directory) {
    if (access.isPending) return notice('Checking folder access…')
    const folder = access.data
    if (access.isError || !folder?.path) return notice('Couldn’t verify the folder. Check its path in the project.')
    if (!folder.grant_id) {
      return notice(
        <>Let Cloud read and write in <bdi className="whitespace-break-spaces text-ink">{folder.path}</bdi>?</>,
        <PermissionButton permission={{ directory: folder.path }} label="Allow folder" />,
      )
    }
    grant = config.grants.find((item) => item.id === folder.grant_id)
  }
  if (!grant) return notice('Choose a project with a folder on this machine.')
  if (grant.mode === 'ro') return notice('This folder is read-only. Change its access in Connected machines.')
  if (!config.allow_exec) {
    return notice(
      'Let Cloud run commands in all writable shared folders on this machine?',
      <PermissionButton permission={{ allow_exec: true }} label="Allow commands" />,
    )
  }
  return { grantId: grant.id }
}

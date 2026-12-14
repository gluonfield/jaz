import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/toast'
import { allowMachineAccess, machineBridgeQueryKey, machineFolderQuery, type MachineBridgeStatus, type MachinePermission } from '@/lib/api/machineBridge'
import { keys } from '@/lib/query/keys'

type MachineAccess =
  | { notice: React.ReactElement; execution?: never }
  | { notice?: never; execution: { device_grant_id: string; device_cwd?: string } }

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
): MachineAccess | undefined {
  const data = bridge?.data
  const access = useQuery({
    ...machineFolderQuery(directory ?? '', data?.last_connected_at),
    enabled: directory !== undefined && Boolean(data?.connected),
  })
  if (!bridge) return
  if (bridge.isError) return notice('Couldn’t reach this machine. Check Connected machines.')
  if (!data) return notice('Checking folder access…')
  if (!data.config.enabled) return notice('Sharing is paused. Turn it on in Connected machines.')
  if (!data.connected || !data.device_id) {
    return notice(data.last_error ? 'This machine is offline. Check Connected machines.' : 'Connecting to this machine…')
  }
  if (directory === undefined) return notice('Choose an available project on this machine.')
  if (access.isPending) return notice('Checking folder access…')
  const folder = access.data
  if (access.isError || !folder) {
    return notice(data.missing_folders?.length
      ? `Check or remove missing folders in Connected machines: ${data.missing_folders.join(', ')}`
      : 'Couldn’t verify the folder. Check its path in the project.')
  }
  if (!folder.path) return notice('Choose a project with a folder on this machine.')
  if (!folder.grant_id) {
    return notice(
      <>Let Cloud read and write in <bdi className="whitespace-break-spaces text-ink">{folder.path}</bdi>?</>,
      <PermissionButton permission={{ directory: folder.path }} label="Allow folder" />,
    )
  }
  if (folder.mode !== 'rw' && folder.mode !== 'rwd') return notice('This folder is read-only. Change its access in Connected machines.')
  if (!data.config.allow_exec) {
    return notice(
      'Let Cloud run commands in all writable shared folders on this machine?',
      <PermissionButton permission={{ allow_exec: true }} label="Allow commands" />,
    )
  }
  return { execution: { device_grant_id: folder.grant_id, device_cwd: directory ? folder.path : undefined } }
}

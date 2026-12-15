import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/toast'
import {
  machineBridgeQuery,
  machineFolderQuery,
  updateMachineBridge,
  type MachineBridgeScope,
  type MachineBridgeStatus,
  type MachinePermission,
} from '@/lib/api/machineBridge'
import { keys } from '@/lib/query/keys'

type MachineAccess =
  | { notice: React.ReactElement; execution?: never }
  | { notice?: never; execution: { executor_target: string; device_grant_id: string; device_cwd?: string } }

function PermissionButton({ scope, permission, label }: {
  scope: MachineBridgeScope
  permission: MachinePermission
  label: string
}) {
  const client = useQueryClient()
  const toast = useToast()
  const save = useMutation({
    mutationFn: () => updateMachineBridge(scope.workspaceID, 'PATCH', permission),
    onSuccess: async (status) => {
      const { queryKey } = machineBridgeQuery(scope)
      client.setQueryData(queryKey, status)
      await Promise.all([
        client.invalidateQueries({ queryKey }),
        client.invalidateQueries({ queryKey: [...keys.cloudMachines, scope.account] }),
      ])
    },
    onError: (error) => toast(error.message, 'danger'),
  })
  return (
    <Button
      variant="soft"
      className="relative after:absolute after:-inset-y-1 after:inset-x-0"
      disabled={save.isPending}
      onClick={() => save.mutate()}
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
  scope: MachineBridgeScope,
  bridge: UseQueryResult<MachineBridgeStatus> | undefined,
  directory: string | undefined,
): MachineAccess | undefined {
  const data = bridge?.data
  const access = useQuery({
    ...machineFolderQuery(scope, directory ?? '', data?.last_connected_at),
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
    return notice('Couldn’t verify this folder. Check the project path and shared folders in Connected machines.')
  }
  if (!folder.path) return notice('Choose a project with a folder on this machine.')
  if (!folder.grant_id) {
    return notice(
      <>Let Cloud read and write in <bdi className="whitespace-break-spaces text-ink">{folder.path}</bdi>?</>,
      <PermissionButton key={scope.account} scope={scope} permission={{ directory: folder.path }} label="Allow folder" />,
    )
  }
  if (folder.mode !== 'rw' && folder.mode !== 'rwd') return notice('This folder is read-only. Change its access in Connected machines.')
  if (!data.config.allow_exec) {
    return notice(
      'Let Cloud run commands in all writable shared folders on this machine?',
      <PermissionButton key={scope.account} scope={scope} permission={{ allow_exec: true }} label="Allow commands" />,
    )
  }
  return {
    execution: {
      executor_target: `device:${data.device_id}`,
      device_grant_id: folder.grant_id,
      device_cwd: directory ? folder.path : undefined,
    },
  }
}

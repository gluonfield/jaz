import { useMutation, useQuery, type UseQueryResult } from '@tanstack/react-query'
import { FolderOpen } from 'lucide-react'
import { useState, type ReactElement, type ReactNode } from 'react'
import { FolderBrowserDialog } from '@/components/projects/FolderBrowserDialog'
import { AccessReview } from '@/components/session/FolderAccessCard'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/toast'
import {
  machineBridgeMutation,
  machineFolderQuery,
  type MachineBridgeScope,
  type MachineBridgeStatus,
  type MachineFolder,
  type MachinePermission,
} from '@/lib/api/machineBridge'
import type { Project } from '@/lib/api/projects'
import { defaultFolder, folderName } from '@/lib/projectFolders'

type MachineAccess = { control?: ReactElement } & (
  | { notice: ReactElement; execution?: never }
  | { notice?: never; execution: { executor_target: string; device_grant_id: string; device_cwd: string } }
)

function FolderButton({ path, onChoose }: { path: string; onChoose: (path: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      {path ? (
        <Button size="sm" className="min-w-0 max-w-52 shrink!" title={path} aria-label={`Change folder: ${path}`} onClick={() => setOpen(true)}>
          <FolderOpen size={13} className="shrink-0" />
          <span className="truncate">{folderName({ path })}</span>
        </Button>
      ) : (
        <Button variant="soft" onClick={() => setOpen(true)}>Choose folder</Button>
      )}
      {open && <FolderBrowserDialog initialPath={path} onChoose={onChoose} onClose={() => setOpen(false)} />}
    </>
  )
}

function PermissionButton({ scope, permission, label }: {
  scope: MachineBridgeScope
  permission: MachinePermission
  label: string
}) {
  const toast = useToast()
  const save = useMutation(machineBridgeMutation(scope))
  return (
    <Button
      variant="soft"
      className="relative after:absolute after:-inset-y-1 after:inset-x-0"
      disabled={save.isPending}
      onClick={() => save.mutate(permission, { onError: (error) => toast(error.message, 'danger') })}
    >
      {save.isPending ? 'Saving…' : label}
    </Button>
  )
}

function notice(message: ReactNode, action?: ReactNode) {
  return {
    notice: (
      <div role="status" className="mt-2 flex min-h-10 flex-wrap items-center justify-end gap-2 rounded-2xl bg-surface/95 py-1 pr-1 pl-4 text-[13px] leading-5 text-ink-2">
        <span className="min-w-0 flex-[1_1_12rem] [overflow-wrap:anywhere]">{message}</span>
        {action}
      </div>
    ),
  }
}

function folderAccess(scope: MachineBridgeScope, machine: MachineBridgeStatus, folder: MachineFolder): MachineAccess {
  const path = <bdi className="whitespace-break-spaces text-ink">{folder.path}</bdi>
  if (!folder.grant_id) {
    return notice(
      <>Let Cloud read and write in {path}?</>,
      <PermissionButton scope={scope} permission={{ directory: folder.path }} label="Allow folder" />,
    )
  }
  if (folder.mode !== 'rw' && folder.mode !== 'rwd') {
    return notice(<>{path} is read-only. Commands need a writable folder.</>, <AccessReview key={scope.account} scope={scope} />)
  }
  if (!machine.config.allow_exec) {
    return notice(
      'Let Cloud run commands in all writable shared folders on this machine?',
      <PermissionButton scope={scope} permission={{ allow_exec: true }} label="Allow commands" />,
    )
  }
  return {
    execution: {
      executor_target: `device:${machine.device_id}`,
      device_grant_id: folder.grant_id,
      device_cwd: folder.path,
    },
  }
}

export function useMachineAccess(
  scope: MachineBridgeScope,
  bridge: UseQueryResult<MachineBridgeStatus> | undefined,
  projectId: string,
  project: Project | undefined,
): MachineAccess | undefined {
  const data = bridge?.data
  const missingProject = projectId !== '' && !project
  const projectFolder = defaultFolder(project?.local_folders ?? [], data?.device_id)
  const [choice, setChoice] = useState<{ projectId: string; device: string; path: string }>()
  const chosen = choice?.projectId === projectId && choice.device === data?.device_id ? choice.path : ''
  const access = useQuery({
    ...machineFolderQuery(scope, projectFolder?.path ?? chosen, data?.last_connected_at),
    enabled: !missingProject && Boolean(data?.connected),
  })
  if (!bridge) return
  if (bridge.isError) return notice('Couldn’t reach this machine. Check Connected machines.')
  if (!data) return notice('Checking folder access…')
  if (!data.config.enabled) return notice('Sharing is paused. Turn it on in Connected machines.')
  if (!data.connected || !data.device_id) {
    return notice(data.last_error ? 'This machine is offline. Check Connected machines.' : 'Connecting to this machine…')
  }
  if (missingProject) return notice('Choose an available project on this machine.')
  if (access.isPending) return notice('Checking folder access…')
  const folder = access.isError ? undefined : access.data
  const picker = projectFolder ? undefined : (
    <FolderButton
      key={projectId}
      path={folder?.path ?? ''}
      onChoose={(path) => setChoice({ projectId, device: data.device_id, path })}
    />
  )
  if (!folder) return notice('Couldn’t verify this folder. Check the path and shared folders in Connected machines.', picker)
  if (!folder.path) {
    const message = data.config.grants.length
      ? 'Several folders are shared. Choose one for this chat.'
      : 'This machine is connected. Choose a folder to share with Cloud.'
    return notice(message, picker)
  }
  return { control: picker, ...folderAccess(scope, data, folder) }
}

import { ChevronsUpDown, Laptop, LoaderCircle, Plus } from 'lucide-react'
import { useRef, useState } from 'react'
import { AddCloudWorkspaceModal } from '@/components/connection/AddCloudWorkspaceModal'
import { WorkspaceMark } from '@/components/sidebar/WorkspaceMark'
import { turnToWorkspace } from '@/components/sidebar/workspaceSwitchPassage'
import { MenuRow, Popover } from '@/components/ui/Popover'
import { useToast } from '@/components/ui/toast'
import { type CloudWorkspaceSummary, LOCAL_WORKSPACE_ID, switchWorkspace } from '@/lib/cloudAccount'
import { useCloudSession } from '@/lib/cloudSession'
import { selectedCloudWorkspace, workspaceDisplayName } from '@/lib/cloudWorkspaceDisplay'

const ROW = {
  identity:
    'flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] font-semibold text-ink max-sm:h-11 max-sm:px-3 max-sm:text-[15px]',
  trigger: 'hover:bg-list-hover aria-expanded:bg-list-hover',
}
const RAIL = {
  identity: 'grid size-[34px] place-items-center rounded-[10px] shadow-sm',
  trigger: 'hover:opacity-90',
}

function WorkspaceLabel({ workspace }: { workspace: CloudWorkspaceSummary | null }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2.5">
      <WorkspaceMark workspace={workspace} />
      <span className="min-w-0 truncate">{workspace ? workspaceDisplayName(workspace) : 'Local'}</span>
    </span>
  )
}

export function SidebarWorkspaceSwitcher({
  className = 'shrink-0 px-4 pt-2 pb-1',
  showWithoutCloud = false,
  rail = false,
}: {
  className?: string
  showWithoutCloud?: boolean
  rail?: boolean
}) {
  const cloud = useCloudSession()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [switchingTo, setSwitchingTo] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const localAllowed = cloud.source !== 'primary'
  const workspaces = cloud.workspaces
  const activeCloud = selectedCloudWorkspace(cloud)
  const activeName = activeCloud ? workspaceDisplayName(activeCloud) : 'Local'
  const look = rail ? RAIL : ROW
  const identity = rail ? (
    <WorkspaceMark workspace={activeCloud} className="size-[34px] rounded-[10px] text-[16px]" />
  ) : (
    <>
      {activeCloud ? <WorkspaceMark workspace={activeCloud} className="size-5 rounded-md text-xs" /> : <Laptop size={17} className="shrink-0" />}
      <span className="min-w-0 flex-1 truncate">{activeName}</span>
    </>
  )
  // The rail's mark carries no name, so a tooltip gives it.
  const tooltip = rail ? { title: activeName, 'data-tooltip-side': 'right' } : {}

  // Without Local there is nothing to switch to or add around a single Cloud workspace.
  if (!localAllowed && workspaces.length <= 1) {
    return activeCloud ? (
      <div className={className}>
        <p aria-label={`Workspace: ${activeName}`} {...tooltip} className={look.identity}>
          {identity}
        </p>
      </div>
    ) : null
  }
  if (workspaces.length === 0 && !showWithoutCloud) return null

  const isLocalActive = localAllowed && !activeCloud
  const closeMenu = () => {
    setOpen(false)
    triggerRef.current?.focus()
  }

  const handleSelect = async (workspaceId: string) => {
    closeMenu()
    const currentId = activeCloud ? activeCloud.id : LOCAL_WORKSPACE_ID
    if (workspaceId === currentId || switchingTo !== null) return
    setSwitchingTo(workspaceId)
    try {
      const places = workspaces.map((ws) => ({ id: ws.id, name: workspaceDisplayName(ws) }))
      if (localAllowed) places.push({ id: LOCAL_WORKSPACE_ID, name: 'Local' })
      const placeOf = (id: string) => places.findIndex((place) => place.id === id)
      const passage = turnToWorkspace(places, placeOf(currentId), placeOf(workspaceId))
      // The app turns into the new workspace only once the passage has closed over the old one.
      await passage?.shut
      const err = await switchWorkspace(workspaceId)
      if (err) {
        passage?.cancel()
        toast(err, 'danger')
      } else {
        await passage?.arrive()
      }
    } finally {
      setSwitchingTo(null)
    }
  }

  return (
    <div className={className}>
      <Popover
        open={open}
        onClose={closeMenu}
        placement="below"
        align="start"
        trigger={
          <button
            ref={triggerRef}
            type="button"
            aria-disabled={switchingTo !== null}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={`Workspace: ${activeName}`}
            onClick={() => {
              if (switchingTo === null) setOpen((value) => !value)
            }}
            {...(open ? {} : tooltip)}
            className={`group/workspace ${look.identity} ${look.trigger} cursor-pointer transition-[background-color,opacity] duration-150 aria-disabled:cursor-default aria-disabled:opacity-60`}
          >
            {identity}
            {rail ? null : switchingTo !== null ? (
              <LoaderCircle size={13} className="shrink-0 animate-spin text-ink-3" />
            ) : (
              <ChevronsUpDown
                size={13}
                className="shrink-0 text-ink-3 transition-colors duration-150 group-hover/workspace:text-ink-2 group-aria-expanded/workspace:text-ink-2"
              />
            )}
          </button>
        }
      >
        <div
          role="menu"
          aria-label="Switch workspace"
          className="w-[272px]"
          onKeyDown={(event) => {
            if (event.key === 'Tab') closeMenu()
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            event.preventDefault()
            const rows = [...event.currentTarget.querySelectorAll('button')]
            const index = rows.indexOf(document.activeElement as HTMLButtonElement)
            rows[(index + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]?.focus()
          }}
        >
          {workspaces.map((ws) => (
            <MenuRow
              key={ws.id}
              role="menuitemradio"
              large
              autoFocus={activeCloud?.id === ws.id}
              selected={activeCloud?.id === ws.id}
              onClick={() => void handleSelect(ws.id)}
            >
              <WorkspaceLabel workspace={ws} />
            </MenuRow>
          ))}
          {localAllowed ? (
            <>
              <MenuRow
                role="menuitemradio"
                large
                autoFocus={isLocalActive}
                selected={isLocalActive}
                onClick={() => void handleSelect(LOCAL_WORKSPACE_ID)}
              >
                <WorkspaceLabel workspace={null} />
              </MenuRow>
              <div className="mx-2 my-1.5 h-px bg-border" />
              <MenuRow
                role="menuitem"
                large
                onClick={() => {
                  closeMenu()
                  setAdding(true)
                }}
              >
                <span className="flex items-center gap-2.5">
                  <span className="grid size-6 shrink-0 place-items-center rounded-[7px] border border-dashed border-ink/25">
                    <Plus size={14} />
                  </span>
                  Add Cloud Workspace
                </span>
              </MenuRow>
            </>
          ) : null}
        </div>
      </Popover>
      <AddCloudWorkspaceModal open={adding} onClose={() => setAdding(false)} />
    </div>
  )
}

import { Box, Check, ChevronRight, Cloud, Laptop, Plus, Settings2, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { MenuRow, MenuSearch, Popover } from '@/components/ui/Popover'
import type { CloudEnvironment } from '@/lib/api/cloudEnvironments'
import type { CloudSpace } from '@/lib/api/cloudSpaces'
import type { ConnectedMachine } from '@/lib/api/serverTypes'
import { DEFAULT_ENVIRONMENT_ID, DEFAULT_ENVIRONMENT_NAME, environmentFitsSpace, type ThreadEnvironment } from '@/lib/cloudEnvironments'

export type ExecutionLocation = 'local' | 'cloud'

export interface EnvironmentChoices {
  items: CloudEnvironment[]
  current: ThreadEnvironment
  space?: CloudSpace
  onCreate: () => void
  onManage: () => void
}

const SEARCH_FROM = 9

function Labelled({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Icon size={13} className="shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  )
}

// Cloud's environments. `active` is false while the thread is set to run on this machine.
function EnvironmentRows({ choices, active, onPick, onAction }: {
  choices: EnvironmentChoices
  active: boolean
  onPick: (environmentId: string) => void
  onAction: (action: () => void) => void
}) {
  const [search, setSearch] = useState('')
  const { items, current, space } = choices
  const query = search.trim().toLowerCase()
  const matches = items.filter((item) => item.name.toLowerCase().includes(query))
  return (
    <>
      {items.length >= SEARCH_FROM ? <MenuSearch label="Search environments" value={search} onChange={setSearch} /> : null}
      <div className="max-h-[232px] overflow-y-auto">
        {query ? null : (
          <MenuRow role="menuitemradio" selected={active && !current.environment} onClick={() => onPick(DEFAULT_ENVIRONMENT_ID)}>
            <Labelled icon={Cloud}>{DEFAULT_ENVIRONMENT_NAME}</Labelled>
          </MenuRow>
        )}
        {matches.map((item) => {
          const fits = environmentFitsSpace(item, space)
          return (
            <MenuRow
              key={item.id}
              role="menuitemradio"
              selected={active && current.environment?.id === item.id}
              disabled={!fits}
              trailing={fits ? null : <span className="shrink-0 text-[11.5px] text-ink-3">{item.visibility === 'space' ? 'Select its project' : 'Private threads only'}</span>}
              onClick={() => onPick(item.id)}
            >
              <Labelled icon={Box}>{item.name}</Labelled>
            </MenuRow>
          )
        })}
        {query && !matches.length ? <p className="flex h-7 items-center px-2.5 text-[12.5px] text-ink-3">No matching environments</p> : null}
      </div>
      <div role="separator" className="my-1 border-t border-border" />
      <MenuRow role="menuitem" onClick={() => onAction(choices.onCreate)}>
        <Labelled icon={Plus}>Create environment</Labelled>
      </MenuRow>
      <MenuRow role="menuitem" onClick={() => onAction(choices.onManage)}>
        <Labelled icon={Settings2}>Manage environments</Labelled>
      </MenuRow>
    </>
  )
}

export function ExecutionLocationPicker({
  location,
  localAvailable,
  machines,
  environments,
  placement,
  disabled,
  onChange,
}: {
  location: ExecutionLocation
  localAvailable: boolean
  machines: ConnectedMachine[]
  // Present when the workspace offers Cloud environments.
  environments?: EnvironmentChoices
  placement?: 'above' | 'below'
  disabled?: boolean
  onChange: (location: ExecutionLocation, environmentId?: string) => void
}) {
  const local = location === 'local'
  const [open, setOpen] = useState(false)
  // The environments open beside the Cloud row, already showing when Cloud is where the thread runs.
  const [showEnvironments, setShowEnvironments] = useState(!local)
  const chosen = local ? undefined : environments?.current.environment
  const environmentName = environments ? environments.current.environment?.name ?? DEFAULT_ENVIRONMENT_NAME : ''
  const label = local ? 'This machine' : 'Cloud'
  const Icon = local ? Laptop : Cloud
  if (!localAvailable && machines.length === 0 && !environments) {
    return (
      <span className="inline-flex h-7 items-center gap-1.5 px-2.5 text-[12px] font-medium text-ink-2">
        <Icon size={13} className="shrink-0" />
        {label}
      </span>
    )
  }
  const pick = (next: ExecutionLocation, environmentId?: string) => {
    setOpen(false)
    onChange(next, environmentId)
  }
  const environmentRows = environments ? (
    <EnvironmentRows
      choices={environments}
      active={!local}
      onPick={(environmentId) => pick('cloud', environmentId)}
      onAction={(action) => {
        setOpen(false)
        action()
      }}
    />
  ) : null

  return (
    <Popover
      open={open && !disabled}
      onClose={() => setOpen(false)}
      placement={placement}
      align="start"
      trigger={
        <button
          type="button"
          disabled={disabled}
          aria-haspopup="menu"
          aria-expanded={open && !disabled}
          aria-label={`Work in: ${local || !environments ? label : `Cloud, ${environmentName}`}`}
          onClick={() => {
            setShowEnvironments(!local)
            setOpen((value) => !value)
          }}
          className="inline-flex h-7 max-w-[17rem] cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium text-ink-2 transition-[background-color,color,scale] duration-150 hover:bg-surface-2 hover:text-ink active:scale-[0.96] disabled:cursor-default disabled:opacity-50"
        >
          <Icon size={13} className="shrink-0" />
          <span className="shrink-0">{label}</span>
          {chosen ? <span className="truncate font-normal text-ink-3">{chosen.name}</span> : null}
        </button>
      }
    >
      <div role="menu" aria-label="Work in" className="w-[min(280px,calc(100vw-32px))]">
        {localAvailable ? (
          <div onMouseEnter={() => setShowEnvironments(false)}>
            <MenuRow role="menuitemradio" selected={local} onClick={() => pick('local')}>
              <Labelled icon={Laptop}>This machine</Labelled>
            </MenuRow>
          </div>
        ) : null}
        {!environments ? (
          <MenuRow role="menuitemradio" selected={!local} onClick={() => pick('cloud')}>
            <Labelled icon={Cloud}>Cloud</Labelled>
          </MenuRow>
        ) : !localAvailable ? environmentRows : (
          <div className="relative" onMouseEnter={() => setShowEnvironments(true)}>
            <MenuRow
              role="menuitem"
              active={showEnvironments}
              trailing={
                <>
                  {local ? null : <Check size={13} className="shrink-0 text-primary" />}
                  <ChevronRight size={13} className="shrink-0 text-ink-3" />
                </>
              }
              onClick={() => setShowEnvironments(true)}
            >
              <span className={`flex min-w-0 items-center gap-2 ${local ? '' : 'text-ink'}`}>
                <Cloud size={13} className="shrink-0" />
                Cloud
                <span className="truncate text-ink-3">{environmentName}</span>
              </span>
            </MenuRow>
            {showEnvironments ? (
              <div
                role="menu"
                aria-label="Cloud environments"
                className="absolute -bottom-1.5 left-full ml-3 w-[min(264px,calc(100vw-32px))] rounded-[14px] bg-surface p-1.5 shadow-xl ring-1 ring-border max-sm:static max-sm:mt-1 max-sm:ml-0 max-sm:w-full max-sm:rounded-lg max-sm:bg-surface-2/60 max-sm:p-1 max-sm:shadow-none max-sm:ring-0"
              >
                {environmentRows}
              </div>
            ) : null}
          </div>
        )}
      </div>
      {machines.length > 0 && (
        <div className="mt-1 border-t border-border px-2.5 pt-1.5 text-[12px]">
          <p className="text-ink-3">Available to Cloud tools</p>
          <ul aria-label="Machines available to Cloud tools" className="max-h-32 overflow-y-auto py-1 text-ink-2">
            {machines.map((machine) => (
              <li key={machine.device_id} className="truncate py-0.5" title={machine.display_name}>{machine.display_name}</li>
            ))}
          </ul>
        </div>
      )}
    </Popover>
  )
}

import { Box, ChevronDown, Cloud, Laptop, Plus, Settings2, type LucideIcon } from 'lucide-react'
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { Input } from '@/components/ui/Input'
import { MenuRow, Popover } from '@/components/ui/Popover'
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

const FILTER_FROM = 9

function moveFocus(event: KeyboardEvent<HTMLElement>) {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (!step) return
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input')]
  if (!rows.length) return
  event.preventDefault()
  const index = rows.indexOf(document.activeElement as HTMLElement)
  rows[(index + step + rows.length) % rows.length].focus()
}

function Labelled({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Icon size={13} className="shrink-0" />
      <span className="truncate">{children}</span>
    </span>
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
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const local = location === 'local'
  const current = environments?.current
  const label = local ? 'This machine' : environments ? current?.environment?.name ?? DEFAULT_ENVIRONMENT_NAME : 'Cloud'
  const fromProject = !local && Boolean(current?.fromProject)
  const Icon = local ? Laptop : Cloud
  if (!localAvailable && machines.length === 0 && !environments) {
    return (
      <span className="inline-flex h-7 items-center gap-1.5 px-2.5 text-[12px] font-medium text-ink-2">
        <Icon size={13} className="shrink-0" />
        {label}
      </span>
    )
  }
  const close = () => {
    setOpen(false)
    setFilter('')
  }
  const pick = (next: ExecutionLocation, environmentId?: string) => {
    close()
    onChange(next, environmentId)
  }
  const act = (action: () => void) => {
    close()
    action()
  }
  const filtering = (environments?.items.length ?? 0) >= FILTER_FROM
  const query = filter.trim().toLowerCase()
  const matches = environments?.items.filter((item) => item.name.toLowerCase().includes(query)) ?? []

  return (
    <Popover
      open={open && !disabled}
      onClose={close}
      placement={placement}
      align="start"
      trigger={
        <button
          type="button"
          disabled={disabled}
          aria-haspopup="menu"
          aria-expanded={open && !disabled}
          aria-label={`Work in: ${label}${fromProject ? ' (project default)' : ''}`}
          onClick={() => (open ? close() : setOpen(true))}
          className="inline-flex h-7 max-w-[15rem] cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium text-ink-2 transition-[background-color,color,scale] duration-150 hover:bg-surface-2 hover:text-ink active:scale-[0.96] disabled:cursor-default disabled:opacity-50"
        >
          <Icon size={13} className="shrink-0" />
          <span className="truncate">{label}</span>
          {fromProject ? <span className="shrink-0 font-normal text-ink-3">Project</span> : null}
          <ChevronDown size={11} className={`shrink-0 transition-transform duration-150 ${open ? 'rotate-180' : ''}`} />
        </button>
      }
    >
      <div role="menu" aria-label="Work in" className="w-[min(264px,calc(100vw-32px))]" onKeyDown={moveFocus}>
        {localAvailable ? (
          <MenuRow role="menuitemradio" autoFocus={local} selected={local} onClick={() => pick('local')}>
            <Labelled icon={Laptop}>This machine</Labelled>
          </MenuRow>
        ) : null}
        {environments ? (
          <>
            {localAvailable ? <div role="separator" className="my-1 border-t border-border" /> : null}
            <p className="px-2.5 pt-1 pb-0.5 text-[11.5px] font-medium text-ink-3">Cloud</p>
            {filtering ? (
              <Input
                autoFocus
                aria-label="Filter environments"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="Filter environments…"
                className="my-1 h-7 text-[12px]"
              />
            ) : null}
            <div className="max-h-[232px] overflow-y-auto">
              {query ? null : (
                <MenuRow
                  role="menuitemradio"
                  autoFocus={!local && !filtering && !current?.environment}
                  selected={!local && !current?.environment}
                  onClick={() => pick('cloud', DEFAULT_ENVIRONMENT_ID)}
                >
                  <Labelled icon={Cloud}>{DEFAULT_ENVIRONMENT_NAME}</Labelled>
                </MenuRow>
              )}
              {matches.map((item) => {
                const selected = !local && current?.environment?.id === item.id
                const fits = environmentFitsSpace(item, environments.space)
                return (
                  <MenuRow
                    key={item.id}
                    role="menuitemradio"
                    autoFocus={selected && !filtering}
                    selected={selected}
                    disabled={!fits}
                    trailing={
                      !fits ? <span className="shrink-0 text-[11.5px] text-ink-3">Private threads only</span>
                        : selected && fromProject ? <span className="shrink-0 text-[11.5px] text-ink-3">Project default</span>
                          : null
                    }
                    onClick={() => pick('cloud', item.id)}
                  >
                    <Labelled icon={Box}>{item.name}</Labelled>
                  </MenuRow>
                )
              })}
              {query && !matches.length ? <p className="px-2.5 py-1.5 text-[12px] text-ink-3">No matching environments.</p> : null}
            </div>
            <div role="separator" className="my-1 border-t border-border" />
            <MenuRow role="menuitem" onClick={() => act(environments.onCreate)}>
              <Labelled icon={Plus}>Create environment</Labelled>
            </MenuRow>
            <MenuRow role="menuitem" onClick={() => act(environments.onManage)}>
              <Labelled icon={Settings2}>Manage environments</Labelled>
            </MenuRow>
          </>
        ) : (
          <MenuRow role="menuitemradio" autoFocus={!local} selected={!local} onClick={() => pick('cloud')}>
            <Labelled icon={Cloud}>Cloud</Labelled>
          </MenuRow>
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

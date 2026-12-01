import { Folder, Plus } from 'lucide-react'
import { useRef, useState } from 'react'
import { ProjectModal } from '@/components/projects/ProjectModal'
import { MenuRow, Popover } from '@/components/ui/Popover'
import type { Project } from '@/lib/api/projects'

// Which project (if any) a new thread belongs to.
export function ProjectPicker({
  value,
  projects,
  placement,
  disabled,
  onChange,
}: {
  value: string
  projects: Project[]
  placement?: 'above' | 'below'
  disabled?: boolean
  onChange: (value: string) => void
}) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const selected = value ? projects.find((project) => project.id === value) : undefined
  const label = value ? (selected?.name ?? 'Project') : 'No project'
  const select = (next: string) => {
    setOpen(false)
    onChange(next)
  }

  return (
    <>
      <Popover
        open={open && !disabled}
        onClose={() => setOpen(false)}
        placement={placement}
        align="start"
        trigger={
          <button
            ref={triggerRef}
            type="button"
            disabled={disabled}
            aria-haspopup="menu"
            aria-expanded={open && !disabled}
            aria-label={`Project: ${label}`}
            onClick={() => setOpen((value) => !value)}
            className="inline-flex h-7 max-w-[13rem] cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium text-ink-2 transition-[background-color,color,scale] duration-150 hover:bg-surface-2 hover:text-ink active:scale-[0.96] disabled:cursor-default disabled:opacity-50"
          >
            <Folder size={13} className="shrink-0" />
            <span className="truncate">{label}</span>
          </button>
        }
      >
        <div role="menu" aria-label="Project" className="max-w-[280px]">
          <div className="max-h-[240px] overflow-y-auto">
            <MenuRow role="menuitemradio" selected={value === ''} onClick={() => select('')}>
              No project
            </MenuRow>
            {projects.map((project) => (
              <MenuRow
                key={project.id}
                role="menuitemradio"
                selected={project.id === value}
                onClick={() => select(project.id)}
              >
                {project.name}
              </MenuRow>
            ))}
          </div>
          <div role="separator" className="my-1 border-t border-border" />
          <MenuRow
            role="menuitem"
            onClick={() => {
              // The dialog hands focus back to whatever held it on opening; this row will be gone.
              triggerRef.current?.focus()
              setOpen(false)
              setCreating(true)
            }}
          >
            <span className="flex items-center gap-2">
              <Plus size={13} className="shrink-0" />
              New project
            </span>
          </MenuRow>
        </div>
      </Popover>
      {creating ? (
        <ProjectModal onClose={() => setCreating(false)} onCreated={(project) => onChange(project.id)} />
      ) : null}
    </>
  )
}

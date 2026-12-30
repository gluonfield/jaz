import { useState } from 'react'
import type { EditedProject, ProjectEdit } from '@/lib/api/projects'
import { ProjectSourcesLine } from './ProjectFolders'

const EDGE = '-mx-1.5 rounded-md px-1.5'

// A project's name, description and sources at the top of its page.
export function ProjectHeading({ project, save, onSources }: {
  project: EditedProject
  save: (edit: ProjectEdit) => void
  onSources: () => void
}) {
  const canEdit = project.role === 'admin'
  return (
    <div className="min-w-0 flex-1">
      <h1 className="text-[28px] leading-[1.16] font-semibold tracking-[-0.035em] text-ink max-sm:text-[23px]">
        {canEdit ? (
          <ProjectText
            value={project.name}
            label="project name"
            selectAll
            className="truncate"
            onSave={(name) => {
              if (name) save({ name })
            }}
          />
        ) : (
          <span className="block truncate">{project.name}</span>
        )}
      </h1>
      {canEdit ? (
        <div className="mt-1.5 text-pretty text-[14px] leading-5 text-ink-2">
          <ProjectText
            value={project.description}
            label="description"
            placeholder="Add a description"
            className="whitespace-pre-wrap"
            onSave={(description) => save({ description })}
          />
        </div>
      ) : project.description ? (
        <p className="mt-1.5 whitespace-pre-wrap text-pretty text-[14px] leading-5 text-ink-2">{project.description}</p>
      ) : null}
      <ProjectSourcesLine project={project} onEdit={onSources} />
    </div>
  )
}

// Text edited where it is read: click to type, Enter or clicking away saves,
// Escape keeps the old text.
function ProjectText({ value, label, placeholder, selectAll = false, className = '', onSave }: {
  value: string
  label: string
  placeholder?: string
  selectAll?: boolean
  className?: string
  onSave: (value: string) => void
}) {
  // null while the text is shown; the draft while it is edited in place.
  const [draft, setDraft] = useState<string | null>(null)

  if (draft === null) {
    return (
      <button
        type="button"
        title={`Edit ${label}`}
        onClick={() => setDraft(value)}
        className={`${EDGE} block max-w-full cursor-text text-left transition-colors duration-150 hover:bg-ink/[0.06] ${className} ${value ? '' : 'text-ink-3'}`}
      >
        {value || placeholder}
      </button>
    )
  }

  return (
    <textarea
      autoFocus
      rows={1}
      value={draft}
      aria-label={label}
      placeholder={placeholder}
      onFocus={(e) => e.currentTarget.setSelectionRange(selectAll ? 0 : draft.length, draft.length)}
      onChange={(e) => setDraft(e.target.value)}
      // Enter blurs the field and blur saves; Escape unmounts it without a blur.
      onBlur={() => {
        setDraft(null)
        onSave(draft.trim())
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) e.currentTarget.blur()
        if (e.key === 'Escape') setDraft(null)
      }}
      className={`${EDGE} block w-[calc(100%+0.75rem)] resize-none bg-ink/[0.06] outline-none field-sizing-content placeholder:text-ink-3 ${className}`}
    />
  )
}

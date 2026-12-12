import { useState } from 'react'

const EDGE = '-mx-1.5 rounded-md px-1.5'

// A project's name or description, edited where it is read: click to type,
// Enter or clicking away saves, Escape keeps the old text.
export function ProjectText({ value, label, placeholder, selectAll = false, className = '', onSave }: {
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
        onSave(draft)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) e.currentTarget.blur()
        if (e.key === 'Escape') setDraft(null)
      }}
      className={`${EDGE} block w-[calc(100%+0.75rem)] resize-none bg-ink/[0.06] outline-none field-sizing-content placeholder:text-ink-3 ${className}`}
    />
  )
}

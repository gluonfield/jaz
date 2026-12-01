import { VersionedMarkdownEditor } from '@/components/agent/VersionedMarkdownEditor'
import { Button } from '@/components/ui/Button'
import type { VersionedMarkdownSource } from '@/lib/versionedMarkdown'

// Instructions and memory: one Markdown page each, shared by every chat in the project.
export function ProjectDocumentPanel({
  source,
  canEdit,
  description,
  placeholder,
  savedToast,
}: {
  source: VersionedMarkdownSource
  canEdit: boolean
  description: string
  placeholder: string
  savedToast: string
}) {
  return (
    <VersionedMarkdownEditor
      source={source}
      readOnly={!canEdit}
      placeholder={placeholder}
      savedToast={savedToast}
      renderFrame={({ dirty, saving, readOnly, onSave, banner, children }) => (
        <div className="flex flex-col gap-3">
          <div className="flex min-h-8 items-center justify-between gap-3">
            <p className="text-[12.5px] text-ink-3">{description}</p>
            {!readOnly ? (
              <Button variant="primary" size="sm" disabled={!dirty || saving} onClick={onSave}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
            ) : null}
          </div>
          {banner}
          <div className="min-h-[260px] overflow-hidden rounded-card border border-border bg-surface">{children}</div>
        </div>
      )}
    />
  )
}

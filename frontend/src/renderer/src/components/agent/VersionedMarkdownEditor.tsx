import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { MarkdownEditor } from '@/components/agent/MarkdownEditor'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { useToast } from '@/components/ui/toast'
import { ApiError } from '@/lib/api/response'
import type { VersionedMarkdown, VersionedMarkdownSource } from '@/lib/versionedMarkdown'

export interface VersionedMarkdownEditorFrameProps {
  dirty: boolean
  saving: boolean
  readOnly: boolean
  onSave: () => void
  banner: ReactNode
  children: ReactNode
}

// Edits a Markdown document saved with its version, offering reload or overwrite on a conflict.
export function VersionedMarkdownEditor({
  source,
  readOnly = false,
  placeholder,
  savedToast = 'Saved',
  conflictLabel = 'This was updated elsewhere.',
  loadingFallback,
  renderFrame,
}: {
  source: VersionedMarkdownSource
  readOnly?: boolean
  placeholder: string
  savedToast?: string
  conflictLabel?: string
  loadingFallback?: ReactNode
  renderFrame: (props: VersionedMarkdownEditorFrameProps) => ReactNode
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [draft, setDraft] = useState<string>()
  const [hasConflict, setHasConflict] = useState(false)
  const [editorResetSeq, setEditorResetSeq] = useState(0)

  const docQuery = useQuery({ queryKey: source.queryKey, queryFn: ({ signal }) => source.load(signal) })
  const doc = docQuery.data
  const locked = readOnly || doc?.read_only === true

  const save = useMutation({
    mutationFn: ({ body_md, expected_version }: { body_md: string; expected_version: string }) =>
      source.save(body_md, expected_version),
    onSuccess: (saved: VersionedMarkdown, vars) => {
      queryClient.setQueryData(source.queryKey, saved)
      setDraft((prev) => (prev === vars.body_md ? undefined : prev))
      setHasConflict(false)
      toast(savedToast)
    },
    onError: (error: Error) => {
      if (error instanceof ApiError && error.status === 409) {
        const current = source.conflictCurrent?.(error)
        if (current) {
          queryClient.setQueryData(source.queryKey, current)
        }
        setHasConflict(true)
        return
      }
      toast(`Couldn't save: ${error.message}`, 'danger')
    },
  })

  if (docQuery.isPending) {
    return loadingFallback ?? <SkeletonRows count={3} />
  }

  if (docQuery.isError) {
    return (
      <EmptyState title="Couldn't load">
        <p>{docQuery.error.message}</p>
      </EmptyState>
    )
  }

  const savedBody = doc?.body_md ?? ''
  const value = draft ?? savedBody
  const dirty = !locked && draft !== undefined && draft !== savedBody

  const handleSave = () => {
    if (locked || save.isPending || !doc) return
    save.mutate({ body_md: value, expected_version: doc.version })
  }

  const reloadLatest = async () => {
    setHasConflict(false)
    setDraft(undefined)
    await queryClient.invalidateQueries({ queryKey: source.queryKey })
    setEditorResetSeq((n) => n + 1)
  }

  const overwriteWithMine = async () => {
    if (draft === undefined || save.isPending) return
    try {
      const latest = await source.load()
      queryClient.setQueryData(source.queryKey, latest)
      save.mutate({ body_md: draft, expected_version: latest.version })
    } catch (error) {
      toast((error as Error).message || 'Could not reload version', 'danger')
    }
  }

  const banner = hasConflict ? (
    <div
      role="alert"
      className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-card border border-border bg-accent-soft px-3.5 py-2 text-[12.5px] text-accent-strong"
    >
      <span className="flex items-center gap-2">
        <AlertTriangle size={14} className="shrink-0" />
        {conflictLabel}
      </span>
      <span className="flex items-center gap-1.5">
        <Button size="sm" variant="secondary" onClick={() => void reloadLatest()}>
          <RefreshCw size={12} />
          Reload latest
        </Button>
        <Button size="sm" variant="primary" onClick={() => void overwriteWithMine()} disabled={save.isPending}>
          Overwrite with mine
        </Button>
      </span>
    </div>
  ) : null

  return renderFrame({
    dirty,
    saving: save.isPending,
    readOnly: locked,
    onSave: handleSave,
    banner,
    children: (
      <MarkdownEditor
        key={`${source.queryKey.join(':')}:${editorResetSeq}`}
        initialValue={value}
        readOnly={locked}
        placeholder={placeholder}
        onChange={(nextDoc) => {
          if (locked) return
          setDraft(nextDoc === savedBody ? undefined : nextDoc)
        }}
        onSave={handleSave}
      />
    ),
  })
}

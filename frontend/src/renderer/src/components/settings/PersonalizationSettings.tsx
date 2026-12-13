import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { SettingsHeader } from '@/components/settings/SettingsCard'
import { MarkdownEditor } from '@/components/agent/MarkdownEditor'
import { VersionedMarkdownEditor } from '@/components/agent/VersionedMarkdownEditor'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { Skeleton } from '@/components/ui/Skeleton'
import { useToast } from '@/components/ui/toast'
import { agentFilesQuery, saveAgentFile } from '@/lib/api/agentFiles'
import { canEditCloudInstruction, instructionSource } from '@/lib/api/cloudInstructions'
import type { AgentFile, AgentFilesResponse } from '@/lib/api/types'
import { useCloudSession } from '@/lib/cloudSession'
import { keys } from '@/lib/query/keys'

const DESCRIPTION =
  'Your standing AGENTS instructions shared across threads. Saved changes apply on the next turn.'

export function PersonalizationSettings() {
  const cloud = useCloudSession()
  if (cloud.active) {
    return (
      <VersionedMarkdownEditor
        key={cloud.activeWorkspaceId || cloud.url}
        source={instructionSource('user', cloud.user?.id || 'me', 'agents')}
        readOnly={!canEditCloudInstruction(cloud.user, 'user')}
        placeholder={DESCRIPTION}
        savedToast="Saved AGENTS"
        conflictLabel="AGENTS was updated elsewhere. Reload to see the latest version."
        loadingFallback={<EditorSkeleton />}
        renderFrame={(frame) => <PersonalizationFrame {...frame} />}
      />
    )
  }
  return <LocalAgentsEditor />
}

function LocalAgentsEditor() {
  const files = useQuery(agentFilesQuery)
  const queryClient = useQueryClient()
  const toast = useToast()
  const [draft, setDraft] = useState<string>()

  const save = useMutation({
    mutationFn: (content: string) => saveAgentFile('AGENTS.md', content),
    onSuccess: (saved: AgentFile) => {
      queryClient.setQueryData<AgentFilesResponse>(keys.agentFiles, (prev) =>
        prev
          ? { ...prev, files: prev.files.map((f) => (f.name === saved.name ? saved : f)) }
          : prev,
      )
      setDraft(undefined)
      toast('Saved AGENTS')
    },
    onError: (error: Error) => {
      toast(`Couldn't save AGENTS: ${error.message}`, 'danger')
    },
  })

  if (files.isPending) {
    return <EditorSkeleton />
  }

  if (files.isError) {
    return (
      <EmptyState title="Couldn't load instructions">
        <p>{files.error.message}</p>
      </EmptyState>
    )
  }

  const agentsFile = files.data.files.find((f) => f.name === 'AGENTS.md')
  const savedBody = agentsFile?.content ?? ''
  const value = draft ?? savedBody
  const dirty = draft !== undefined && draft !== savedBody

  const handleSave = () => {
    if (save.isPending) return
    save.mutate(value)
  }

  return (
    <PersonalizationFrame dirty={dirty} saving={save.isPending} readOnly={false} onSave={handleSave}>
      <MarkdownEditor
        key="local:AGENTS.md"
        initialValue={value}
        placeholder={DESCRIPTION}
        onChange={(nextDoc) => setDraft(nextDoc === savedBody ? undefined : nextDoc)}
        onSave={handleSave}
      />
    </PersonalizationFrame>
  )
}

function PersonalizationFrame({
  dirty,
  saving,
  readOnly,
  onSave,
  banner,
  children,
}: {
  dirty: boolean
  saving: boolean
  readOnly: boolean
  onSave: () => void
  banner?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="flex h-full flex-col">
      <SettingsHeader title="Personalization" description={DESCRIPTION}>
        <div className="flex h-8 shrink-0 items-center">
          {readOnly ? (
            <span className="text-[12px] text-ink-3">Read-only</span>
          ) : dirty || saving ? (
            <Button variant="primary" size="md" onClick={onSave} disabled={saving}>
              {saving ? 'Saving…' : 'Save changes'}
              <kbd className="font-mono text-[11px] text-on-primary/75">⌘S</kbd>
            </Button>
          ) : (
            <span className="text-[12px] text-ink-3">All changes saved</span>
          )}
        </div>
      </SettingsHeader>
      {banner}
      <div className="mt-4 min-h-0 flex-1 overflow-hidden rounded-card border border-border bg-surface">
        {children}
      </div>
    </div>
  )
}

function EditorSkeleton() {
  return (
    <div className="flex h-full flex-col gap-4">
      <SettingsHeader title="Personalization" description={DESCRIPTION} />
      <Skeleton className="flex-1" />
    </div>
  )
}

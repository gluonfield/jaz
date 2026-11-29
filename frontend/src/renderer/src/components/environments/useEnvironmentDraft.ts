import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useToast } from '@/components/ui/toast'
import { ApiError } from '@/lib/api/client'
import {
  environmentQuery,
  saveEnvironmentDraft,
  type CloudEnvironmentDetail,
  type EnvironmentDraft,
  type publishEnvironment,
} from '@/lib/api/cloudEnvironments'
import { draftChanged, mergeDraft } from '@/lib/cloudEnvironments'
import { keys } from '@/lib/query/keys'

// The editor's copy of an environment's draft. The setup agent writes the same
// draft, so each newer revision that arrives is merged under the edits made
// here, and a save, test or publish always names the revision it was based on.
export function useEnvironmentDraft(workspaceID: string, detail: CloudEnvironmentDetail) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [base, setBase] = useState({ revision: detail.revision, draft: detail.draft })
  const [form, setForm] = useState(detail.draft)
  if (detail.revision > base.revision) {
    setForm(mergeDraft(base.draft, form, detail.draft))
    setBase({ revision: detail.revision, draft: detail.draft })
  }
  const unsaved = draftChanged(base.draft, form)

  const show = (next: CloudEnvironmentDetail) => {
    queryClient.setQueryData(keys.cloudEnvironment(detail.id), next)
    void queryClient.invalidateQueries({ queryKey: keys.cloudEnvironments, exact: true })
  }
  const saveDraft = async () => {
    const sent = form
    const saved = await saveEnvironmentDraft(workspaceID, detail.id, base.revision, sent)
    setForm((current) => mergeDraft(sent, current, saved.draft))
    setBase({ revision: saved.revision, draft: saved.draft })
    show(saved)
    return saved
  }
  // A stale revision is the setup agent's or another window's save: loading it
  // merges it under the edits here, which the next save then writes.
  const fail = async (error: Error) => {
    if (error instanceof ApiError && error.status === 409) {
      const latest = await queryClient.fetchQuery(environmentQuery(detail.id)).catch(() => undefined)
      if (latest && latest.revision > base.revision) {
        toast('This draft changed elsewhere. Your edits are kept; save again.', 'danger')
        return
      }
    }
    toast(error.message, 'danger')
  }
  const save = useMutation({ mutationFn: saveDraft, onError: fail })
  // Tests or publishes what the editor shows, saving it first when it differs.
  const prepare = useMutation({
    mutationFn: async (start: typeof publishEnvironment) => {
      const revision = unsaved ? (await saveDraft()).revision : base.revision
      return start(workspaceID, detail.id, revision)
    },
    onSuccess: show,
    onError: fail,
  })

  return {
    form,
    set: (patch: Partial<EnvironmentDraft>) => setForm((current) => ({ ...current, ...patch })),
    unsaved,
    pending: save.isPending || prepare.isPending,
    save: () => save.mutate(),
    prepare: prepare.mutate,
  }
}

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { ApiError } from '@/lib/api/client'
import {
  environmentQuery,
  publishEnvironment,
  saveEnvironmentDraft,
  syncPublishedEnvironment,
  testEnvironment,
  type CloudEnvironmentDetail,
  type EnvironmentDraft,
} from '@/lib/api/cloudEnvironments'
import { draftChanged, mergeDraft } from '@/lib/cloudEnvironments'
import { keys } from '@/lib/query/keys'

const preparation = { test: testEnvironment, publish: publishEnvironment }
type DraftAction = 'save' | keyof typeof preparation

// The editor's copy of an environment's draft. The setup agent writes the same
// draft, so each newer revision that arrives is merged under the edits made
// here, and a save, test or publish always names the revision it was based on.
export function useEnvironmentDraft(workspaceID: string, detail: CloudEnvironmentDetail & { draft: EnvironmentDraft }) {
  const queryClient = useQueryClient()
  const detailQuery = environmentQuery(detail.id)
  const filter = { queryKey: detailQuery.queryKey, exact: true }
  const cache = queryClient.getQueryCache()
  const source = cache.find(filter)
  // Changing workspaces removes the query, including when the same workspace is opened again.
  const inScope = () => source && source === cache.find(filter)
  const [base, setBase] = useState({ revision: detail.revision, draft: detail.draft })
  const [form, setForm] = useState(detail.draft)
  if (detail.revision > base.revision) {
    setForm(mergeDraft(base.draft, form, detail.draft))
    setBase({ revision: detail.revision, draft: detail.draft })
  }
  const unsaved = draftChanged(base.draft, form)

  const cacheDetail = async (next: CloudEnvironmentDetail, operation: DraftAction) => {
    if (!inScope()) return
    await queryClient.cancelQueries(filter)
    if (!inScope()) return
    queryClient.setQueryData(detailQuery.queryKey, (current) =>
      current && current.revision > next.revision ? current : next,
    )
    if (operation === 'publish' && next.publish?.status === 'published') {
      syncPublishedEnvironment(queryClient, next)
    } else if (operation !== 'test') {
      void queryClient.invalidateQueries({ queryKey: keys.cloudEnvironments, exact: true })
    }
  }
  const saveDraft = async () => {
    const sent = form
    const saved = await saveEnvironmentDraft(workspaceID, detail.id, base.revision, sent)
    const draft = saved.draft
    if (draft) {
      setForm((current) => mergeDraft(sent, current, draft))
      setBase({ revision: saved.revision, draft })
    }
    await cacheDetail(saved, 'save')
    return saved
  }
  const requireScope = () => {
    if (!inScope()) throw new Error('The workspace changed. Reopen the environment and try again.')
  }
  const action = useMutation({
    mutationFn: async (operation: DraftAction) => {
      let revision = base.revision
      try {
        requireScope()
        if (operation === 'save') return await saveDraft()
        if (unsaved) {
          revision = (await saveDraft()).revision
          requireScope()
        }
        const next = await preparation[operation](workspaceID, detail.id, revision)
        await cacheDetail(next, operation)
        return next
      } catch (error) {
        if (error instanceof ApiError && error.status === 409 && inScope()) {
          const latest = await queryClient.fetchQuery(detailQuery).catch(() => undefined)
          if (latest && latest.revision > revision) {
            throw new Error('This draft changed elsewhere. Your edits are kept. Try again.', { cause: error })
          }
        }
        throw error
      }
    },
  })

  return {
    form,
    set: (patch: Partial<EnvironmentDraft>) => setForm((current) => ({ ...current, ...patch })),
    unsaved,
    action,
  }
}

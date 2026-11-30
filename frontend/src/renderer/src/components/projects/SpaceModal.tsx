import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { ACCESS } from '@/components/cloud/access'
import { MemberPicker, type PickedMember } from '@/components/cloud/MemberPicker'
import { useProjectEnvironment } from '@/components/environments/ProjectEnvironment'
import { Button } from '@/components/ui/Button'
import { Collapse } from '@/components/ui/Collapse'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { useToast } from '@/components/ui/toast'
import {
  createSpace,
  deleteSpace,
  patchSpace,
  spaceQuery,
  type CloudSpace,
  type SpaceVisibility,
} from '@/lib/api/cloudSpaces'
import { useCloudSession, useIsCloudViewer } from '@/lib/cloudSession'
import { activeCloudWorkspace } from '@/lib/cloudWorkspaceDisplay'
import { invalidateSessionLists } from '@/lib/query/invalidate'
import { keys } from '@/lib/query/keys'

const ACCESS_ORDER: SpaceVisibility[] = ['private', 'selected', 'team']

const FIELD_LABEL = 'mb-2 block text-[13px] font-medium text-ink'

function initialSelectedMembers(space?: CloudSpace): PickedMember[] {
  if (!space?.members) return []
  return space.members
    .filter((m): m is typeof m & { user_id: string } => Boolean(m.user_id && m.user_id !== space.created_by))
    .map((m) => ({
      user_id: m.user_id,
      email: m.email ?? '',
      display_name: m.display_name ?? m.email ?? m.user_id,
    }))
}

export function useDeleteSpace(onDeleted: (spaceId: string) => void) {
  const queryClient = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: (space: CloudSpace) => deleteSpace(space.id),
    onSuccess: (_, space) => {
      void queryClient.invalidateQueries({ queryKey: keys.cloudSpaces })
      void queryClient.removeQueries({ queryKey: keys.cloudSpace(space.id) })
      invalidateSessionLists(queryClient)
      toast(`Deleted project ${space.name}`)
      onDeleted(space.id)
    },
  })
}

type SpaceModalProps = {
  space?: CloudSpace
  onClose: () => void
  onCreated?: (space: CloudSpace) => void
  onDeleted?: (spaceId: string) => void
}

// An existing project opens from its full record: lists omit members, and
// saving without them would drop "Specific people".
export function SpaceModal(props: SpaceModalProps) {
  const isViewer = useIsCloudViewer()
  const detail = useQuery({ ...spaceQuery(props.space?.id ?? ''), enabled: Boolean(props.space) })
  const canEdit = !isViewer && props.space?.can_edit !== false
  const title = !props.space ? 'New project' : canEdit ? 'Edit project' : props.space.name
  if (!props.space || detail.data) return <SpaceForm {...props} space={detail.data} canEdit={canEdit} title={title} />
  return (
    <Modal open onClose={props.onClose} size="md" title={title}>
      {detail.error ? (
        <p role="alert" className="text-[13px] text-danger">
          {detail.error.message}
        </p>
      ) : (
        <SkeletonRows count={3} />
      )}
    </Modal>
  )
}

function SpaceForm({
  space,
  canEdit,
  title,
  onClose,
  onCreated,
  onDeleted,
}: SpaceModalProps & { canEdit: boolean; title: string }) {
  const cloud = useCloudSession()
  const queryClient = useQueryClient()
  const toast = useToast()
  const isEdit = Boolean(space)
  const [name, setName] = useState(space?.name ?? '')
  const [visibility, setVisibility] = useState<SpaceVisibility>(
    space ? (space.visibility ?? 'selected') : 'private',
  )
  const [selectedMembers, setSelectedMembers] = useState<PickedMember[]>(() =>
    initialSelectedMembers(space),
  )
  const environment = useProjectEnvironment(visibility, space?.default_environment_id, space?.id)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const save = useMutation({
    mutationFn: () => {
      const trimmed = name.trim()
      if (!trimmed) throw new Error('Project name is required')
      if (space) {
        return patchSpace(space.id, {
          name: trimmed,
          visibility,
          member_user_ids: visibility === 'selected' ? selectedMembers.map((m) => m.user_id) : [],
          ...environment.input,
        })
      }
      return createSpace({
        name: trimmed,
        visibility,
        ...(visibility === 'selected'
          ? { member_user_ids: selectedMembers.map((m) => m.user_id) }
          : {}),
        ...environment.input,
      })
    },
    onSuccess: (saved) => {
      if (isEdit) {
        toast(`Updated project ${saved.name}`)
      } else {
        queryClient.setQueryData<CloudSpace[]>(keys.cloudSpaces, (prev) => [...(prev ?? []), saved])
        onCreated?.(saved)
        toast(`Created project ${saved.name}`)
      }
      void queryClient.invalidateQueries({ queryKey: keys.cloudSpaces })
      void queryClient.invalidateQueries({ queryKey: keys.cloudSpace(saved.id) })
      onClose()
    },
  })

  const remove = useDeleteSpace((spaceId) => {
    onDeleted?.(spaceId)
    onClose()
  })

  const creatorId = space ? space.created_by : cloud.user?.id
  const excludeUserIds = creatorId ? [creatorId] : []
  const accessDescription: Record<SpaceVisibility, string> = {
    private: 'Only you',
    selected: 'You and the people you add',
    team: `All members of ${activeCloudWorkspace(cloud)?.org_name?.trim() || 'this workspace'}`,
  }
  const errorMessage = save.isError
    ? (save.error as Error).message
    : remove.isError
      ? (remove.error as Error).message
      : ''

  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      title={title}
      footer={
        <>
          <div className="flex min-w-0 items-center gap-2">
            {isEdit && canEdit ? (
              confirmDelete ? (
                <Button
                  variant="danger"
                  size="sm"
                  disabled={remove.isPending}
                  onClick={() => space && remove.mutate(space)}
                >
                  <Trash2 size={13} />
                  {remove.isPending ? 'Deleting…' : 'Confirm delete'}
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={save.isPending}
                  onClick={() => setConfirmDelete(true)}
                  className="text-danger hover:text-danger"
                >
                  <Trash2 size={13} />
                  Delete
                </Button>
              )
            ) : null}
            {errorMessage ? (
              <p className="truncate text-[12px] text-danger" role="alert">
                {errorMessage}
              </p>
            ) : confirmDelete ? (
              <p className="truncate text-[11.5px] text-ink-3">Chats stay private; sources are removed.</p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="ghost" size="md" onClick={onClose}>
              {canEdit ? 'Cancel' : 'Close'}
            </Button>
            {canEdit ? (
              <Button
                variant="primary"
                size="md"
                disabled={!name.trim() || save.isPending || remove.isPending}
                onClick={() => save.mutate()}
              >
                {save.isPending ? 'Saving…' : isEdit ? 'Save' : 'Create project'}
              </Button>
            ) : null}
          </div>
        </>
      }
    >
      <div className="space-y-6">
        <label className="block">
          <span className={FIELD_LABEL}>Name</span>
          <Input
            type="text"
            value={name}
            disabled={!canEdit}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && canEdit && name.trim() && !save.isPending) save.mutate()
            }}
            placeholder="Q4 product launch"
          />
        </label>

        <div>
          <span className={FIELD_LABEL}>Who has access</span>
          <div role="radiogroup" aria-label="Who has access" className="rounded-card bg-surface">
            {ACCESS_ORDER.map((value) => {
              const { label, Icon } = ACCESS[value]
              const active = visibility === value
              return (
                <div key={value} className="group/option border-t border-border first:border-t-0">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={!canEdit}
                    onClick={() => setVisibility(value)}
                    className="flex w-full cursor-pointer items-center gap-3 px-3.5 py-3 text-left transition-colors duration-150 enabled:hover:bg-ink/[0.03] disabled:cursor-default group-first/option:rounded-t-card group-last/option:rounded-b-card"
                  >
                    <Icon size={16} className={`shrink-0 transition-colors duration-150 ${active ? 'text-ink' : 'text-ink-3'}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium text-ink">{label}</span>
                      <span className="mt-0.5 block truncate text-[12px] text-ink-3">{accessDescription[value]}</span>
                    </span>
                    <span
                      aria-hidden
                      className={`grid size-[18px] shrink-0 place-items-center rounded-full transition-colors duration-150 ${
                        active ? 'bg-primary text-on-primary' : 'ring-1 ring-ink/20 ring-inset'
                      }`}
                    >
                      {active ? <Check size={11} strokeWidth={3} /> : null}
                    </span>
                  </button>
                  {value === 'selected' ? (
                    <Collapse open={active}>
                      <div className="px-3.5 pb-3.5">
                        <MemberPicker
                          selected={selectedMembers}
                          onChange={setSelectedMembers}
                          excludeUserIds={excludeUserIds}
                          canAddTeamMember={cloud.user?.role === 'admin'}
                          placeholder="Add people by name or email"
                          disabled={!canEdit}
                        />
                      </div>
                    </Collapse>
                  ) : null}
                </div>
              )
            })}
          </div>
        </div>

        {environment.field ? (
          <div>
            <span className={FIELD_LABEL}>Environment</span>
            <Select variant="field" aria-label="Environment" {...environment.field} disabled={!canEdit || save.isPending} />
            <p className="mt-2 text-[12px] text-ink-3">The repositories and tools new chats in this project start with.</p>
          </div>
        ) : null}
      </div>
    </Modal>
  )
}

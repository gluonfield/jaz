import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Folder, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import { ACCESS } from '@/components/cloud/access'
import { MemberPicker, type PickedMember } from '@/components/cloud/MemberPicker'
import { useProjectEnvironment } from '@/components/environments/ProjectEnvironment'
import { AgentModelControls, useNewThreadControls } from '@/components/session/useNewThreadControls'
import { Button } from '@/components/ui/Button'
import { Collapse } from '@/components/ui/Collapse'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { useToast } from '@/components/ui/toast'
import {
  createProject,
  updateProject,
  projectFoldersQuery,
  projectQuery,
  projectsQuery,
  saveProjectFolder,
  type Project,
  type ProjectInput,
  type ProjectVisibility,
} from '@/lib/api/projects'
import { useCloudCatalogScope, useCloudSession, useIsCloudOnly, useIsCloudViewer } from '@/lib/cloudSession'
import { activeCloudWorkspace } from '@/lib/cloudWorkspaceDisplay'
import { keys } from '@/lib/query/keys'
import { DeleteProjectDialog } from './DeleteProjectDialog'
import { FolderBrowserDialog } from './FolderBrowserDialog'

const ACCESS_ORDER: ProjectVisibility[] = ['private', 'selected', 'team']
const FIELD_LABEL = 'mb-2 block text-[13px] font-medium text-ink'

function initialSelectedMembers(project?: Project): PickedMember[] {
  return (project?.members ?? [])
    .filter((m): m is typeof m & { user_id: string } => Boolean(m.user_id && m.user_id !== project?.created_by))
    .map((m) => ({ user_id: m.user_id, email: m.email ?? '', display_name: m.display_name ?? m.email ?? m.user_id }))
}

type ProjectModalProps = {
  project?: Project
  onClose: () => void
  onCreated?: (project: Project) => void
  onDeleted?: () => void
}

// An existing project opens from its full record: lists omit members, and
// saving without them would drop "Specific people".
export function ProjectModal(props: ProjectModalProps) {
  const isViewer = useIsCloudViewer()
  const detail = useQuery({ ...projectQuery(props.project?.id ?? ''), enabled: Boolean(props.project) })
  const canEdit = !isViewer && props.project?.can_edit !== false
  const title = !props.project ? 'New project' : canEdit ? 'Edit project' : props.project.name
  if (!props.project || detail.data) return <ProjectForm {...props} project={detail.data} canEdit={canEdit} title={title} />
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

function ProjectForm({
  project,
  canEdit,
  title,
  onClose,
  onCreated,
  onDeleted,
}: ProjectModalProps & { canEdit: boolean; title: string }) {
  const cloud = useCloudSession()
  const cloudOnly = useIsCloudOnly()
  const { workspaceID } = useCloudCatalogScope()
  const queryClient = useQueryClient()
  const toast = useToast()
  const listed = useQuery({ ...projectsQuery, enabled: !project }).data ?? []
  // Optional fields are capabilities; a new project follows what the server already returns.
  const supports = (field: keyof Project) =>
    project ? project[field] !== undefined : !cloud.active || listed.some((item) => item[field] !== undefined)
  const cloudProject = project ? project.visibility !== undefined : cloud.active
  const [name, setName] = useState(project?.name ?? '')
  const [description, setDescription] = useState(project?.description ?? '')
  const [hasDefaultModel, setHasDefaultModel] = useState(Boolean(project?.default_model))
  const models = useNewThreadControls(undefined, { preset: project?.default_model, detached: true })
  const [visibility, setVisibility] = useState<ProjectVisibility>(project ? (project.visibility ?? 'selected') : 'private')
  const [selectedMembers, setSelectedMembers] = useState<PickedMember[]>(() => initialSelectedMembers(project))
  const environment = useProjectEnvironment(visibility, project?.default_environment_id, project?.id)
  const folders = useQuery({ ...projectFoldersQuery(workspaceID), enabled: !cloudOnly })
  const [folder, setFolder] = useState<string>()
  const [browsing, setBrowsing] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const boundFolder = project ? folders.data?.[project.id] ?? '' : ''
  const shownFolder = folder ?? boundFolder

  const save = useMutation({
    mutationFn: async () => {
      const input: ProjectInput = {
        name: name.trim(),
        ...(supports('description') ? { description: description.trim() } : {}),
        ...(supports('default_model') ? { default_model: hasDefaultModel ? `${models.runtime}/${models.model}` : '' } : {}),
        ...(cloudProject
          ? {
              visibility,
              member_user_ids: visibility === 'selected' ? selectedMembers.map((m) => m.user_id) : [],
              ...environment.input,
            }
          : {}),
      }
      const saved = await (project ? updateProject(project.id, input) : createProject(input))
      if (folder !== undefined && folder !== boundFolder) {
        queryClient.setQueryData(keys.projectFolders(workspaceID), await saveProjectFolder(workspaceID, saved.id, folder))
      }
      return saved
    },
    onSuccess: (saved) => {
      queryClient.setQueryData<Project[]>(keys.projectList, (list) =>
        project ? list?.map((item) => (item.id === saved.id ? { ...item, ...saved } : item)) : [...(list ?? []), saved])
      void queryClient.invalidateQueries({ queryKey: keys.projectList })
      void queryClient.invalidateQueries({ queryKey: keys.project(saved.id) })
      if (!project) onCreated?.(saved)
      toast(project ? `Updated ${saved.name}` : `Created ${saved.name}`)
      onClose()
    },
  })

  const creatorId = project ? project.created_by : cloud.user?.id
  const accessDescription: Record<ProjectVisibility, string> = {
    private: 'Only you',
    selected: 'You and the people you add',
    team: `All members of ${activeCloudWorkspace(cloud)?.org_name?.trim() || 'this workspace'}`,
  }
  const submit = () => {
    if (canEdit && name.trim() && !save.isPending) save.mutate()
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      title={title}
      footer={
        <>
          <div className="flex min-w-0 items-center gap-2">
            {project && canEdit ? (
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
            ) : null}
            {save.error ? (
              <p className="truncate text-[12px] text-danger" role="alert">
                {save.error.message}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="ghost" size="md" onClick={onClose}>
              {canEdit ? 'Cancel' : 'Close'}
            </Button>
            {canEdit ? (
              <Button variant="primary" size="md" disabled={!name.trim() || save.isPending} onClick={submit}>
                {save.isPending ? 'Saving…' : project ? 'Save' : 'Create project'}
              </Button>
            ) : null}
          </div>
        </>
      }
    >
      <fieldset disabled={!canEdit} className="min-w-0 space-y-6">
        <label className="block">
          <span className={FIELD_LABEL}>Name</span>
          <Input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit()
            }}
            placeholder="Q4 product launch"
          />
        </label>

        {supports('description') ? (
          <label className="block">
            <span className={FIELD_LABEL}>Description</span>
            <textarea
              value={description}
              rows={2}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What this project is for"
              className="w-full resize-y rounded-control bg-bg px-3 py-2 text-[13px] text-ink ring-1 ring-border outline-none transition duration-150 placeholder:text-ink-3 focus:ring-primary"
            />
          </label>
        ) : null}

        {supports('default_model') ? (
          <div>
            <span className={FIELD_LABEL}>Default model</span>
            {hasDefaultModel ? (
              <div className="flex items-center gap-1">
                <AgentModelControls controls={{ ...models, effortOptions: [], fastMode: undefined }} placement="below" disabled={!canEdit} />
                {canEdit ? (
                  <Button variant="ghost" size="sm" aria-label="No default model" onClick={() => setHasDefaultModel(false)}>
                    <X size={13} />
                  </Button>
                ) : null}
              </div>
            ) : canEdit ? (
              <Button variant="secondary" size="sm" onClick={() => setHasDefaultModel(true)}>
                Choose a model
              </Button>
            ) : (
              <p className="text-[13px] text-ink-3">None</p>
            )}
          </div>
        ) : null}

        {!cloudOnly && canEdit ? (
          <div>
            <span className={FIELD_LABEL}>Folder on this device</span>
            <div className="flex items-center gap-1">
              <Button variant="secondary" size="sm" className="min-w-0" title={shownFolder || undefined} onClick={() => setBrowsing(true)}>
                <Folder size={13} className="shrink-0" />
                <span className="truncate">{shownFolder || 'Choose a folder'}</span>
              </Button>
              {shownFolder ? (
                <Button variant="ghost" size="sm" aria-label="Remove folder" onClick={() => setFolder('')}>
                  <X size={13} />
                </Button>
              ) : null}
            </div>
            <p className="mt-2 text-[12px] text-ink-3">Chats here run in this folder.</p>
          </div>
        ) : null}

        {cloudProject ? (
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
                            excludeUserIds={creatorId ? [creatorId] : []}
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
        ) : null}

        {cloudProject && environment.field ? (
          <div>
            <span className={FIELD_LABEL}>Environment</span>
            <Select variant="field" aria-label="Environment" {...environment.field} disabled={!canEdit || save.isPending} />
            <p className="mt-2 text-[12px] text-ink-3">The repositories and tools new chats in this project start with.</p>
          </div>
        ) : null}
      </fieldset>
      {browsing ? (
        <FolderBrowserDialog initialPath={shownFolder} onChoose={setFolder} onClose={() => setBrowsing(false)} />
      ) : null}
      {confirmDelete && project ? (
        <DeleteProjectDialog
          project={project}
          onClose={() => setConfirmDelete(false)}
          onDeleted={() => {
            onClose()
            onDeleted?.()
          }}
        />
      ) : null}
    </Modal>
  )
}

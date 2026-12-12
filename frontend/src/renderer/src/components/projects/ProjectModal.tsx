import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { PickedMember } from '@/components/cloud/MemberPicker'
import { useProjectEnvironment } from '@/components/environments/ProjectEnvironment'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { useToast } from '@/components/ui/toast'
import type { CloudGitRepoSpec } from '@/lib/api/cloudThreadRepos'
import { machineBridgeQueryKey } from '@/lib/api/machineBridge'
import { createProject, type Project, type ProjectFolderInput, type ProjectInput, type ProjectVisibility } from '@/lib/api/projects'
import { useCloudSession, useIsCloudOnly } from '@/lib/cloudSession'
import { projectSettingsInput } from '@/lib/projectSettings'
import { keys } from '@/lib/query/keys'
import { AccessField, DefaultModelField, EnvironmentField, FIELD_LABEL, RepositoriesField } from './ProjectFields'
import { ProjectFoldersSection } from './ProjectFolders'

// The New project form. A project that exists is edited on its own page.
export function ProjectModal({ onClose, onCreated }: { onClose: () => void; onCreated?: (project: Project) => void }) {
  const cloud = useCloudSession()
  const cloudOnly = useIsCloudOnly()
  const queryClient = useQueryClient()
  const toast = useToast()
  const cloudProject = cloud.active || cloudOnly
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [defaultModel, setDefaultModel] = useState('')
  const [visibility, setVisibility] = useState<ProjectVisibility>('private')
  const [members, setMembers] = useState<PickedMember[]>([])
  const [environmentId, setEnvironmentId] = useState('')
  const environment = useProjectEnvironment(visibility, environmentId)
  const [repos, setRepos] = useState<CloudGitRepoSpec[]>([])
  const [folders, setFolders] = useState<ProjectFolderInput[]>([])

  const create = useMutation({
    mutationFn: () => {
      const draft: ProjectInput = { name, description }
      if (defaultModel) draft.default_model = defaultModel
      if (repos.length) draft.repos = repos
      if (folders.length) draft.local_folders = folders
      if (cloudProject) {
        draft.visibility = visibility
        if (visibility === 'selected') draft.member_user_ids = members.map((member) => member.user_id)
        const chosen = environment.under(visibility)
        if (chosen) draft.default_environment_id = chosen
      }
      return createProject(projectSettingsInput(draft))
    },
    onSuccess: (created) => {
      queryClient.setQueryData<Project[]>(keys.projectList, (list) => [...(list ?? []), created])
      void queryClient.invalidateQueries({ queryKey: keys.projectList })
      if (folders.length) void queryClient.invalidateQueries({ queryKey: machineBridgeQueryKey })
      onCreated?.(created)
      toast(`Created ${created.name}`)
      onClose()
    },
  })
  const submit = () => {
    if (name.trim() && !create.isPending) create.mutate()
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      title="New project"
      footer={
        <>
          <p className="min-w-0 truncate text-[12px] text-danger" role="alert">
            {create.error?.message}
          </p>
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="ghost" size="md" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" size="md" disabled={!name.trim() || create.isPending} onClick={submit}>
              {create.isPending ? 'Saving…' : 'Create project'}
            </Button>
          </div>
        </>
      }
    >
      <div className="min-w-0 space-y-6">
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

        <DefaultModelField value={defaultModel} canEdit onChange={setDefaultModel} />
        <RepositoriesField value={repos} canEdit includePersonal={!cloudProject || visibility === 'private'} onChange={setRepos} />
        <ProjectFoldersSection folders={folders} onChange={setFolders} />
        {cloudProject ? (
          <AccessField
            visibility={visibility}
            members={members}
            creatorId={cloud.user?.id}
            canEdit
            onVisibility={setVisibility}
            onMembers={setMembers}
          />
        ) : null}
        {cloudProject && environment.field ? (
          <EnvironmentField {...environment.field} disabled={create.isPending} onChange={setEnvironmentId} />
        ) : null}
      </div>
    </Modal>
  )
}

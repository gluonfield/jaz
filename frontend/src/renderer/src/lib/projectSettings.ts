import type { CloudGitRepoSpec } from '@/lib/api/cloudThreadRepos'
import type { EditedProject, ProjectEdit, ProjectFolderInput, ProjectInput, ProjectMember } from '@/lib/api/projects'

export function selectedProjectMembers(project?: Pick<EditedProject, 'members' | 'created_by'>): (ProjectMember & { user_id: string })[] {
  return (project?.members ?? []).filter(
    (member): member is ProjectMember & { user_id: string } => Boolean(member.user_id && member.user_id !== project?.created_by),
  )
}

function sameRows<T>(a: T[], b: T[], equal: (a: T, b: T) => boolean): boolean {
  return a.length === b.length && a.every((item, index) => equal(item, b[index]))
}

function sameRepo(a: CloudGitRepoSpec, b: CloudGitRepoSpec): boolean {
  return a.repo === b.repo && (a.base_branch ?? '') === (b.base_branch ?? '') && (a.mount_dir ?? '') === (b.mount_dir ?? '')
}

function sameFolder(a: ProjectFolderInput, b: ProjectFolderInput): boolean {
  return a.id === b.id && a.device_id === b.device_id && a.path === b.path && a.label === b.label &&
    a.is_default === b.is_default && a.worktree_mode === b.worktree_mode && a.repo_slug === b.repo_slug
}

// What a save sends: only the settings that differ from the project, so
// renaming it never resends its members.
export function projectSettingsInput({ members, ...settings }: ProjectEdit, project?: EditedProject): ProjectInput {
  const input: ProjectInput = settings
  if (members) input.member_user_ids = members.map((member) => member.user_id)
  if (input.name !== undefined) input.name = input.name.trim()
  if (input.description !== undefined) input.description = input.description.trim()
  if (!project) return input

  if (input.name === project.name.trim()) delete input.name
  if (input.description === (project.description ?? '').trim()) delete input.description
  if (input.default_model === (project.default_model ?? '')) delete input.default_model
  if (input.default_environment_id === (project.default_environment_id ?? '')) delete input.default_environment_id
  if (input.repos && sameRows(input.repos, project.repos ?? [], sameRepo)) delete input.repos
  if (input.local_folders && sameRows(input.local_folders, project.local_folders ?? [], sameFolder)) delete input.local_folders

  const visibility = project.visibility ?? 'selected'
  if (input.visibility === visibility) delete input.visibility
  if (input.member_user_ids && visibility === 'selected') {
    const current = new Set(selectedProjectMembers(project).map((member) => member.user_id))
    if (input.member_user_ids.length === current.size && input.member_user_ids.every((id) => current.has(id))) {
      delete input.member_user_ids
    }
  }
  return input
}

import { queryOptions } from '@tanstack/react-query'
import { ApiError } from '@/lib/api/response'
import type { VersionedMarkdownSource } from '@/lib/versionedMarkdown'
import { keys } from '@/lib/query/keys'
import { apiEmbeddedGetUrl, del, get, patch, post, put, request } from './client'
import type { CloudGitRepoSpec, CloudThreadRepoStatus } from './cloudThreadRepos'
import type { BotAvatar, Loop } from './types'

export type ProjectVisibility = 'private' | 'team' | 'selected'

export interface ProjectMember {
  user_id?: string
  email?: string
  display_name?: string
}

// Admins change a project's settings, members add to it, viewers only read it.
export type ProjectRole = 'admin' | 'member' | 'viewer'

export type WorktreeMode = 'lazy' | 'always' | 'off'

// A folder on one of its owner's computers; nobody else sees it.
export interface ProjectLocalFolder {
  id: string
  device_id: string
  path: string
  label: string
  is_default: boolean
  worktree_mode: WorktreeMode
  repo_slug?: string
}

// A folder added from this computer gets its identity and worktree mode when the project saves.
export type ProjectFolderInput = Partial<ProjectLocalFolder> & Pick<ProjectLocalFolder, 'path' | 'is_default'>

// A project while one of its settings saves: a folder just added has no identity yet.
export type EditedProject = Omit<Project, 'local_folders'> & { local_folders?: ProjectFolderInput[] }

// Local and Cloud serve the same Project; visibility and members are Cloud's.
export interface Project {
  id: string
  name: string
  description: string
  archived: boolean
  default_model: string
  role: ProjectRole
  repos?: CloudGitRepoSpec[]
  local_folders?: ProjectLocalFolder[]
  file_count?: number
  created_at?: string
  updated_at?: string
  visibility?: ProjectVisibility
  created_by?: string
  default_environment_id?: string
  member_count?: number
  members?: ProjectMember[]
  // A paused project's routines wait; its coordinator is the bot that runs it.
  paused?: boolean
  coordinator_bot_id?: string
  status_canvas_revision?: number
}

export type ProjectInput = Partial<
  Pick<
    Project,
    'name' | 'description' | 'archived' | 'default_model' | 'visibility' | 'default_environment_id' | 'paused' | 'coordinator_bot_id'
  >
> & { member_user_ids?: string[]; repos?: CloudGitRepoSpec[]; local_folders?: ProjectFolderInput[] }

// Settings as the page and the New project form hold them: the people picked, sent as their IDs.
export type ProjectEdit = Omit<ProjectInput, 'member_user_ids'> & { members?: (ProjectMember & { user_id: string })[] }

export type ProjectOverviewState = 'working' | 'needs_attention' | 'ready_for_review' | 'idle' | 'resolved'

export interface ProjectWorkerProgress {
  status: 'idle' | 'queued' | 'running' | 'failed'
  thinking?: boolean
  active_tool?: { tool: string; title?: string }
}

export interface ProjectOverviewThread {
  id: string
  title: string
  overview_state: ProjectOverviewState
  parent_thread_id?: string
  git_repos?: CloudThreadRepoStatus[]
  updated_at: string
  last_attention_at?: string
  worker?: ProjectWorkerProgress
  todo: { completed: number; total: number }
  child_tally?: { done: number; total: number }
  children?: ProjectOverviewThread[]
}

export interface ProjectStatusCanvas {
  title?: string
  html: string
}

export interface ProjectCoordinator {
  bot_id: string
  name: string
  avatar?: BotAvatar
  status: 'idle' | 'running' | 'error'
  preview?: string
  worker?: ProjectWorkerProgress
}

export interface ProjectOverviewArtifact {
  id: string
  title: string
  thread_id?: string
  app_id?: string
  updated_at: string
}

export type ProjectOverviewRoutine = Loop & { effective_status: 'active' | 'paused'; running: boolean }

// One live read of a project: the same for Local and Cloud, kept current by
// its event stream.
export interface ProjectOverview {
  project: Project
  status_canvas?: ProjectStatusCanvas | null
  coordinator?: ProjectCoordinator | null
  threads: ProjectOverviewThread[]
  routines: ProjectOverviewRoutine[]
  artifacts: ProjectOverviewArtifact[]
  files: ProjectFile[]
  counts: { working_threads: number; needs_attention: number; ready_for_review: number }
}

export interface ProjectFile {
  path: string
  name: string
  kind: 'dir' | 'file'
  size_bytes: number
  content_type?: string
  updated_at: string
}

export const projectPath = (id: string, rest = '') => `/v1/spaces/${encodeURIComponent(id)}${rest}`
const filePath = (id: string, rest: string, path: string) =>
  projectPath(id, `/files${rest}?path=${encodeURIComponent(path)}`)

const listProjects = (archived: boolean) =>
  queryOptions({
    queryKey: archived ? keys.archivedProjectList : keys.projectList,
    queryFn: async ({ signal }) =>
      (await get<{ spaces: Project[] | null }>(archived ? '/v1/spaces?archived=true' : '/v1/spaces', { signal })).spaces ?? [],
    staleTime: 15_000,
  })

export const projectsQuery = listProjects(false)
export const archivedProjectsQuery = listProjects(true)

export const projectQuery = (id: string) =>
  queryOptions({
    queryKey: keys.project(id),
    queryFn: ({ signal }) => get<Project>(projectPath(id), { signal }),
    staleTime: 15_000,
  })

export const projectStartFolderQuery = (id: string) =>
  queryOptions({
    queryKey: [...keys.project(id), 'start-folder'],
    queryFn: ({ signal }) => get<{ path: string; default_worktree?: boolean } | null>(projectPath(id, '/start-folder'), { signal }),
    staleTime: 15_000,
    retry: false,
  })

export const projectOverviewPath = (id: string) => projectPath(id, '/overview')

export const projectOverviewQuery = (id: string) =>
  queryOptions({
    queryKey: keys.projectOverview(id),
    queryFn: ({ signal }) => get<ProjectOverview>(projectOverviewPath(id), { signal }),
    staleTime: 15_000,
  })

export function createProject(input: ProjectInput): Promise<Project> {
  return post<Project>('/v1/spaces', input)
}

export function updateProject(id: string, input: ProjectInput): Promise<Project> {
  return patch<Project>(projectPath(id), input)
}

export function deleteProject(id: string): Promise<{ deleted: boolean; id: string }> {
  return del(projectPath(id))
}

export const projectFilesQuery = (id: string, path: string) =>
  queryOptions({
    queryKey: keys.projectFiles(id, path),
    queryFn: async ({ signal }) =>
      (await get<{ entries: ProjectFile[] | null }>(filePath(id, '', path), { signal })).entries ?? [],
  })

export function uploadProjectFile(id: string, path: string, file: File): Promise<ProjectFile> {
  return request(filePath(id, '/content', path), {
    method: 'PUT',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  })
}

export function projectFileUrl(id: string, path: string): string {
  return apiEmbeddedGetUrl(filePath(id, '/content', path))
}

export function makeProjectDir(id: string, path: string, parents = false): Promise<ProjectFile> {
  return post(projectPath(id, '/files/mkdir'), { path, parents })
}

export function renameProjectFile(id: string, oldPath: string, newPath: string): Promise<ProjectFile> {
  return post(projectPath(id, '/files/rename'), { old_path: oldPath, new_path: newPath })
}

export function deleteProjectFile(id: string, path: string): Promise<unknown> {
  return del(`${filePath(id, '', path)}&recursive=1`)
}

type MemoryPage = { body_md: string; version: string }

function memoryPath(id: string): string {
  return `/v1/memory/pages/SHORT_TERM?scope=space&scope_id=${encodeURIComponent(id)}`
}

export function projectMemorySource(id: string): VersionedMarkdownSource {
  return {
    queryKey: keys.projectMemory(id),
    load: (signal) =>
      get<MemoryPage>(memoryPath(id), { signal }).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 404) return { body_md: '', version: '' }
        throw error
      }),
    save: (content, expectedVersion) => put<MemoryPage>(memoryPath(id), { content, expected_version: expectedVersion }),
  }
}

export function splitDefaultModel(value = ''): { runtime: string; model: string } {
  const slash = value.indexOf('/')
  return slash > 0 ? { runtime: value.slice(0, slash), model: value.slice(slash + 1) } : { runtime: '', model: '' }
}

import { queryOptions } from '@tanstack/react-query'
import { ApiError } from '@/lib/api/response'
import type { VersionedMarkdownSource } from '@/lib/versionedMarkdown'
import { keys } from '@/lib/query/keys'
import { apiEmbeddedGetUrl, del, get, patch, post, put, request } from './client'
import { cloudWorkspaceHeaders } from './cloudScope'

export type ProjectVisibility = 'private' | 'team' | 'selected'

export interface ProjectMember {
  user_id?: string
  email?: string
  display_name?: string
}

// Admins change a project's settings, members add to it, viewers only read it.
export type ProjectRole = 'admin' | 'member' | 'viewer'

// Local and Cloud serve the same Project; visibility and members are Cloud's.
export interface Project {
  id: string
  name: string
  description: string
  starred: boolean
  archived: boolean
  default_model: string
  role: ProjectRole
  file_count?: number
  created_at?: string
  updated_at?: string
  visibility?: ProjectVisibility
  created_by?: string
  default_environment_id?: string
  member_count?: number
  members?: ProjectMember[]
}

export type ProjectInput = Partial<
  Pick<Project, 'name' | 'description' | 'starred' | 'archived' | 'default_model' | 'visibility' | 'default_environment_id'>
> & { member_user_ids?: string[] }

export interface ProjectFile {
  path: string
  name: string
  kind: 'dir' | 'file'
  size_bytes: number
  content_type?: string
  updated_at: string
}

const projectPath = (id: string, rest = '') => `/v1/spaces/${encodeURIComponent(id)}${rest}`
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

export function makeProjectDir(id: string, path: string): Promise<ProjectFile> {
  return post(projectPath(id, '/files/mkdir'), { path, parents: false })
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

type FolderBindings = Record<string, string>

const foldersPath = '/v1/project-folders'

export const projectFoldersQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: keys.projectFolders(workspaceId),
    queryFn: ({ signal }) => get<FolderBindings>(foldersPath, { signal, headers: cloudWorkspaceHeaders(workspaceId) }),
    staleTime: 15_000,
  })

export function saveProjectFolder(workspaceId: string, projectId: string, path: string): Promise<FolderBindings> {
  return request(foldersPath, {
    method: 'PUT',
    headers: { ...cloudWorkspaceHeaders(workspaceId), 'Content-Type': 'application/json' },
    body: JSON.stringify({ space_id: projectId, path }),
  })
}

export function splitDefaultModel(value = ''): { runtime: string; model: string } {
  const slash = value.indexOf('/')
  return slash > 0 ? { runtime: value.slice(0, slash), model: value.slice(slash + 1) } : { runtime: '', model: '' }
}

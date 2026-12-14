import type { CloudEnvironment, EgressCeiling, EnvironmentDraft, EnvironmentEgress, EnvironmentPublish } from '@/lib/api/cloudEnvironments'
import type { Project, ProjectVisibility } from '@/lib/api/projects'

// The built-in environment, whose threads pick their own repositories. A thread
// created with this environment_id skips its Project's environment; a thread
// created with no environment_id resolves Project default, then Default, on the server.
export const DEFAULT_ENVIRONMENT_ID = 'default'
export const DEFAULT_ENVIRONMENT_NAME = 'Default environment'

export function environmentFitsThread(environment: CloudEnvironment, projectId?: string): boolean {
  return environment.visibility !== 'space' || Boolean(projectId && projectId === environment.space_id)
}

export function environmentFitsProject(environment: CloudEnvironment, visibility: ProjectVisibility, projectId?: string): boolean {
  return environmentFitsThread(environment, projectId) && (environment.visibility !== 'only_me' || visibility === 'private')
}

export function startableEnvironments(environments: CloudEnvironment[]): CloudEnvironment[] {
  return environments.filter((environment) => environment.published_version !== undefined && !environment.disabled)
}

// What an environment brings, in a line: its own description, else its repositories.
export function environmentSummary({ description, repos }: Pick<CloudEnvironment, 'description' | 'repos'>): string {
  return description?.trim() || repos.map(({ repo }) => repo.split('/').at(-1)).join(', ')
}

export interface ThreadEnvironment {
  // Absent for the built-in Default environment.
  environment?: CloudEnvironment
  // What a new thread sends; absent lets the server resolve Project, then Default.
  requestId?: string
  // Environments without pinned repositories can use thread-level repositories.
  picksRepos: boolean
}

// Mirrors the server's resolution so the composer shows what a thread will get:
// an explicit choice wins, then the Project's environment, then Default. A
// choice that can no longer be used falls through as if it was never made.
export function resolveThreadEnvironment(
  environments: CloudEnvironment[],
  chosenId: string | undefined,
  space?: Project,
): ThreadEnvironment {
  const usable = startableEnvironments(environments).filter((environment) => environmentFitsThread(environment, space?.id))
  const chosen = usable.find((environment) => environment.id === chosenId)
  if (chosen) return { environment: chosen, requestId: chosen.id, picksRepos: chosen.allows_repo_selection ?? false }
  if (chosenId === DEFAULT_ENVIRONMENT_ID) return { requestId: DEFAULT_ENVIRONMENT_ID, picksRepos: true }
  const project = usable.find((environment) => environment.id === space?.default_environment_id)
  if (project) return { environment: project, picksRepos: project.allows_repo_selection ?? false }
  return { picksRepos: !space?.default_environment_id }
}

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)

export function draftChanged(base: EnvironmentDraft, draft: EnvironmentDraft): boolean {
  return !same(base, draft)
}

// The setup agent and the editor write the same draft. Fields the other side
// changed since `base` are taken; a field edited on both sides keeps the
// editor's value, which the next save then writes.
export function mergeDraft(base: EnvironmentDraft, local: EnvironmentDraft, remote: EnvironmentDraft): EnvironmentDraft {
  const merged: Record<string, unknown> = { ...remote }
  for (const key of Object.keys(local) as (keyof EnvironmentDraft)[]) {
    if (!same(local[key], base[key])) merged[key] = local[key]
  }
  return merged as unknown as EnvironmentDraft
}

export type EnvironmentStatusTone = 'idle' | 'working' | 'ok' | 'danger'

export interface EnvironmentStatus {
  tone: EnvironmentStatusTone
  label: string
  detail?: string
}

type PublishState = Pick<CloudEnvironment, 'publish' | 'published_version'> & { revision?: number }

export function confirmedPublish({ publish, published_version }: PublishState): EnvironmentPublish | undefined {
  return publish?.status === 'published' && publish.version === published_version ? publish : undefined
}

export function snapshotWarming(publish?: EnvironmentPublish): boolean {
  return publish?.snapshot_status === 'queued' || publish?.snapshot_status === 'preparing'
}

// The latest publish is the draft as it stands. The list has no draft
// revision to compare, so a published environment counts as current there.
function publishedAsDrafted(environment: PublishState): boolean {
  const publish = confirmedPublish(environment)
  return !!publish && (environment.revision === undefined || publish.revision === environment.revision)
}

// One line for the editor footer and the environments list.
export function environmentStatus(environment: PublishState, unsaved = false): EnvironmentStatus {
  const { publish } = environment
  if (publish?.status === 'preparing') return { tone: 'working', label: publish.stage === 'queued' ? 'Publish queued' : 'Preparing to publish' }
  if (unsaved) return { tone: 'idle', label: 'Unsaved changes' }
  if (publish?.status === 'failed') return { tone: 'danger', label: 'Preparation failed', detail: publish.error }
  if (environment.published_version === undefined) return { tone: 'idle', label: 'Draft' }
  return publishedAsDrafted(environment) ? { tone: 'ok', label: 'Published' } : { tone: 'idle', label: 'Published, with unpublished changes' }
}

// The internet access an environment gets, capped by the workspace's ceiling.
export function internetLevel(egress: EnvironmentEgress, ceiling: EgressCeiling): 'none' | 'trusted' | 'full' {
  if (egress.all && ceiling === 'full') return 'full'
  return egress.package_manager_domains && ceiling !== 'no_internet' ? 'trusted' : 'none'
}

// Reads a host out of whatever URL or host the user pasted.
function pastedHost(input: string): URL | undefined {
  const trimmed = input.trim().toLowerCase()
  if (!trimmed) return undefined
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`)
  } catch {
    return undefined
  }
}

export function secretHost(input: string): string {
  return pastedHost(input)?.hostname ?? ''
}

// Allowed domains may carry a port and a leading wildcard label.
export function parseDomains(input: string): string[] {
  return [...new Set(input.split(/[\s,]+/).map((entry) => pastedHost(entry)?.host ?? '').filter(Boolean))]
}

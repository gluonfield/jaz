import { expect, test } from 'bun:test'
import { environmentFitsProject, environmentStatus, environmentSummary, internetLevel, mergeDraft, parseDomains, resolveThreadEnvironment, secretHost } from '@/lib/cloudEnvironments'

const repo = (name) => ({ repo: name })
const environment = (id, visibility, extra = {}) => ({
  id, name: id, visibility, owner_user_id: 'u1', can_edit: true, published_version: 1, repos: [repo(`acme/${id}`)], updated_at: '', ...extra,
})
const shared = environment('shared', 'org')
const mine = environment('mine', 'only_me')
const all = [shared, mine, environment('draft', 'org', { published_version: undefined }), environment('off', 'org', { disabled: true })]

test('a thread uses the chosen environment, then its project default, then Default', () => {
  const project = { id: 's1', name: 'Launch', visibility: 'team', default_environment_id: 'shared' }
  expect(resolveThreadEnvironment(all, 'mine', undefined)).toEqual({ environment: mine, requestId: 'mine', picksRepos: false })
  expect(resolveThreadEnvironment(all, undefined, project)).toEqual({ environment: shared, picksRepos: false })
  expect(resolveThreadEnvironment(all, 'default', project)).toEqual({ requestId: 'default', picksRepos: true })
  expect(resolveThreadEnvironment(all, undefined, undefined)).toEqual({ picksRepos: true })
  expect(resolveThreadEnvironment([], undefined, project)).toEqual({ picksRepos: false })
})

test('personal environments can start a thread in a team project without becoming a shared default', () => {
  expect(resolveThreadEnvironment(all, 'mine', { id: 's1', visibility: 'team' }).requestId).toBe('mine')
  expect(environmentFitsProject(mine, 'team', 's1')).toBe(false)
  expect(environmentFitsProject(mine, 'selected', 's1')).toBe(false)
  expect(environmentFitsProject(mine, 'private', 's1')).toBe(true)
})

test('an environment that cannot start the thread is never sent', () => {
  const project = { id: 's1', name: 'Launch', visibility: 'team' }
  const scoped = environment('scoped', 'space', { space_id: project.id })
  expect(resolveThreadEnvironment([scoped], 'scoped', project).requestId).toBe('scoped')
  expect(resolveThreadEnvironment([scoped], 'scoped', { ...project, id: 's2' }).requestId).toBeUndefined()
  for (const id of ['draft', 'off', 'gone']) {
    expect(resolveThreadEnvironment(all, id, project)).toEqual({ picksRepos: true })
  }
  expect(resolveThreadEnvironment(all, 'mine', { ...project, visibility: 'private' }).requestId).toBe('mine')
})

test('merging keeps the editor\'s changes and takes the setup agent\'s other fields', () => {
  const base = { name: 'New environment', install_script: '', egress: { all: false, package_manager_domains: true, additional_allowed_domains: [] } }
  const local = { ...base, name: 'API services' }
  const remote = { ...base, install_script: 'npm ci', name: 'jaz' }
  expect(mergeDraft(base, local, remote)).toEqual({ ...base, name: 'API services', install_script: 'npm ci' })
  expect(mergeDraft(base, base, remote)).toEqual(remote)
})

test('status reports preparation first, then unsaved and unpublished work', () => {
  const published = { published_version: 2, revision: 5, publish: { version: 2, revision: 5, status: 'published' } }
  expect(environmentStatus(published)).toEqual({ tone: 'ok', label: 'Published' })
  expect(environmentStatus(published, true).label).toBe('Unsaved changes')
  expect(environmentStatus({ ...published, revision: 6 }).label).toBe('Published, with unpublished changes')
  expect(environmentStatus({ revision: 1 }).label).toBe('Draft')
  expect(environmentStatus({ ...published, publish: { version: 3, revision: 6, status: 'preparing', stage: 'queued' } }, true))
    .toEqual({ tone: 'working', label: 'Publish queued' })
  expect(environmentStatus({ ...published, publish: { version: 3, revision: 6, status: 'failed', error: 'npm ci exited 1' } }))
    .toEqual({ tone: 'danger', label: 'Preparation failed', detail: 'npm ci exited 1' })
})

test('pasted hosts are reduced to what the server accepts', () => {
  expect(secretHost(' https://NPM.Example.com/path?x=1 ')).toBe('npm.example.com')
  expect(secretHost('not a host')).toBe('')
  expect(parseDomains('api.example.com, https://files.example.com/a\n*.example.org:8443 api.example.com'))
    .toEqual(['api.example.com', 'files.example.com', '*.example.org:8443'])
})

test('internet access never shows above the workspace ceiling', () => {
  const open = { all: true, package_manager_domains: true, additional_allowed_domains: [] }
  expect(internetLevel(open, 'full')).toBe('full')
  expect(internetLevel(open, 'allowlist')).toBe('trusted')
  expect(internetLevel(open, 'no_internet')).toBe('none')
  expect(internetLevel({ ...open, all: false, package_manager_domains: false }, 'full')).toBe('none')
})

test('an environment is summarised by its description, else its repositories', () => {
  expect(environmentSummary({ repos: [repo('acme/api'), repo('acme/web')] })).toBe('api, web')
  expect(environmentSummary({ description: ' Backend services ', repos: [repo('acme/api')] })).toBe('Backend services')
})

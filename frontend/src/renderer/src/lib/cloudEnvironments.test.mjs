import { expect, test } from 'bun:test'
import { environmentStatus, mergeDraft, parseDomains, resolveThreadEnvironment, secretHost } from '@/lib/cloudEnvironments'

const repo = (name) => ({ repo: name })
const environment = (id, visibility, extra = {}) => ({
  id, name: id, visibility, owner_user_id: 'u1', can_edit: true, published_version: 1, repos: [repo(`acme/${id}`)], updated_at: '', ...extra,
})
const shared = environment('shared', 'org')
const mine = environment('mine', 'only_me')
const all = [shared, mine, environment('draft', 'org', { published_version: undefined }), environment('off', 'org', { disabled: true })]

test('a thread uses the chosen environment, then its project default, then Default', () => {
  const project = { id: 's1', name: 'Launch', visibility: 'team', default_environment_id: 'shared', default_git_repos: [repo('acme/legacy')] }
  expect(resolveThreadEnvironment(all, 'mine', undefined)).toEqual({ environment: mine, fromProject: false, requestId: 'mine', repos: mine.repos })
  expect(resolveThreadEnvironment(all, undefined, project)).toEqual({ environment: shared, fromProject: true, repos: shared.repos })
  expect(resolveThreadEnvironment(all, 'default', project)).toEqual({ fromProject: false, requestId: 'default', repos: [] })
  expect(resolveThreadEnvironment(all, undefined, undefined)).toEqual({ fromProject: false })
})

test('an environment that cannot start the thread is never sent', () => {
  const project = { id: 's1', name: 'Launch', visibility: 'team', default_git_repos: [repo('acme/legacy')] }
  for (const id of ['mine', 'draft', 'off', 'gone']) {
    expect(resolveThreadEnvironment(all, id, project)).toEqual({ fromProject: false })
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
    .toEqual({ tone: 'working', label: 'Queued' })
  expect(environmentStatus({ ...published, publish: { version: 3, revision: 6, status: 'failed', error: 'npm ci exited 1' } }))
    .toEqual({ tone: 'danger', label: 'Preparation failed', detail: 'npm ci exited 1' })
})

test('pasted hosts are reduced to what the server accepts', () => {
  expect(secretHost(' https://NPM.Example.com/path?x=1 ')).toBe('npm.example.com')
  expect(secretHost('not a host')).toBe('')
  expect(parseDomains('api.example.com, https://files.example.com/a\n*.example.org:8443 api.example.com'))
    .toEqual(['api.example.com', 'files.example.com', '*.example.org:8443'])
})

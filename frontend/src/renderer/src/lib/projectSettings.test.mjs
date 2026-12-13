import { expect, test } from 'bun:test'
import { projectSettingsInput } from './projectSettings.ts'

test('renaming a populated project sends only its name', () => {
  const project = {
    name: 'Pumps',
    description: 'Bids',
    visibility: 'selected',
    created_by: 'owner',
    members: [{ user_id: 'owner' }, { user_id: 'one' }, { user_id: 'two' }],
    default_model: 'claude/opus',
    default_environment_id: 'builds',
    repos: [{ repo: 'sample/pumps', mount_dir: 'pumps' }],
    local_folders: [{ id: 'folder', path: '/projects/pumps', is_default: true }],
  }
  expect(projectSettingsInput({
    name: ' Pumps and valves ',
    description: 'Bids',
    visibility: 'selected',
    members: [{ user_id: 'two' }, { user_id: 'one' }],
    default_model: 'claude/opus',
    default_environment_id: 'builds',
    repos: [{ mount_dir: 'pumps', repo: 'sample/pumps' }],
    local_folders: [{ path: '/projects/pumps', is_default: true, id: 'folder' }],
  }, project)).toEqual({ name: 'Pumps and valves' })
})

test('saving Specific people keeps an explicit empty membership edit', () => {
  const access = { visibility: 'selected', members: [] }
  expect(projectSettingsInput(access, { name: 'Pumps', visibility: 'team' })).toEqual({ visibility: 'selected', member_user_ids: [] })
  expect(projectSettingsInput(access, {
    name: 'Pumps', visibility: 'selected', members: [{ user_id: 'one' }],
  })).toEqual({ member_user_ids: [] })
})

test('opening a project to everyone sends its access alone, and its environment only when that is dropped', () => {
  const project = {
    name: 'Pumps', visibility: 'selected', default_environment_id: 'builds', members: [{ user_id: 'one' }],
  }
  expect(projectSettingsInput({ visibility: 'team', default_environment_id: 'builds' }, project)).toEqual({ visibility: 'team' })
  expect(projectSettingsInput({ visibility: 'team', default_environment_id: '' }, project)).toEqual({
    visibility: 'team', default_environment_id: '',
  })
})

import { describe, expect, test } from 'bun:test'
import {
  SESSION_PAGE_SIZE,
  applySessionDragOrder,
  orderProjects,
  sessionDisplayBlocks,
  sessionPage,
  sidebarSessionSections,
} from './sidebarSessionModel'

function session(id, { space, pinned = false, parent, at = '2026-11-21T04:00:00Z' } = {}) {
  return {
    id,
    parent_id: parent,
    pinned,
    space_id: space,
    updated_at: at,
    last_attention_at: at,
  }
}

const ALPHA = { id: 'prj_alpha', name: 'Alpha' }
const BETA = { id: 'prj_beta', name: 'Beta' }

describe('sidebar session organization', () => {
  test('shows fifty recent sessions before exposing the remainder', () => {
    const sessions = Array.from({ length: 55 }, (_, index) => session(`session-${index}`))
    const { recentItems } = sidebarSessionSections(sessions)

    const page = sessionPage(recentItems, SESSION_PAGE_SIZE)

    expect(page.items).toHaveLength(50)
    expect(page.total).toBe(55)
  })

  test('keeps each recent child under its own parent despite interleaved attention times', () => {
    const sections = sidebarSessionSections([
      session('other', { at: '2026-11-21T04:06:00Z' }),
      session('copilot-child', { parent: 'copilot', at: '2026-11-21T04:05:00Z' }),
      session('rust-child', { parent: 'rust', at: '2026-11-21T04:14:00Z' }),
      session('copilot', { at: '2026-11-13T11:38:00Z' }),
      session('rust', { at: '2026-11-21T04:02:00Z' }),
    ])

    expect(sections.recentItems.map(({ session, child }) => [session.id, child])).toEqual([
      ['rust', false],
      ['rust-child', true],
      ['other', false],
      ['copilot', false],
      ['copilot-child', true],
    ])
  })

  test('files a thread and its children under the project named by the parent space_id', () => {
    const { groups, ungrouped } = sidebarSessionSections([
      session('parent', { space: BETA.id }),
      session('child', { space: ALPHA.id, parent: 'parent' }),
      { ...session('folder-only'), runtime_ref: { project_path: '/alpha', cwd: '/alpha' } },
    ], { projects: [ALPHA, BETA] })

    expect(groups.map((group) => [group.key, group.items.map(({ session, child }) => [session.id, child])])).toEqual([
      [ALPHA.id, []],
      [BETA.id, [['parent', false], ['child', true]]],
    ])
    expect(ungrouped.map((item) => item.session.id)).toEqual(['folder-only'])
  })

  test.each(['project', 'date', 'status', 'none'])('keeps pinned families together when grouped by %s', (groupBy) => {
    const { pinnedItems, recentItems, groups, ungrouped } = sidebarSessionSections([
      session('grandchild', { parent: 'child', at: '2026-11-21T04:14:00Z' }),
      session('pinned-child', { pinned: true, parent: 'recent' }),
      session('other-child', { parent: 'pinned', space: BETA.id }),
      session('recent', { space: BETA.id }),
      session('pinned', { pinned: true, space: ALPHA.id }),
      session('child', { parent: 'pinned' }),
      session('recent-child', { parent: 'recent' }),
    ], { projects: [ALPHA, BETA], groupBy })

    expect(pinnedItems.map(({ session, child }) => [session.id, child])).toEqual([
      ['pinned', false],
      ['child', true],
      ['grandchild', true],
      ['other-child', true],
      ['pinned-child', false],
    ])
    expect(recentItems.map(({ session, child }) => [session.id, child])).toEqual([
      ['recent', false],
      ['recent-child', true],
    ])
    const groupedRecent = [...groups.flatMap((group) => group.items), ...ungrouped]
    expect(groupedRecent.map(({ session }) => session.id)).toEqual(['recent', 'recent-child'])
  })

  test('keeps project expansion independent from the no-project page', () => {
    const projectID = 'ungrouped'
    const projectSessions = Array.from(
      { length: 55 },
      (_, index) => session(`project-${index}`, { space: projectID }),
    )
    const ungroupedSessions = Array.from(
      { length: 55 },
      (_, index) => session(`ungrouped-${index}`),
    )
    const sections = sidebarSessionSections(
      [session('pinned', { pinned: true }), ...projectSessions, ...ungroupedSessions],
      { projects: [{ id: projectID, name: 'Named project' }] },
    )

    const blocks = sessionDisplayBlocks(
      sections.groups,
      sections.ungrouped,
      new Set([projectID]),
      false,
      new Set(),
    )
    const project = blocks.find((block) => block.kind === 'project')
    const ungrouped = blocks.find((block) => block.kind === 'ungrouped')

    expect(sections.pinnedItems.map((entry) => entry.session.id)).toEqual(['pinned'])
    expect(project?.items).toHaveLength(55)
    expect(ungrouped?.items).toHaveLength(5)
    expect(new Set(blocks.map((block) => block.key)).size).toBe(blocks.length)
  })

  test('shows five conversations per folder and expands only the requested folder', () => {
    const groups = ['physicslab', 'jaz'].map((key) => ({
      key,
      label: key,
      items: Array.from({ length: 12 }, (_, index) => ({ session: session(`${key}-${index}`), child: false })),
    }))
    const initial = sessionDisplayBlocks(groups, [], new Set(), false, new Set())

    expect(initial.map((block) => block.items.length)).toEqual([5, 5])
    expect(initial[0].items.map((entry) => entry.session.id)).toEqual([
      'physicslab-0', 'physicslab-1', 'physicslab-2', 'physicslab-3', 'physicslab-4',
    ])

    const expanded = sessionDisplayBlocks(groups, [], new Set(['physicslab']), false, new Set())
    expect(expanded.map((block) => block.items.length)).toEqual([12, 5])
  })

  test.each([
    '2026-10-07T12:00:00Z',
    '2026-10-05T12:00:00Z',
    '2026-10-01T12:00:00Z',
  ])('keeps every project above Recents with ungrouped activity at %s', (at) => {
    const sections = sidebarSessionSections([
      session('alpha', { space: ALPHA.id, at: '2026-10-06T12:00:00Z' }),
      session('beta', { space: BETA.id, at: '2026-10-04T12:00:00Z' }),
      session('recent', { at }),
    ], { projects: [ALPHA, BETA] })

    for (const order of [null, ['project:prj_beta', 'ungrouped', 'project:prj_alpha']]) {
      const groups = applySessionDragOrder(sections.groups, order)
      const blocks = sessionDisplayBlocks(groups, sections.ungrouped, new Set(), false, new Set())

      expect(blocks.map((block) => block.key)).toEqual(
        order ? ['project:prj_beta', 'project:prj_alpha', 'ungrouped'] : ['project:prj_alpha', 'project:prj_beta', 'ungrouped'],
      )
    }
  })

  test('preserves project drag order independently of the no-project block', () => {
    const groups = [
      { key: '/alpha', label: 'Alpha', items: [] },
      { key: '/beta', label: 'Beta', items: [] },
    ]

    const ordered = applySessionDragOrder(groups, ['project:/beta', 'ungrouped', 'project:/alpha'])

    expect(ordered.map((group) => group.key)).toEqual(['/beta', '/alpha'])
  })

  test('orders projects by the saved order, then the server order, whatever a legacy star says', () => {
    const projects = [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B', starred: true },
      { id: 'c', name: 'C' },
      { id: 'd', name: 'D', starred: false },
      { id: 'e', name: 'E', starred: true },
    ]

    expect(orderProjects(projects, []).map((project) => project.id)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(orderProjects(projects, ['d', 'e', 'c']).map((project) => project.id)).toEqual(['d', 'e', 'c', 'a', 'b'])
  })
})


test('keeps saved projects visible even when they have no unpinned sessions, and hides empty ones when filtered', () => {
  const projects = [
    { id: 'empty', name: 'Empty' },
    { id: 'pinned', name: 'Pinned only' },
    { id: 'active', name: 'Active' },
  ]
  const sessions = [session('pinned', { space: 'pinned', pinned: true }), session('thread', { space: 'active' })]
  const sections = sidebarSessionSections(sessions, { projects })
  expect(sections.groups.map((group) => [group.key, group.items.length])).toEqual([
    ['empty', 0],
    ['pinned', 0],
    ['active', 1],
  ])
  const blocks = sessionDisplayBlocks(sections.groups, [], new Set(), false, new Set())
  expect(blocks.map((block) => block.key)).toEqual(['project:empty', 'project:pinned', 'project:active'])
  expect(sections.pinnedItems.map((entry) => entry.session.id)).toEqual(['pinned'])
  expect(sidebarSessionSections([], { projects }).groups.map((group) => [group.key, group.items.length])).toEqual([
    ['empty', 0],
    ['pinned', 0],
    ['active', 0],
  ])

  expect(sidebarSessionSections(sessions, { projects, show: 'unread' }).groups).toEqual([])

  const removed = sidebarSessionSections(sessions, { projects: projects.filter((project) => project.id !== 'active') })
  expect(removed.groups.map((group) => group.key)).toEqual(['empty', 'pinned'])
  expect(removed.ungrouped.map((entry) => entry.session.id)).toEqual(['thread'])
})

describe('sidebar grouping, sorting, and filtering', () => {
  test('supports Date and Status grouping, Created sorting, and Show filters', () => {
    const now = new Date('2026-11-25T12:00:00Z')
    const sessions = [
      { id: 'run', status: 'running', backend: 'cloud', created_at: '2026-11-20T10:00:00Z', updated_at: '2026-11-25T11:00:00Z', last_attention_at: '2026-11-25T11:00:00Z' },
      { id: 'unread', status: 'idle', unread: true, backend: 'local', created_at: '2026-11-24T10:00:00Z', updated_at: '2026-11-24T11:00:00Z', last_attention_at: '2026-11-24T11:00:00Z' },
      { id: 'old', status: 'idle', backend: 'cloud', created_at: '2026-10-01T10:00:00Z', updated_at: '2026-10-01T10:00:00Z', last_attention_at: '2026-10-01T10:00:00Z' },
    ]

    const byDate = sidebarSessionSections(sessions, { groupBy: 'date', now })
    expect(byDate.groups.map((g) => [g.label, g.items.map((i) => i.session.id)])).toEqual([
      ['Today', ['run']],
      ['Yesterday', ['unread']],
      ['Older', ['old']],
    ])

    const byStatus = sidebarSessionSections(sessions, { groupBy: 'status' })
    expect(byStatus.groups.map((g) => [g.label, g.items.map((i) => i.session.id)])).toEqual([
      ['Running', ['run']],
      ['Unread', ['unread']],
      ['Idle', ['old']],
    ])

    const byCreated = sidebarSessionSections(sessions, { groupBy: 'none', sortBy: 'created' })
    expect(byCreated.recentItems.map((i) => i.session.id)).toEqual(['unread', 'run', 'old'])

    const onlyUnread = sidebarSessionSections(sessions, { groupBy: 'none', show: 'unread' })
    expect(onlyUnread.recentItems.map((i) => i.session.id)).toEqual(['unread'])

    const onlyActive = sidebarSessionSections(sessions, { groupBy: 'none', show: 'active' })
    expect(onlyActive.recentItems.map((i) => i.session.id)).toEqual(['run', 'unread'])
  })
})

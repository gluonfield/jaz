import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { build } from 'bun'
import { createRequire } from 'node:module'
import { MutationObserver, QueryClient } from '@tanstack/react-query'
import { keys } from '../../lib/query/keys'
import { sidebarSessionSections as sections } from './sidebarSessionModel'

const require = createRequire(import.meta.url)
const replaced = ['window', 'localStorage', 'fetch'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
let drop

beforeAll(async () => {
  globalThis.window = {
    location: new URL('http://localhost/'),
    addEventListener() {},
    removeEventListener() {},
    jaz: { apiBaseUrl: 'http://127.0.0.1:5299', localEnabled: true, windowKind: 'main' },
  }
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  const bundle = await build({
    entrypoints: [new URL('./threadDrop.ts', import.meta.url).pathname],
    target: 'browser',
    format: 'cjs',
    external: ['react', '@tanstack/react-query', '@/components/ui/toast'],
    define: { 'import.meta.env': '{}' },
  })
  if (!bundle.success) throw new AggregateError(bundle.logs)
  const mod = { exports: {} }
  const load = (name) => (name === '@/components/ui/toast' ? { useToast: () => () => {} } : require(name))
  new Function('require', 'module', 'exports', await bundle.outputs[0].text())(load, mod, mod.exports)
  drop = mod.exports
})

afterEach(() => drop.endThreadDrag())

afterAll(() => {
  for (const [name, descriptor] of replaced) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else delete globalThis[name]
  }
})

const PROJECT = { id: 'prj_jaz', name: 'jaz' }
const SPACE = { id: 'space-ops', name: 'Ops', visibility: 'team' }
const localGroup = { key: PROJECT.id, project: PROJECT }
const cloudGroup = { key: SPACE.id, project: SPACE }
const dateBucket = { key: 'date:today' }

function thread(id, overrides = {}) {
  return { id, status: 'idle', updated_at: '2026-11-30T05:00:00Z', last_attention_at: '2026-11-30T05:00:00Z', ...overrides }
}

function dragEvent({ types = [], inside } = {}) {
  return {
    prevented: false,
    dataTransfer: {
      types,
      dropEffect: 'none',
      clearData() {
        types.length = 0
      },
      setData(type) {
        types.push(type)
      },
    },
    currentTarget: { contains: (node) => node === inside },
    relatedTarget: null,
    preventDefault() {
      this.prevented = true
    },
  }
}

function startDrag(session, from) {
  const event = dragEvent({ types: ['text/uri-list'] })
  drop.startThreadDrag(event, { session, from })
  return event.dataTransfer.types
}

function overTarget(group) {
  const states = []
  const moves = []
  const handlers = drop.threadDropHandlers(group, (over) => states.push(over), (move) => moves.push(move))
  return { handlers, states, moves }
}

function serve(respond) {
  const requests = []
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), method: init?.method, body: JSON.parse(init?.body ?? 'null') })
    return respond()
  }
  return requests
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function sidebar(sessions) {
  const client = new QueryClient()
  client.setQueryData(keys.sidebarSessions, sessions)
  const errors = []
  const move = (input) => new MutationObserver(client, drop.moveThreadMutation(client, (message) => errors.push(message))).mutate(input)
  const groupOf = (id) => sections(client.getQueryData(keys.sidebarSessions), { projects: [PROJECT, SPACE] })
    .groups.find((group) => group.items.some((item) => item.session.id === id))?.key
  return { client, move, groupOf, errors }
}

describe('thread drop targets', () => {
  test('highlights only a Project that can take the dragged thread', () => {
    const types = startDrag(thread('local-1'), undefined)
    expect(types).toEqual([drop.THREAD_DRAG_TYPE])

    const local = overTarget(localGroup)
    const event = dragEvent({ types })
    local.handlers.onDragOver(event)
    expect([event.prevented, event.dataTransfer.dropEffect, local.states]).toEqual([true, 'move', [true]])

    for (const [group, eventTypes] of [[dateBucket, types], [localGroup, ['Files']]]) {
      const target = overTarget(group)
      const other = dragEvent({ types: eventTypes })
      target.handlers.onDragOver(other)
      expect([other.prevented, target.states]).toEqual([false, []])
    }

    const child = {}
    local.handlers.onDragLeave({ ...dragEvent({ inside: child }), relatedTarget: child })
    expect(local.states).toEqual([true])
    local.handlers.onDragLeave(dragEvent())
    expect(local.states).toEqual([true, false])

    drop.endThreadDrag()
    const after = overTarget(localGroup)
    after.handlers.onDragOver(dragEvent({ types }))
    expect(after.states).toEqual([])
  })

  test('does not offer the Project a thread already sits in', () => {
    const types = startDrag(thread('local-1'), PROJECT.id)
    const own = overTarget(localGroup)
    own.handlers.onDragOver(dragEvent({ types }))
    expect(own.states).toEqual([])

    drop.endThreadDrag()
    const filed = startDrag(thread('cloud-1', { backend: 'cloud', space_id: SPACE.id }), undefined)
    const same = overTarget(cloudGroup)
    same.handlers.onDragOver(dragEvent({ types: filed }))
    expect(same.states).toEqual([])
  })

  test.each([
    ['Local', thread('local-1', { runtime_ref: { type: 'acp', cwd: '/work/default' } }), localGroup],
    ['Cloud', thread('cloud-1', { backend: 'cloud' }), cloudGroup],
  ])('dropping a %s thread files it under the Project', async (_kind, session, group) => {
    const requests = serve(() => json(200, { ...session, space_id: group.key }))
    const { move, groupOf, errors } = sidebar([session])
    expect(groupOf(session.id)).toBeUndefined()

    const types = startDrag(session, undefined)
    const target = overTarget(group)
    const event = dragEvent({ types })
    target.handlers.onDrop(event)
    expect([event.prevented, target.states, target.moves]).toEqual([true, [false], [{ session, spaceId: group.key }]])
    await move(target.moves[0])

    expect(requests).toEqual([{ url: `http://127.0.0.1:5299/v1/threads/${session.id}`, method: 'PATCH', body: { space_id: group.key } }])
    expect(groupOf(session.id)).toBe(group.key)
    expect(errors).toEqual([])
  })

  test('shows the move at once and puts the thread back when the server refuses it', async () => {
    let refuse
    const requests = serve(() => new Promise((resolve) => {
      refuse = () => resolve(json(400, { error: 'project not found' }))
    }))
    const session = thread('local-1', { runtime_ref: { type: 'acp', cwd: '/work/default' } })
    const { move, groupOf, errors } = sidebar([session])

    const pending = move({ session, spaceId: PROJECT.id })
    for (let i = 0; i < 20 && !refuse; i += 1) await Promise.resolve()
    expect(groupOf(session.id)).toBe(PROJECT.id)

    refuse()
    await expect(pending).rejects.toThrow()
    expect(requests).toHaveLength(1)
    expect(groupOf(session.id)).toBeUndefined()
    expect(errors).toEqual(['project not found'])
  })
})

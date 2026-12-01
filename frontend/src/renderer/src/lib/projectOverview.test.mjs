import { describe, expect, test } from 'bun:test'
import { applyOverviewEvent, buildStatusCanvasDocument, threadProgress } from './projectOverview'

const todo = (completed = 0, total = 0) => ({ completed, total })
const thread = (id, extra = {}) => ({ id, title: id, overview_state: 'idle', todo: todo(), updated_at: '', ...extra })
const counts = { working_threads: 0, needs_attention: 0, ready_for_review: 0 }
const overview = (threads) => ({ project: { id: 'prj_1', name: 'P' }, threads, routines: [], artifacts: [], files: [], counts })
const ids = (nodes) => nodes.map((node) => (node.children?.length ? `${node.id}(${ids(node.children)})` : node.id)).join(' ')
const fold = (events) => events.reduce((state, [kind, data]) => applyOverviewEvent(state, kind, data), undefined)

describe('project overview stream', () => {
  const tree = () => [thread('a', { children: [thread('b', { parent_thread_id: 'a' }), thread('c', { parent_thread_id: 'a' })] }), thread('d')]

  test('a thread update replaces the nested thread in place', () => {
    const updated = thread('c', { parent_thread_id: 'a', overview_state: 'working', todo: todo(2, 5) })
    const state = fold([['snapshot', overview(tree())], ['thread_updated', updated]])
    expect(ids(state.threads)).toBe('a(b c) d')
    expect(state.threads[0].children[1]).toEqual(updated)
  })

  test('a new thread goes first under its parent and a moved thread leaves its old place', () => {
    const state = fold([
      ['snapshot', overview(tree())],
      ['thread_updated', thread('e', { parent_thread_id: 'a' })],
      ['thread_updated', thread('d', { parent_thread_id: 'b' })],
    ])
    expect(ids(state.threads)).toBe('a(e b(d) c)')
  })

  test('a thread whose parent is outside the project keeps its place among the roots', () => {
    const state = fold([
      ['snapshot', overview([thread('y'), thread('x', { parent_thread_id: 'bot_1' })])],
      ['thread_updated', thread('x', { parent_thread_id: 'bot_1', overview_state: 'working' })],
    ])
    expect(ids(state.threads)).toBe('y x')
    expect(state.threads[1].overview_state).toBe('working')
  })

  test('removing a thread makes its children roots', () => {
    const state = fold([['snapshot', overview(tree())], ['thread_removed', { thread_id: 'a' }]])
    expect(ids(state.threads)).toBe('d b c')
  })

  test('diffs wait for a snapshot', () => {
    expect(fold([['counts', counts]])).toBeUndefined()
    const state = fold([['snapshot', overview([])], ['counts', { ...counts, working_threads: 2 }], ['files', { files: [{ path: 'a.md' }], total: 7 }]])
    expect(state.counts.working_threads).toBe(2)
    expect(state.files).toEqual([{ path: 'a.md' }])
  })

  test('progress counts a todo list, else child tasks, at every depth', () => {
    const roots = [
      thread('a', { child_tally: { done: 1, total: 3 }, children: [thread('b', { todo: todo(2, 7) }), thread('c')] }),
    ]
    expect(threadProgress(roots)).toEqual({ a: '1/3', b: '2/7' })
  })
})

describe('status canvas', () => {
  test('patches progress in place for messages from its host only', () => {
    const html = buildStatusCanvasDocument('<ul class="threads"><li>Price <span class="prog" data-sp-key="t1">0/3</span></li></ul>', ':root{}')
    expect(html).toContain("default-src 'none'")
    expect(html).toContain('<span class="prog" data-sp-key="t1">0/3</span>')
    const listeners = {}
    const element = (key, text) => ({ textContent: text, getAttribute: () => key })
    const progress = [element('t1', '0/3'), element('t2', '1/2')]
    const parent = { postMessage() {} }
    const env = {
      parent,
      addEventListener: (type, listener) => (listeners[type] = listener),
      document: { querySelectorAll: () => progress, documentElement: { scrollHeight: 300 } },
      ResizeObserver: class {
        observe() {}
      },
    }
    new Function(...Object.keys(env), html.match(/<script>([\s\S]*?)<\/script>/)[1])(...Object.values(env))
    listeners.message({ source: {}, data: { sp: 'thread-progress', entries: { t1: '2/3' } } })
    expect(progress[0].textContent).toBe('0/3')
    listeners.message({ source: parent, data: { sp: 'thread-progress', entries: { t1: '2/3' } } })
    expect(progress.map((node) => node.textContent)).toEqual(['2/3', '1/2'])
  })
})

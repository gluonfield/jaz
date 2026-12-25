import { expect, test } from 'bun:test'
import { CanvasUIStore } from '@/components/canvas/canvasContext'
import { createCameraState, markCameraMoved, shouldAutoFollow } from '@/components/canvas/useAgentFollow'

test('CanvasUIStore skips identical updates and keeps per-id selectors isolated', () => {
  const store = new CanvasUIStore()
  let notifications = 0
  const unsubscribe = store.subscribe(() => { notifications += 1 })
  try {
    const initial = store.get()
    store.set({ ...initial })
    expect(notifications).toBe(0)

    const flash = { a: 100 }
    store.set({ focused: 'pdf', flash, editing: 'note1', dropTarget: 'sec1', connectSource: 'card1' })
    expect(notifications).toBe(1)
    expect(store.get().focused === 'pdf').toBe(true)
    expect(store.get().focused === 'other').toBe(false)
    expect(store.get().editing === 'note1').toBe(true)
    expect(store.get().editing === 'note2').toBe(false)
    expect(store.get().flash.a).toBe(100)
    expect(store.get().flash.b).toBeUndefined()

    store.set({ focused: 'pdf', flash, editing: 'note1', dropTarget: 'sec1', connectSource: 'card1' })
    expect(notifications).toBe(1)
  } finally {
    unsubscribe()
  }
})

test('camera state disarms settling on user jumps/moves and gates agent auto-follow by idle window', () => {
  const initial = createCameraState(true)
  expect(initial).toEqual({ settling: true, opening: true, touchedAt: 0, gliding: 0 })
  expect(shouldAutoFollow(initial, 5000)).toBe(true)

  // A programmatic agent move disarms settling without claiming user touch.
  const agentMoved = markCameraMoved(initial)
  expect(agentMoved.settling).toBe(false)
  expect(agentMoved.opening).toBe(false)
  expect(agentMoved.touchedAt).toBe(0)
  expect(shouldAutoFollow(agentMoved, 5000)).toBe(true)

  // A user jump / touch disarms settling and suppresses immediate agent follow.
  const userJumped = markCameraMoved(initial, 5000)
  expect(userJumped.settling).toBe(false)
  expect(userJumped.opening).toBe(false)
  expect(userJumped.touchedAt).toBe(5000)
  expect(shouldAutoFollow(userJumped, 7500)).toBe(false)
  expect(shouldAutoFollow(userJumped, 8001)).toBe(true)
})

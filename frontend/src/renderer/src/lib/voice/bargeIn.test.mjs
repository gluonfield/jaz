import { expect, test } from 'bun:test'
import { VoiceBargeInTracker } from './bargeIn.ts'

test('delta-only assistant speech expires after silence so normal turn-taking never false-triggers barge-in', () => {
  let clock = 1000
  const tracker = new VoiceBargeInTracker(() => clock)

  tracker.onTranscript('assistant', 'a-delta')
  clock += 2000
  expect(tracker.onTranscript('user', 'u-later').bargeIn).toBe(false)

  tracker.onTranscript('assistant', 'a-delta-2')
  clock += 200
  expect(tracker.onTranscript('user', 'u-interrupt').bargeIn).toBe(true)
})

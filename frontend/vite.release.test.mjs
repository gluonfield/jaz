import { expect, test } from 'bun:test'
import { defineReleaseEnv, releaseNotes } from './vite.release'

test('release notes are the bullets, without the heading or the range line', () => {
  const markdown = '# v0.0.312\n\nChanges since v0.0.310\n\n- Share read-only links to Cloud threads.\n- Saved apps update in place. \n'
  expect(releaseNotes(markdown)).toEqual(['Share read-only links to Cloud threads.', 'Saved apps update in place.'])
})

test('the build carries this release’s version and notes', () => {
  const release = JSON.parse(defineReleaseEnv().__JAZ_RELEASE__)
  expect(release.version).toMatch(/^\d+\.\d+\.\d+$/)
  expect(release.notes).toBeArray()
})

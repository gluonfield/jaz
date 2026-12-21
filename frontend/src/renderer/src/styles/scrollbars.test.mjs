import { expect, test } from 'bun:test'
import { offscreen } from '../../../../scripts/fixtures/offscreen.mjs'

const hidden = 'rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)'

test('a scrollbar shows only while the person scrolls its own box, in the app and in artifacts, and utilities still hide one', async () => {
  const { seen, result } = await offscreen('scrollbars')
  const quiet = { outer: hidden, inner: hidden, width: 'thin', strip: 'none' }
  expect(result.rest).toEqual(quiet)
  expect(result.wheeled.outer).not.toBe(hidden)
  expect(result.wheeled.outer).toEndWith(' rgba(0, 0, 0, 0)')
  expect(result.wheeled.inner).toBe(hidden)
  expect(result.settled).toEqual(quiet)
  expect(result.appScrolled).toEqual({ moved: true, ...quiet })
  expect(result.artifacts).toEqual({ page: { width: 'thin', color: hidden }, canvas: { width: 'none', color: hidden } })
  expect(seen).toBe(false)
}, 30_000)

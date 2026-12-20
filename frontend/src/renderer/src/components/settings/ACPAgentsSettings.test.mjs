import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('Pay-as-you-go keeps its project and prevents a second login while the browser is open', async () => {
  expect(await offscreen('antigravity-login')).toEqual({
    seen: false,
    result: {
      requests: [{ project: 'example-project', location: 'global', pay_as_you_go: true }],
      project: 'example-project',
      locked: true,
      acceptsCode: false,
    },
  })
}, 30_000)

import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('threads, bot chats and New task share one capsule that rests thin and opens downward as people write', async () => {
  const { seen, result } = await offscreen('composer')
  expect(seen).toBe(false)
  const { rest, menu, line, opening, wrapped, closing, closed, quote, phone, home, attached, calm, sent } = result

  // At rest every composer is one pill: + , draft and send share its middle line.
  const pill = (surface) => ({
    height: surface.height,
    radius: surface.radius,
    plus: surface.plus?.middle,
    draft: surface.draft.middle,
    send: surface.send.middle,
  })
  expect(pill(rest.thread)).toEqual({ height: 48, radius: 24, plus: 24, draft: 24, send: 24 })
  expect(pill(rest.bot)).toEqual({ height: 48, radius: 24, plus: 24, draft: 24, send: 24 })
  expect(pill(rest.phone)).toEqual({ height: 48, radius: 24, plus: 24, draft: 24, send: 24 })
  expect({ ...pill(rest.home), model: rest.home.model.middle }).toEqual({ height: 52, radius: 24, plus: 26, draft: 26, send: 26, model: 26 })

  // A thread's + holds its options; a bot chat's + attaches files directly.
  expect(rest.thread.menu).toBe('menu')
  expect(menu).toEqual(['Attach files', 'Plan', 'Goal'])
  expect(rest.bot.menu).toBeNull()

  // New task's setup sits above the composer, clear of it.
  expect(rest.home.setup.bottom).toBeGreaterThan(rest.home.height)

  // A short line stays on the pill; Shift+Enter opens it downward with a spring:
  // the draft keeps its first line and takes the full width, the buttons drop
  // to a row beneath it, and the corners hold.
  expect(pill(line)).toEqual(pill(rest.thread))
  expect(opening.some((height) => height > 48 && height < wrapped.height)).toBe(true)
  expect(opening.at(-1)).toBe(wrapped.height)
  expect(wrapped.radius).toBe(24)
  expect(wrapped.top).toBe(rest.thread.top)
  expect(wrapped.draft.top).toBe(rest.thread.draft.top)
  expect(wrapped.draft.width).toBe(wrapped.width - 16)
  expect(wrapped.send.top).toBeGreaterThanOrEqual(wrapped.draft.top + wrapped.draft.height)
  expect(wrapped.plus.left).toBe(rest.thread.plus.left)
  expect(wrapped.send.bottom).toBe(8)
  expect(wrapped.height).toBeGreaterThan(48 + 2 * 22)

  // Enter sends it, and the card is the pill again in the very next frame,
  // so the thread takes the message without the dock still closing.
  expect(sent).toEqual(['thread:Keep the thin bar\nand let it open downward'])
  expect(closing).toEqual([48, 48, 48])
  expect(pill(closed)).toEqual(pill(rest.thread))

  // A quoted selection's preview rises above the card whole, painted over
  // whatever lies beside it.
  expect(quote.above).toBe(true)
  expect(quote.inside.reduce((sum, value, index) => sum + Math.abs(value - quote.beside[index]), 0)).toBeGreaterThan(150)

  // On a phone a longer line wraps under the same rule, its buttons inside the card.
  expect(phone.draft.width).toBe(phone.width - 16)
  expect(phone.send.top).toBeGreaterThanOrEqual(phone.draft.top + phone.draft.height)
  expect({ right: phone.send.right, bottom: phone.send.bottom, radius: phone.radius }).toEqual({ right: 8, bottom: 8, radius: 24 })

  // New task opens downward too: its top edge, setup and logo stay where they were.
  expect(home.height).toBeGreaterThan(52 + 22)
  expect({ top: home.top, setup: home.setup.top + home.top, logo: home.logo.top + home.top, radius: home.radius }).toEqual({
    top: rest.home.top,
    setup: rest.home.setup.top + rest.home.top,
    logo: rest.home.logo.top + rest.home.top,
    radius: 24,
  })

  // A dropped screenshot shows as a 64px tile whose corners nest in the card's.
  expect({ width: attached.tile.width, height: attached.tile.height, radius: attached.tile.radius, inset: attached.tile.left }).toEqual({ width: 64, height: 64, radius: 12, inset: 12 })
  expect(attached.radius).toBe(24)
  expect(attached.height).toBe(48 + 64 + 8 + 6)

  // With effects off the card wears a hairline at rest and a 2px ring while focused.
  expect(calm.idle).toMatch(/0px 0px 0px 1px/)
  expect(calm.focused).toMatch(/0px 0px 0px 2px/)
}, 30_000)

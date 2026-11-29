import { expect, test } from 'bun:test'
import { dayLabel } from './time'

const at = (...parts) => new Date(...parts).toISOString()

test('a day is named in words, by the calendar and with its year once that year has passed', () => {
  const now = new Date(2026, 10, 29, 0, 30).getTime()
  expect(dayLabel(at(2026, 10, 29, 0, 5), now)).toBe('Today')
  expect(dayLabel(at(2026, 10, 28, 0, 40), now)).toBe('Yesterday')
  expect(dayLabel(at(2026, 10, 27, 23, 55), now)).toBe('27 November')
  expect(dayLabel(at(2025, 11, 3, 12), now)).toBe('3 December 2025')
})

test('the day before New Year is still yesterday', () => {
  const now = new Date(2027, 0, 1, 9).getTime()
  expect(dayLabel(at(2026, 11, 31, 23), now)).toBe('Yesterday')
  expect(dayLabel(at(2026, 11, 30, 23), now)).toBe('30 December 2026')
})

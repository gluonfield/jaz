import { expect, test } from 'bun:test'
import { displayTitle } from '@/lib/format/title'

test('a title written as an identifier reads as words, and a written title is left as it is', () => {
  expect(displayTitle('fourier_epicycle_studio')).toBe('Fourier epicycle studio')
  expect(displayTitle('lead-times__q4')).toBe('Lead times q4')
  expect(displayTitle('Lead times')).toBe('Lead times')
  expect(displayTitle('Q4 make-or-buy review')).toBe('Q4 make-or-buy review')
  expect(displayTitle('README.md')).toBe('README.md')
  expect(displayTitle('_')).toBe('_')
})

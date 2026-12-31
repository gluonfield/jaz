import { expect, test } from 'bun:test'
import { PcmResampler } from './dictationAudio'

test('PcmResampler downsamples 48 kHz continuously across 128-sample quantums with chunking and flush', () => {
  const resampler = new PcmResampler(48_000, 16_000, 1_600)
  const totalIn = 48_000 // exactly 1 second at 48 kHz -> 16,000 samples at 16 kHz
  const out = []
  for (let offset = 0; offset < totalIn; offset += 128) {
    const end = Math.min(totalIn, offset + 128)
    const block = new Float32Array(end - offset)
    for (let i = 0; i < block.length; i++) {
      block[i] = Math.sin((2 * Math.PI * 440 * (offset + i)) / 48_000)
    }
    for (const chunk of resampler.push(block)) {
      expect(chunk.length).toBe(1_600)
      out.push(...chunk)
    }
  }
  const tail = resampler.flush()
  if (tail) {
    out.push(...tail)
  }
  expect(Math.abs(out.length - 16_000)).toBeLessThanOrEqual(2)
  // Verify the signal stayed continuous (no boundary drop or zeroed frame).
  const peak = out.reduce((max, s) => Math.max(max, Math.abs(s)), 0)
  expect(peak).toBeGreaterThan(0.95)
})

test('PcmResampler handles 44.1 kHz to 16 kHz continuously without losing fractional phase', () => {
  const resampler = new PcmResampler(44_100, 16_000, 800)
  const out = []
  const totalIn = 44_100
  for (let offset = 0; offset < totalIn; offset += 128) {
    const end = Math.min(totalIn, offset + 128)
    const block = new Float32Array(end - offset).fill(0.5)
    for (const chunk of resampler.push(block)) {
      out.push(...chunk)
    }
  }
  const tail = resampler.flush()
  if (tail) out.push(...tail)
  expect(Math.abs(out.length - 16_000)).toBeLessThanOrEqual(2)
  expect(out.every((s) => Math.abs(s - 0.5) < 1e-4)).toBe(true)
})

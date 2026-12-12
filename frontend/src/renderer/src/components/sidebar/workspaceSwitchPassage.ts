import { type Passage, crossLine } from '@/components/launch/passage'

const hueOf = (id: string) => [...id].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) >>> 0, 7) % 360

export function turnToWorkspace(places: { id: string; name: string }[], from: number, to: number): Passage | undefined {
  const { id, name } = places[to]
  const tint = Number(getComputedStyle(document.documentElement).getPropertyValue('--tint'))
  return crossLine({ kind: 'switch', name, distance: to - from, tone: `oklch(0.7 ${0.19 * tint} ${hueOf(id)})` })
}

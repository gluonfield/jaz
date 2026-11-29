import { type Passage, crossLine, lampTone } from '@/components/launch/passage'

// A workspace's own colour of light, the same every time for its id.
const hueOf = (id: string) => [...id].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) >>> 0, 7) % 360

// The passage between workspaces: each of `places` (in the menu's order)
// burns as a lamp in its own colour, and the horizon turns from the one at
// `from` to the one at `to`, whose name rises behind the line.
export function turnToWorkspace(places: { id: string; name: string }[], from: number, to: number): Passage | undefined {
  return crossLine({
    label: `Switching to ${places[to].name}`,
    tones: places.map((place) => lampTone(hueOf(place.id))),
    from,
    to,
    word: (rising) => {
      rising.textContent = places[to].name
    },
  })
}

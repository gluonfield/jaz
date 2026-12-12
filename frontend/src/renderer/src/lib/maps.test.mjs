import { expect, test } from 'bun:test'
import { appleMapsURL, googleMapsURL, markerLabel, parseMapFence, parsePlaceMap } from './maps'

test('a map keeps only places it can pin', () => {
  const map = parsePlaceMap({
    title: '  ',
    places: [
      { name: 'Caravan', latitude: 51.5357, longitude: -0.1253, rating: 4.4, reviews: 3100.4, address: ' 1 Granary Square ' },
      { name: 'No coordinates', address: 'London' },
      { name: 'Off the earth', latitude: 95, longitude: 0 },
      { name: ' ', latitude: 1, longitude: 1 },
      { name: 'Origin', latitude: 51.5313, longitude: -0.1233, rating: 9 },
    ],
  })
  expect(map).toEqual({
    title: 'Map',
    places: [
      { name: 'Caravan', latitude: 51.5357, longitude: -0.1253, address: '1 Granary Square', marker: undefined, note: undefined, rating: 4.4, reviews: 3100, price: undefined },
      { name: 'Origin', latitude: 51.5313, longitude: -0.1233, address: undefined, marker: undefined, note: undefined, rating: undefined, reviews: undefined, price: undefined },
    ],
  })
  expect(parsePlaceMap({ title: 'Empty', places: [{ name: 'Nowhere' }] })).toBeUndefined()
})

test('a pin shows its one-character marker, or its number in the list', () => {
  const markers = [' A ', 'é', '7', '☕️', '🇬🇧', '👨‍👩‍👧', '1️⃣', 'AB', '10', '☕☕', '-', '\u200d', '', 5]
  const map = parsePlaceMap({ title: 'Stops', places: markers.map((marker) => ({ name: 'Stop', latitude: 1, longitude: 1, marker })) })
  expect(map.places.map(markerLabel)).toEqual(['A', 'é', '7', '☕️', '🇬🇧', '👨‍👩‍👧', '1️⃣', '8', '9', '10', '11', '12', '13', '14'])
})

test('a jaz-map fence renders only when its JSON is complete', () => {
  const fence = '{"title":"Coffee","places":[{"name":"Caravan","latitude":51.5357,"longitude":-0.1253}]}'
  expect(parseMapFence(fence)?.places[0].name).toBe('Caravan')
  expect(parseMapFence(fence.slice(0, -4))).toBeUndefined()
})

test('Google Maps and Apple Maps open the listing by name and address, or the exact point without one', () => {
  const listed = { name: 'Caravan', latitude: 51.5357, longitude: -0.1253, address: '1 Granary Square, London N1C 4AA' }
  expect(googleMapsURL(listed)).toBe('https://www.google.com/maps/search/?api=1&query=Caravan%2C+1+Granary+Square%2C+London+N1C+4AA')
  expect(appleMapsURL(listed)).toBe('https://maps.apple.com/?q=Caravan%2C+1+Granary+Square%2C+London+N1C+4AA&sll=51.5357%2C-0.1253')
  const point = { name: 'Trailhead', latitude: 46.5586, longitude: 7.8358 }
  expect(googleMapsURL(point)).toBe('https://www.google.com/maps/search/?api=1&query=46.5586%2C7.8358')
  expect(appleMapsURL(point)).toBe('https://maps.apple.com/?q=Trailhead&ll=46.5586%2C7.8358')
})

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

test('a place links only to a page on the web', () => {
  const links = [' https://caravanrestaurants.co.uk/kings-cross ', 'http://example.com/menu', 'javascript:alert(1)', 'ftp://example.com/menu', 'caravan.co.uk', 7]
  const map = parsePlaceMap({ title: 'Links', places: links.map((url) => ({ name: 'Caravan', latitude: 1, longitude: 1, url })) })
  expect(map.places.map((place) => place.url)).toEqual(['https://caravanrestaurants.co.uk/kings-cross', 'http://example.com/menu', undefined, undefined, undefined, undefined])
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

test('stored maps and fences drop missing or placeholder coordinates without dropping real zeros', () => {
  const places = [
    { name: 'Null pair', latitude: null, longitude: null },
    { name: 'Partial', latitude: 0, longitude: null },
    { name: 'Placeholder', latitude: 0, longitude: 0, address: '1 Test Road, London' },
    { name: 'Null Island', latitude: 0, longitude: 0, address: ' ' },
    { name: 'Equator', latitude: 0, longitude: 30, address: 'Equator Road' },
    { name: 'Meridian', latitude: 51.5, longitude: 0, address: 'Greenwich' },
  ]
  expect(parseMapFence(JSON.stringify({ places })).places.map(p => p.name)).toEqual(['Null Island', 'Equator', 'Meridian'])
})

test('external maps open the displayed pin even when the place has an address', () => {
  const listed = { name: 'Caravan', latitude: 51.5357, longitude: -0.1253, address: '1 Granary Square, London N1C 4AA' }
  expect(googleMapsURL(listed)).toBe('https://www.google.com/maps/search/?api=1&query=51.5357%2C-0.1253')
  expect(appleMapsURL(listed)).toBe('https://maps.apple.com/?q=Caravan&ll=51.5357%2C-0.1253')
  const point = { name: 'Crossing', latitude: -0, longitude: -0.0000001 }
  expect(googleMapsURL(point)).toBe('https://www.google.com/maps/search/?api=1&query=0%2C-0.0000001')
  expect(appleMapsURL(point)).toBe('https://maps.apple.com/?q=Crossing&ll=0%2C-0.0000001')
})

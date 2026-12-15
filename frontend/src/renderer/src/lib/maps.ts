import type { Place } from '@/lib/api/canonicalThreadTypes'
import { isPreviewURL } from '@shared/preview'

export type MapPlace = Place & { latitude: number; longitude: number }

export interface PlaceMap {
  title: string
  places: MapPlace[]
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim()) || undefined
const finite = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

// A marker is the one character a pin shows: a digit, a letter or an emoji.
function marker(value: unknown): string | undefined {
  const label = text(value)
  return label && /^[\p{L}\p{N}\p{S}]/u.test(label) && [...graphemes.segment(label)].length === 1 ? label : undefined
}

// What a place's pin and card badge show: its marker, or its number in the list.
export function markerLabel(place: MapPlace, index: number): string {
  return place.marker ?? String(index + 1)
}

function place(value: unknown): MapPlace[] {
  if (typeof value !== 'object' || value === null) return []
  const raw = value as Record<string, unknown>
  const name = text(raw.name)
  const latitude = finite(raw.latitude)
  const longitude = finite(raw.longitude)
  if (!name || latitude === undefined || longitude === undefined || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return []
  const address = text(raw.address)
  if (address && latitude === 0 && longitude === 0) return []
  const rating = finite(raw.rating)
  const reviews = finite(raw.reviews)
  const url = text(raw.url)
  return [{
    name,
    latitude,
    longitude,
    address,
    marker: marker(raw.marker),
    note: text(raw.note),
    rating: rating !== undefined && rating > 0 && rating <= 5 ? rating : undefined,
    reviews: reviews !== undefined && reviews > 0 ? Math.round(reviews) : undefined,
    price: text(raw.price),
    url: url && isPreviewURL(url) ? url : undefined,
  }]
}

// Reads a map from a stored presentation or a fence's JSON, keeping only the
// places it can pin.
export function parsePlaceMap(value: unknown): PlaceMap | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = value as Record<string, unknown>
  const places = Array.isArray(raw.places) ? raw.places.flatMap(place) : []
  return places.length ? { title: text(raw.title) ?? 'Map', places } : undefined
}

export function parseMapFence(code: string): PlaceMap | undefined {
  try {
    return parsePlaceMap(JSON.parse(code))
  } catch {
    return undefined
  }
}

const coordinate = new Intl.NumberFormat('en-US', {
  useGrouping: false,
  signDisplay: 'negative',
  maximumSignificantDigits: 17,
})

function point(place: MapPlace): string {
  return `${coordinate.format(place.latitude)},${coordinate.format(place.longitude)}`
}

export function googleMapsURL(place: MapPlace): string {
  return `https://www.google.com/maps/search/?${new URLSearchParams({ api: '1', query: point(place) })}`
}

export function appleMapsURL(place: MapPlace): string {
  return `https://maps.apple.com/?${new URLSearchParams({ q: place.name, ll: point(place) })}`
}

export const LIVE_SCENERIES = ['afterglow', 'crossing', 'rings', 'beacon', 'lanterns', 'bloom'] as const
export const CLASSIC_SCENERIES = ['blank', 'desert', 'city', 'orbit'] as const

export const SCENERIES = [...LIVE_SCENERIES, ...CLASSIC_SCENERIES]

export type LiveScenery = (typeof LIVE_SCENERIES)[number]
export type ClassicScenery = (typeof CLASSIC_SCENERIES)[number]
export type Scenery = LiveScenery | ClassicScenery

export function isLiveScenery(name: Scenery): name is LiveScenery {
  return LIVE_SCENERIES.some((scene) => scene === name)
}

export const SCENERIES = ['afterglow', 'crossing', 'rings', 'beacon', 'lanterns', 'bloom'] as const

export type Scenery = (typeof SCENERIES)[number]

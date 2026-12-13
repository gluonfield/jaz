export const SCENERIES = ['afterglow', 'crossing', 'rings', 'beacon', 'lanterns', 'bloom', 'blank'] as const

export type Scenery = (typeof SCENERIES)[number]

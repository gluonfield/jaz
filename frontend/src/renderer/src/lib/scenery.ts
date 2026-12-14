export const SCENERIES = ['afterglow', 'crossing', 'rings', 'beacon', 'lanterns', 'bloom', 'drift', 'koi', 'blank'] as const

export type Scenery = (typeof SCENERIES)[number]

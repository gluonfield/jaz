import { resolve } from 'node:path'

export const rendererResolve = {
  alias: {
    '@shared': resolve('src/shared'),
    '@': resolve('src/renderer/src'),
  },
  dedupe: ['katex'],
}

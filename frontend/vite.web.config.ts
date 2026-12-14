import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { rendererConfig } from './vite.renderer'

export default defineConfig(({ mode }) => ({
  root: resolve('src/renderer'),
  ...rendererConfig(mode),
  build: {
    outDir: resolve('dist-web'),
    emptyOutDir: true,
  },
  server: {
    port: Number(process.env.WEB_RENDERER_PORT ?? 5181),
    strictPort: true,
    proxy: {
      '/health': 'http://127.0.0.1:5299',
      '/jazmem': 'http://127.0.0.1:5299',
      '/mcp': 'http://127.0.0.1:5299',
      '/v1': 'http://127.0.0.1:5299',
    },
  },
}))

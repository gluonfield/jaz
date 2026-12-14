import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { defineCloudEnv } from './vite.cloud'
import { pdfjsData } from './vite.pdfjs'
import { defineReleaseEnv } from './vite.release'
import { defineTelemetryEnv } from './vite.telemetry'

export const rendererResolve = {
  alias: {
    '@shared': resolve('src/shared'),
    '@': resolve('src/renderer/src'),
  },
  // rehype-katex must generate markup for the same KaTeX that supplies our CSS.
  dedupe: ['katex'],
}

export function rendererConfig(mode: string) {
  return {
    define: { ...defineTelemetryEnv(mode), ...defineCloudEnv(mode), ...defineReleaseEnv() },
    resolve: rendererResolve,
    plugins: [
      // Must run before react().
      tanstackRouter({
        target: 'react',
        routesDirectory: resolve('src/renderer/src/routes'),
        generatedRouteTree: resolve('src/renderer/src/routeTree.gen.ts'),
      }),
      react(),
      tailwindcss(),
      pdfjsData(),
    ],
  }
}

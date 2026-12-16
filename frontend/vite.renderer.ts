import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'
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
      presentationNotices(),
    ],
  }
}

function presentationNotices(): Plugin {
  return {
    name: 'presentation-notices',
    generateBundle() {
      const read = (path: string) => readFileSync(resolve('node_modules', path), 'utf8')
      const { version } = JSON.parse(read('mtx-decompressor/package.json'))
      const source = [
        'pptx-renderer by aiden0z, modified by gluonfield · https://github.com/gluonfield/pptx-renderer',
        read('@gluonfield/pptx-renderer/LICENSE'),
        read('@gluonfield/pptx-renderer/licenses/ECMA-text-copyright-notice.txt'),
        `mtx-decompressor · https://github.com/ChristopherVR/mtx-decompressor/tree/v${version}`,
        read('mtx-decompressor/LICENSE'),
        read('echarts/NOTICE'),
        read('echarts/LICENSE'),
        read('echarts/licenses/LICENSE-d3'),
        read('zrender/LICENSE'),
        read('tslib/LICENSE.txt'),
        read('jszip/LICENSE.markdown'),
      ].join('\n\n')
      this.emitFile({ type: 'asset', fileName: 'licenses/pptx-renderer.txt', source })
    },
  }
}

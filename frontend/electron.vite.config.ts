import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import { defineCloudEnv } from './vite.cloud'
import { rendererConfig } from './vite.renderer'

export default defineConfig(({ command, mode }) => ({
  main: {
    define: defineCloudEnv(mode),
    resolve: { alias: { '@shared': resolve('src/shared'), '@main': resolve('src/main') } },
  },
  preload: {
    define: defineCloudEnv(mode),
    resolve: { alias: { '@shared': resolve('src/shared'), '@preload': resolve('src/preload') } },
    build: {
      watch: command === 'serve' ? {} : null,
      lib: {
        entry: {
          index: resolve('src/preload/index.ts'),
          chrome: resolve('src/preload/chrome.ts'),
          passkeyFallback: resolve('src/preload/passkeyFallback.ts'),
          passkeyDialog: resolve('src/preload/passkeyDialog.ts'),
          browserPasswordsFrame: resolve('src/preload/browserPasswordsFrame.ts'),
        },
      },
    },
  },
  renderer: {
    ...rendererConfig(mode),
    server: {
      port: Number(process.env.ELECTRON_RENDERER_PORT ?? 5180),
      strictPort: true,
    },
  },
}))

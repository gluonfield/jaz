import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

// Bundles renderer code that uses Vite import suffixes: raw text, workers that
// take messages and never answer, and asset URLs no fixture loads. Stylesheets
// stay out; a fixture that reads layout serves the app's compiled styles instead.
export const viteSuffixes = {
  name: 'vite-suffixes',
  setup(builder) {
    builder.onLoad({ filter: /\.css$/, namespace: 'file' }, () => ({ contents: '', loader: 'js' }))
    builder.onResolve({ filter: /\?raw$/ }, ({ path, resolveDir }) => ({ path: join(resolveDir, path.slice(0, -4)), namespace: 'raw' }))
    builder.onLoad({ filter: /.*/, namespace: 'raw' }, async ({ path }) => ({ contents: await readFile(path, 'utf8'), loader: 'text' }))
    builder.onResolve({ filter: /\?(worker|url)$/ }, ({ path }) => ({ path, namespace: 'unused' }))
    builder.onLoad({ filter: /.*/, namespace: 'unused' }, ({ path }) => ({ contents: path.endsWith('?worker') ? 'export default class extends EventTarget { postMessage() {} terminate() {} }' : 'export default ""', loader: 'js' }))
  },
}

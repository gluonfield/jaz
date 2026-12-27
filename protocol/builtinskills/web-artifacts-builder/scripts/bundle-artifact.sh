#!/bin/bash
# Modified for Jaz to inline the Vite build without installing a second bundler.
set -eu

node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
import { build } from 'vite'

const { output } = await build({
  publicDir: false,
  build: {
    write: false,
    assetsInlineLimit: () => true,
    cssCodeSplit: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
})

const files = new Map(output.map(file => ['/' + file.fileName, file]))
const page = files.get('/index.html')
files.delete('/index.html')

const tags = /<script [^>]*src="([^"]+)"[^>]*><\/script>|<link [^>]*href="([^"]+)"[^>]*>/g
const html = page.source.replace(tags, (tag, src, href) => {
  const path = src || href
  const file = files.get(path)
  if (!file) return tag
  files.delete(path)
  if (file.type === 'chunk') {
    return `<script type="module">${file.code.replace(/<\/(script)/gi, '<\\/$1')}</script>`
  }
  if (!path.endsWith('.css')) throw new Error(`Unexpected linked asset: ${path}`)
  return `<style>${file.source.replace(/<\/(style)/gi, '<\\/$1')}</style>`
})
if (files.size) throw new Error(`Could not inline: ${[...files.keys()].join(', ')}`)

const notice = readFileSync('src/components/ui/LICENSE.txt', 'utf8')
writeFileSync('bundle.html', html + `\n<!--\n${notice}-->\n`)
JS

echo "Use the workspace-relative path to bundle.html as both paths[0] and entry in create_artifact."

import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import tailwindcss from '@tailwindcss/vite'
import { utils, write } from 'xlsx'
import { defineReleaseEnv } from '../vite.release'
import { rendererResolve } from '../vite.renderer'

process.env.NODE_ENV = 'development'

await mkdir(resolve('../runs'), { recursive: true })
const output = await mkdtemp(resolve('../runs/browser-smoke-'))
await mkdir(join(output, 'renderer'))
await copyFile(resolve('scripts/browser-smoke/clipboard-guard.swift'), join(output, 'clipboard-guard.swift'))
for (const name of ['word-reader.docx', 'yield.pptx', 'yield-revised.pptx']) {
  await copyFile(resolve('scripts/browser-smoke/fixtures', name), join(output, name))
}
const workbook = utils.book_new()
utils.book_append_sheet(workbook, utils.aoa_to_sheet([['Part', 'Cost'], ['Motor', 12.5]]), 'BOM')
utils.book_append_sheet(workbook, utils.aoa_to_sheet([['Volume'], [500]]), 'Scenarios')
for (const bookType of ['xlsx', 'xls'] as const) {
  await writeFile(join(output, 'workbook.' + bookType), write(workbook, { type: 'buffer', bookType }))
}
const rewritten = utils.book_new()
utils.book_append_sheet(rewritten, utils.aoa_to_sheet([['Part', 'Cost'], ['Gearbox', 40]]), 'BOM')
await writeFile(join(output, 'workbook-rewritten.xlsx'), write(rewritten, { type: 'buffer', bookType: 'xlsx' }))
await writeFile(join(output, 'bom.csv'), 'Part,Code,Note\r\n"Motor, large",00123,"line one\nline two"')
await writeFile(join(output, 'report.html'), `<!doctype html><title>Local report</title><link rel="icon" href="report-icon.svg"><link rel="stylesheet" href="report.css"><script src="report.js" defer></script><h1>Actuator report</h1><a target="_blank" href="bom.csv">BOM CSV</a><a target="_blank" href="workbook.xlsx">Excel workbook</a><a target="_blank" href="workbook.xls">Legacy Excel</a><a target="_blank" href="./calculator:one.html?volume=500#costs">Calculator</a><a target="_blank" href="https://example.com/">External source</a><output></output>`)
await writeFile(join(output, 'report-icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#087e8b"/><path d="M7 25 16 6l9 19h-5l-4-9-4 9Z" fill="white"/></svg>')
await writeFile(join(output, 'cache-chart.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12" fill="red"/></svg>')
await writeFile(join(output, 'report.css'), 'body{font:16px system-ui;padding:24px}a{display:block;margin:20px 0}h1{color:rgb(12, 90, 50)}')
await writeFile(join(output, 'report.js'), 'document.querySelector("output").textContent = "Relative script loaded"')
await writeFile(join(output, 'calculator:one.html'), '<!doctype html><title>Calculator</title><h1>Cost calculator</h1>')
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(output, 'key.pem'), '-out', join(output, 'cert.pem'), '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,DNS:linkedin.com,DNS:www.linkedin.com'], { stdio: 'ignore' })
const codex = process.argv.includes('--codex') ? Bun.which('codex') : ''
if (codex === null) {
  throw new Error('Install and sign in to the Codex CLI before running this check')
}
await copyFile(resolve('out/preload/index.js'), join(output, 'index.js'))
await copyFile(resolve('out/preload/chrome.js'), join(output, 'chrome.js'))
await copyFile(resolve('out/preload/passkeyDialog.js'), join(output, 'passkeyDialog.js'))
await copyFile(resolve('out/preload/passkeyFallback.js'), join(output, 'passkeyFallback.js'))
await copyFile(resolve('out/preload/browserPasswordsFrame.js'), join(output, 'browserPasswordsFrame.js'))
const navigationApp = await Bun.build({ entrypoints: [resolve('scripts/browser-smoke/navigation-app.ts')], target: 'browser', format: 'esm' })
if (!navigationApp.success) throw new Error(navigationApp.logs.join('\n'))
await writeFile(join(output, 'navigation-app.html'), `<html><body><script type="module">${await navigationApp.outputs[0].text()}</script></body></html>`)
for (const entry of ['scripts/browser-smoke/main.ts', 'scripts/browser-smoke/preload.ts']) {
  const result = await Bun.build({
    entrypoints: [resolve(entry)],
    outdir: output,
    target: 'node',
    format: 'cjs',
    external: ['electron'],
    loader: { '.html': 'text' },
    plugins: [{
      name: 'source-paths',
      setup(build) {
        build.onResolve({ filter: /\.html\?raw$/ }, ({ path, resolveDir }) => ({
          path: resolve(resolveDir, path.slice(0, -4)),
        }))
        build.onResolve({ filter: /^@(?:main|shared|preload)?\// }, (args) => {
          const file = args.path.replace('@main/', 'src/main/').replace('@shared/', 'src/shared/').replace('@preload/', 'src/preload/').replace('@/', 'src/renderer/src/')
          return { path: Bun.resolveSync(resolve(file), process.cwd()) }
        })
      },
    }],
    define: { 'import.meta.env': '{}' },
  })
  if (!result.success) {
    throw new Error(result.logs.join('\n'))
  }
}
await build({
  configFile: false,
  cacheDir: join(output, 'vite-cache'),
  mode: 'development',
  plugins: [tailwindcss()],
  resolve: rendererResolve,
  // A development build, like the app in development, so StrictMode mounts
  // twice and bugs that only show then fail here too.
  define: { ...defineReleaseEnv(), 'import.meta.env': '{}', 'process.env.NODE_ENV': '"development"' },
  build: {
    outDir: output,
    emptyOutDir: false,
    lib: { entry: resolve(process.argv.includes('--chat-history') ? 'scripts/browser-smoke/chat-history-renderer.ts' : 'scripts/browser-smoke/renderer.tsx'), formats: ['es'], fileName: () => 'renderer.js', cssFileName: 'style' },
  },
})
for (const name of ['jaz-defaults.js', 'favicon.png', 'icon-1024.png', 'manifest.webmanifest']) {
  await copyFile(resolve('src/renderer/public', name), join(output, name))
}
const appDocument = await readFile(resolve('src/renderer/index.html'), 'utf8')
await writeFile(join(output, 'index.html'), appDocument.replace('/src/main.tsx', '/renderer.js').replace('</head>', `<link rel="stylesheet" href="/style.css"><style>
body{margin:0}#root{height:100vh;display:flex;justify-content:flex-end}
</style></head>`))
await writeFile(join(output, 'target.html'), `<!doctype html><html><head><title>Jaz browser control</title><style>
body{font:16px system-ui;background:#faf9f6;color:#242424;padding:42px;min-height:1600px}h1{font-size:36px;letter-spacing:-1px}button{margin:220px 0 0 260px;padding:16px 24px;border:0;border-radius:12px;background:#e6e3dd;font:inherit;white-space:nowrap}button:hover{background:#c5e7ca}output{display:block;margin-top:22px;color:#286c36}
</style></head><body><h1>Browser control</h1><p>The agent moves its cursor, then clicks the button.</p><button>Run this step</button><output>Ready</output><script>
window.clicks = 0
document.querySelector('button').addEventListener('click', (event) => {
  window.clicks += 1
  window.trusted = event.isTrusted
  document.querySelector('output').textContent = 'Step completed with a trusted browser click.'
})
</script></body></html>`)
const electron = process.env.JAZ_ELECTRON_BINARY || createRequire(import.meta.url)('electron') as string
console.log(`Browser smoke artifacts: ${output}`)
const tests = process.argv.includes('--send-appear') ? 'TestBotSendElectron'
  : ['--bot-panel', '--bot-chat', '--browser-close', '--inline-widget', '--inline-widget-web'].some((flag) => process.argv.includes(flag)) ? 'TestDesktopElectron' : 'TestDesktopElectron|TestBotListElectron|TestBotSendElectron'
const suite = ['inline-widget', 'inline-widget-web', 'browser-close', 'browser-identity', 'cloud-thread-history', 'browser-startup', 'repo-status', 'claude-voice', 'connection-security', 'browser-visibility', 'chat-history', 'bot-chat', 'appearance', 'welcome', 'bots-live', 'send-appear', 'bot-panel', 'model-picker', 'session-config', 'side-panel', 'marketplace', 'environment-publish', 'plugin-views', 'address-bar', 'google-passkeys', 'linkedin', 'composer', 'tool-label-reveal', 'app-navigation', 'canvas', 'images', 'markdown-documents', 'word-documents', 'layout'].find(name => process.argv.includes(`--${name}`))
const suites = suite === 'inline-widget' ? [suite, 'inline-widget-web'] : suite ? [suite] : ['', 'google-passkeys']
if (process.platform === 'darwin' && suites.includes('google-passkeys')) suites.push('hybrid-passkeys')
for (const run of suites) {
  const hybrid = run === 'hybrid-passkeys'
  const processHandle = Bun.spawn(['go', 'test', '-tags=browserintegration', './internal/browsercontrol', './internal/acp', '-p=1', `-run=${tests}`, '-count=1', '-v'], {
    cwd: resolve('../backend'),
    env: {
      ...process.env,
      JAZ_BROWSER_SMOKE_DIR: output,
      JAZ_ELECTRON_BINARY: electron,
      JAZ_BROWSER_CODEX_BINARY: codex,
      JAZ_BROWSER_SMOKE_TIMEOUT_MS: '180000',
      JAZ_BROWSER_SMOKE_SUITE: hybrid ? 'google-passkeys' : run,
      JAZ_BROWSER_SMOKE_HYBRID: hybrid ? '1' : '',
    },
    stdout: 'inherit',
    stderr: 'inherit',
  })
  const status = await processHandle.exited
  if (status !== 0) process.exit(status)
}

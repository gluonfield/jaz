import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

test('dev reloads preload changes without replacing the process that owns active turns', () => {
  const runs = resolve(import.meta.dir, '../runs/electron-dev')
  mkdirSync(runs, { recursive: true })
  const dir = mkdtempSync(join(runs, 'watch-'))
  symlinkSync(join(import.meta.dir, 'node_modules'), join(dir, 'node_modules'), 'junction')
  const pkg = JSON.parse(readFileSync(join(import.meta.dir, 'package.json'), 'utf8'))
  pkg.scripts['build:native'] = 'bun --version'
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg))
  writeFileSync(join(dir, 'RELEASE-NOTES.md'), '')
  mkdirSync(join(dir, 'src/main'), { recursive: true })
  mkdirSync(join(dir, 'src/preload'))
  writeFileSync(join(dir, 'src/shared.js'), 'export default "first"')
  writeFileSync(join(dir, 'src/preload/index.js'), 'import value from "../shared.js"\nconsole.log("loaded preload", value)')
  writeFileSync(join(dir, 'src/main/index.js'), `
    import { createRequire } from 'node:module'
    import { writeFileSync } from 'node:fs'
    import value from '../shared.js'
    if (value !== 'first') process.exit(2)
    writeFileSync('src/shared.js', 'export default "changed"')
    const load = createRequire(process.cwd() + '/package.json')
    setTimeout(() => load('./out/preload/index.js'), 1000)
  `)
  const config = join(import.meta.dir, 'scripts/fixtures/dev.config.ts')
  const result = spawnSync(process.execPath, ['run', 'dev', '--config', config, '--entry', 'out/main/index.js'], {
    cwd: dir,
    env: { ...process.env, ELECTRON_EXEC_PATH: process.execPath },
    encoding: 'utf8',
    timeout: 15_000,
  })
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(result.stdout).toContain('loaded preload changed')
}, 20_000)

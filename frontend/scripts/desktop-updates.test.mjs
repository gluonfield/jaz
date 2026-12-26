import { YAML } from 'bun'
import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MacUpdater } from 'electron-updater/out/MacUpdater.js'
import { findFile, parseUpdateInfo, resolveFiles } from 'electron-updater/out/providers/Provider.js'

test('merged release feeds deliver the matching installer and checksum through electron-updater', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaz-updates-'))
  const merge = () => execFileSync(process.execPath, [join(import.meta.dir, '../../.github/scripts/merge-desktop-updates.mjs'), dir], {
    env: { ...process.env, RELEASE_TAG: 'v1.2.3' },
    stdio: 'pipe',
  })
  const write = (os, arch, path, version = '1.2.3') => {
    const dest = join(dir, `updates-${os}-${arch}`)
    mkdirSync(dest, { recursive: true })
    const sha512 = `checksum-${arch}`
    const files = [{ url: path, sha512, size: 1024 }]
    if (os === 'mac') files.push({ url: path.replace('-mac.zip', '.dmg'), sha512: 'disk-image', size: 2048 })
    writeFileSync(join(dest, os === 'mac' ? 'latest-mac.yml' : 'latest.yml'), YAML.stringify({ version, path, sha512, files }))
  }
  const read = (name) => parseUpdateInfo(readFileSync(join(dir, name), 'utf8'), name, name)
  const base = new URL('https://example.org/')
  try {
    write('mac', 'arm64', 'Jaz-1.2.3-arm64-mac.zip')
    write('mac', 'x64', 'Jaz-1.2.3-mac.zip')
    write('win', 'arm64', 'Jaz-Setup-1.2.3-arm64.exe')
    write('win', 'x64', 'Jaz-Setup-1.2.3-x64.exe')
    merge()
    const mac = read('latest-mac.yml')
    expect(mac.minimumSystemVersion).toBe('22.0.0')
    expect(mac.path).toBe('Jaz-1.2.3-arm64-mac.zip')
    expect(mac.files).toHaveLength(4)
    for (const arch of ['x64', 'arm64']) {
      const files = MacUpdater.filterFilesForArch(resolveFiles(mac, base), arch === 'arm64')
      expect(findFile(files, 'zip').info.sha512).toBe(`checksum-${arch}`)
    }
    const win = read('latest.yml')
    expect(win.path).toBe('Jaz-Setup-1.2.3-x64.exe')
    expect(findFile(resolveFiles(win, base), 'exe').info.sha512).toBe(`checksum-${process.arch}`)

    write('win', 'arm64', 'Jaz-Setup-1.2.3-x64.exe')
    expect(merge).toThrow('Invalid update artifact')
    write('win', 'arm64', 'Jaz-Setup-1.2.2-arm64.exe', '1.2.2')
    expect(merge).toThrow('Wrong release version')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

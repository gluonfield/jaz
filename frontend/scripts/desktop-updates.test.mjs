import { YAML } from 'bun'
import { expect, test } from 'bun:test'
import { MacUpdater } from 'electron-updater/out/MacUpdater.js'
import { findFile, parseUpdateInfo, resolveFiles } from 'electron-updater/out/providers/Provider.js'
import { mergeUpdates } from '../../.github/scripts/merge-desktop-updates.mjs'

function feed(path, sha512) {
  return { version: '1.2.3', path, sha512, files: [{ url: path, sha512, size: 1024 }] }
}

function updateFiles(info) {
  const base = new URL('https://example.org/')
  return resolveFiles(parseUpdateInfo(YAML.stringify(info), 'latest.yml', base), base)
}

test('Mac updater selects the native ZIP and keeps legacy Apple Silicon metadata', () => {
  const arm64 = feed('Jaz-1.2.3-arm64-mac.zip', 'arm64')
  const x64 = feed('Jaz-1.2.3-mac.zip', 'x64')
  arm64.files.push({ url: 'Jaz-1.2.3-arm64.dmg', sha512: 'disk-image' })
  const mac = mergeUpdates('mac', 'v1.2.3', { arm64, x64 })
  expect(mac).toMatchObject({ minimumSystemVersion: '22.0.0', path: arm64.path, sha512: arm64.sha512 })
  const files = updateFiles(mac)
  expect(files).toHaveLength(3)
  for (const arch of ['x64', 'arm64']) {
    const selected = MacUpdater.filterFilesForArch(files, arch === 'arm64')
    expect(findFile(selected, 'zip').info.sha512).toBe(arch)
  }
})

test('Windows updater selects the native installer and keeps legacy x64 metadata', () => {
  const arm64 = feed('Jaz-Setup-1.2.3-arm64.exe', 'arm64')
  const x64 = feed('Jaz-Setup-1.2.3-x64.exe', 'x64')
  const win = mergeUpdates('win', 'v1.2.3', { arm64, x64 })
  expect(win).toMatchObject({ path: x64.path, sha512: x64.sha512 })
  expect(findFile(updateFiles(win), 'exe').info.sha512).toBe(process.arch)
})

test('rejects stale, swapped, duplicated or inconsistent installers before publication', () => {
  const x64 = feed('Jaz-Setup-1.2.3-x64.exe', 'x64')
  const arm64 = feed('Jaz-Setup-1.2.3-arm64.exe', 'arm64')
  const merge = part => mergeUpdates('win', 'v1.2.3', { x64, arm64: part })
  expect(() => merge({ ...arm64, version: '1.2.2' })).toThrow('Wrong release version')
  expect(() => merge(feed('Jaz-Setup-1.2.2-arm64.exe', 'old'))).toThrow('Invalid update artifact')
  expect(() => merge(x64)).toThrow('Invalid update artifact')
  expect(() => merge({ ...arm64, files: [...arm64.files, ...arm64.files] })).toThrow('Invalid update artifact')
  expect(() => merge({ ...arm64, sha512: 'different' })).toThrow('checksum')
})

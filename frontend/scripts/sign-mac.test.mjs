import { signAsync } from '@electron/osx-sign'
import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { prepareMacSigning } from './sign-mac.mjs'
import { electron } from './test-electron.mjs'

const native = test.if(process.platform === 'darwin')
const projectDir = resolve(import.meta.dir, '..')
const appInfo = { id: 'dev.example.fixture', productFilename: 'Jaz' }
const packager = { appInfo, projectDir }
const base = { entitlements: join(projectDir, 'build/entitlements.mac.plist'), hardenedRuntime: true }
const options = { ignore: file => file.endsWith('.kext'), optionsForFile: () => base }

native('signs unsigned native helpers before sealing the Mac app', async () => {
  const runs = resolve(projectDir, '../runs/mac-signing')
  mkdirSync(runs, { recursive: true })
  const dir = mkdtempSync(join(runs, 'unsigned-'))
  try {
    const app = join(dir, 'Jaz.app')
    const bin = join(app, 'Contents/MacOS')
    mkdirSync(bin, { recursive: true })
    execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', join(app, 'Contents/Info.plist'), '-'], {
      input: JSON.stringify({ CFBundleExecutable: appInfo.productFilename, CFBundleIdentifier: appInfo.id, CFBundlePackageType: 'APPL' }),
    })
    const helpers = ['jaz-keychain', 'jaz-notch'].map(name => join(bin, name))
    for (const file of [join(bin, appInfo.productFilename), ...helpers]) copyFileSync(electron, file)
    execFileSync('/usr/bin/codesign', ['--remove-signature', ...helpers])

    const signing = prepareMacSigning({ ...options, app }, packager, execFileSync, {})
    expect(signing.optionsForFile(app).entitlements).toBe(base.entitlements)
    await signAsync({
      ...signing,
      platform: 'darwin',
      identity: '-',
      identityValidation: false,
      preEmbedProvisioningProfile: false,
    })
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=identifier "${appInfo.id}"`, app, ...helpers])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

native('only the app and its own keychain helper receive profile keychain access', () => {
  const app = '/fixture/Jaz.app'
  const identifier = 'TESTTEAM12.dev.example.fixture'
  const profile = {
    Entitlements: {
      'com.apple.application-identifier': identifier,
      'com.apple.developer.team-identifier': 'TESTTEAM12',
      'keychain-access-groups': ['TESTTEAM12.*'],
    },
  }
  const execute = (file, args, opts) => {
    if (file !== '/usr/bin/security') return execFileSync(file, args, opts)
    const xml = execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '-'], { ...opts, input: JSON.stringify(profile) })
    return execFileSync('/usr/bin/plutil', ['-insert', 'ExpirationDate', '-date', '2099-01-01T00:00:00Z', '-o', '-', '-'], { ...opts, input: xml })
  }
  const signing = prepareMacSigning({ ...options, app, provisioningProfile: '/fixture/jaz.provisionprofile' }, packager, execute, {})
  const entitlements = signing.optionsForFile(app).entitlements
  expect(JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', entitlements], { encoding: 'utf8' }))).toMatchObject({
    'com.apple.security.cs.allow-jit': true,
    'com.apple.application-identifier': identifier,
    'com.apple.developer.team-identifier': 'TESTTEAM12',
    'keychain-access-groups': [identifier],
  })
  expect(signing.optionsForFile(join(app, 'Contents/MacOS/jaz-keychain')).entitlements).toBe(entitlements)
  expect(signing.optionsForFile(join(app, 'Contents/MacOS/jaz-notch')).entitlements).toBe(base.entitlements)
  const nested = join(app, 'Contents/Frameworks/Other.app/Contents/MacOS')
  expect(signing.optionsForFile(join(nested, 'jaz-keychain'))).toEqual(base)
  expect(signing.optionsForFile(join(nested, 'jaz-notch'))).toEqual(base)
})

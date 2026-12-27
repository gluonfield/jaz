import { test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import signMac from './sign-mac.mjs'
import { electron } from './test-electron.mjs'

test.if(process.platform === 'darwin')('signs unsigned native helpers before sealing the Mac app', async () => {
  const projectDir = resolve(import.meta.dir, '..')
  const runs = resolve(projectDir, '../runs/mac-signing')
  mkdirSync(runs, { recursive: true })
  const dir = mkdtempSync(join(runs, 'unsigned-'))
  try {
    const app = join(dir, 'Jaz.app')
    const bin = join(app, 'Contents/MacOS')
    const appInfo = { id: 'dev.example.fixture', productFilename: 'Jaz' }
    mkdirSync(bin, { recursive: true })
    execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', join(app, 'Contents/Info.plist'), '-'], {
      input: JSON.stringify({ CFBundleExecutable: appInfo.productFilename, CFBundleIdentifier: appInfo.id, CFBundlePackageType: 'APPL' }),
    })
    const helpers = ['jaz-keychain', 'jaz-notch'].map(name => join(bin, name))
    for (const file of [join(bin, appInfo.productFilename), ...helpers]) copyFileSync(electron, file)
    execFileSync('/usr/bin/codesign', ['--remove-signature', ...helpers])

    await signMac({
      app,
      platform: 'darwin',
      identity: '-',
      identityValidation: false,
      preEmbedProvisioningProfile: false,
      ignore: () => false,
      optionsForFile: () => ({ entitlements: join(projectDir, 'build/entitlements.mac.plist'), hardenedRuntime: true }),
    }, { appInfo, projectDir })
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=identifier "${appInfo.id}"`, app, ...helpers])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

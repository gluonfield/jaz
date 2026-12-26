import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  canUseDesktopPermission,
  filterPermissionsForPolicy,
  syncDesktopAppBundle,
} from './desktopAppsLogic.ts'
import { appLaunchArg, createLauncher, installAppImageProtocol, removeLauncher, shimAppId, windowsArgs } from './desktopAppLaunchers.ts'

const APP_ID = 'abcdefghijklmnopqrstuvwxyz'
const ICON = resolve(import.meta.dir, '../assets/jaz-icon-1024.png')

function launchHost(home, overrides) {
  return {
    args: ['/work/jaz app'],
    folder: 'Jaz Apps',
    identity: 'dev.wins.jaz.app',
    iconDir: join(home, 'icons'),
    serverName: 'jaz-apps-test',
    writeShortcut: () => false,
    ...overrides,
  }
}

const spec = (title = 'Budget / Pro') => ({ appId: APP_ID, title, png: () => readFileSync(ICON) })

describe('Electron Desktop Apps version-locked permissions & launchers', () => {
  test('auto-pauses elevated permissions whenever bundle_sha256 changes', () => {
    const base = {
      appId: APP_ID,
      workspaceId: 'local',
      title: 'Tracker',
      kind: 'artifact',
      approvedBundleSha256: 'a'.repeat(64),
      latestBundleSha256: 'a'.repeat(64),
      declaredCapabilities: ['desktop:notifications'],
      permissions: ['notifications', 'fs'],
      scopedFolders: ['/tmp'],
      permissionsPaused: false,
      isExternalOrg: false,
      installedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    expect(canUseDesktopPermission(base, 'notifications')).toBe(true)

    const updated = syncDesktopAppBundle(base, 'b'.repeat(64))
    expect(updated.permissionsPaused).toBe(true)
    expect(canUseDesktopPermission(updated, 'notifications')).toBe(false)
    expect(canUseDesktopPermission(updated, 'fs')).toBe(false)
  })

  test('grants only declared permissions, never machine access to outside apps, and full access only by org policy', () => {
    const requested = ['notifications', 'tray', 'fs', 'full_access']
    const declared = ['storage:personal', 'desktop:notifications', 'desktop:fs', 'desktop:full_access']
    expect(filterPermissionsForPolicy(requested, declared, true, true)).toEqual(['notifications'])
    expect(filterPermissionsForPolicy(requested, declared, false, false)).toEqual(['notifications', 'fs'])
    expect(filterPermissionsForPolicy(requested, declared, false, true)).toEqual(['notifications', 'fs', 'full_access'])
  })

  test.if(process.platform === 'darwin')('installs only a signed macOS app shim of this Jaz with its own icon', () => {
    const home = mkdtempSync(join(tmpdir(), 'jaz-launcher-'))
    try {
      // Stock Intel Electron ships an unsigned loader. Exercise both states on a private copy.
      const source = resolve(import.meta.dir, '../../node_modules/electron/dist/Electron.app/Contents')
      const contents = join(home, 'Electron.app', 'Contents')
      const helpers = join('Frameworks', 'Electron Framework.framework', 'Helpers')
      const loader = join(contents, helpers, 'app_shim_loader')
      mkdirSync(join(contents, helpers), { recursive: true })
      copyFileSync(join(source, 'Info.plist'), join(contents, 'Info.plist'))
      copyFileSync(join(source, helpers, 'app_shim_loader'), loader)
      const host = launchHost(home, { executable: join(contents, 'MacOS', 'Electron') })
      const install = (previousPath) => createLauncher({ ...spec(), previousPath }, host, 'darwin', home)
      const expected = join(home, 'Applications', 'Jaz Apps', 'Budget Pro.app')
      const icon = join(host.iconDir, `${APP_ID}.png`)
      execFileSync('/usr/bin/codesign', ['--remove-signature', loader])
      expect(() => install()).toThrow(/signature/)
      expect(existsSync(expected)).toBe(false)
      expect(existsSync(icon)).toBe(false)

      execFileSync('/usr/bin/codesign', ['--sign', '-', loader])
      const { launcherPath, codeHash } = install()
      expect(launcherPath).toBe(expected)
      execFileSync('/usr/bin/codesign', ['--verify', '--strict', `-R=cdhash H"${codeHash}"`, loader])
      expect(readFileSync(join(launcherPath, 'Contents', 'MacOS', 'app_shim'))).toEqual(readFileSync(loader))
      const info = join(launcherPath, 'Contents', 'Info.plist')
      const read = (key, format = 'raw') => execFileSync('/usr/bin/plutil', ['-extract', key, format, '-o', '-', info], { encoding: 'utf8' }).trim()
      expect(read('ElectronAppShimHostPath')).toBe(resolve(host.executable, '../../..'))
      expect(read('ElectronAppShimHostBundleIdentifier')).toBe('com.github.Electron')
      expect(read('ElectronAppShimServerName')).toBe('jaz-apps-test')
      expect(JSON.parse(read('ElectronAppShimHostArguments', 'json'))).toEqual(['/work/jaz app', '--jaz-app-shim'])
      expect(read('CFBundleIdentifier')).toBe(`dev.wins.jaz.app.${APP_ID}`)
      expect(shimAppId(launcherPath)).toBe(APP_ID)
      execFileSync('/usr/bin/iconutil', ['-c', 'iconset', join(launcherPath, 'Contents', 'Resources', 'app.icns'), '-o', join(home, 'app.iconset')])
      expect(existsSync(join(home, 'app.iconset', 'icon_512x512@2x.png'))).toBe(true)

      const second = createLauncher({ ...spec(), appId: 'zyxwvutsrqponmlkjihgfedcba' }, host, 'darwin', home)
      expect(second.launcherPath).toBe(join(home, 'Applications', 'Jaz Apps', 'Budget Pro zyxwvu.app'))
      expect(install(launcherPath).launcherPath).toBe(launcherPath)
      appendFileSync(loader, 'tampered')
      expect(() => install(launcherPath)).toThrow(/signature/)
      expect(shimAppId(launcherPath)).toBe(APP_ID)
      expect(existsSync(icon)).toBe(true)
      removeLauncher(host, APP_ID, launcherPath)
      expect(existsSync(launcherPath)).toBe(false)
      expect(existsSync(icon)).toBe(false)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  test('adds a Windows app to the Start menu with its own taskbar identity', () => {
    const home = mkdtempSync(join(tmpdir(), 'jaz-launcher-'))
    try {
      const shortcuts = []
      const host = launchHost(home, { executable: 'C:/Jaz/Jaz.exe', writeShortcut: (path, details) => shortcuts.push({ path, details }) > 0 })
      const { launcherPath } = createLauncher(spec(), host, 'win32', home, { APPDATA: join(home, 'Roaming') })
      expect(launcherPath).toBe(join(home, 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Jaz Apps', 'Budget Pro.lnk'))
      expect(shortcuts).toEqual([{ path: launcherPath, details: {
        target: 'C:/Jaz/Jaz.exe',
        args: `"/work/jaz app" --jaz-app=${APP_ID}`,
        description: 'Budget / Pro',
        icon: join(host.iconDir, `${APP_ID}.ico`),
        iconIndex: 0,
        appUserModelId: `dev.wins.jaz.app.${APP_ID}`,
      } }])
      const ico = readFileSync(join(host.iconDir, `${APP_ID}.ico`))
      expect([...ico.subarray(0, 6)]).toEqual([0, 0, 1, 0, 1, 0])
      expect(ico.subarray(22, 26).toString('latin1')).toBe('\x89PNG')
      expect(appLaunchArg(['C:/Jaz/Jaz.exe', '/work/jaz app', windowsArgs(host, APP_ID).split(' ').at(-1)])).toBe(APP_ID)
      expect(appLaunchArg(['C:/Jaz/Jaz.exe', '--jaz-app=../../etc'])).toBeNull()
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  test('AppImage links and installed apps survive the temporary mount disappearing', () => {
    const home = mkdtempSync(join(tmpdir(), 'jaz-appimage-'))
    try {
      const host = launchHost(home, { executable: '/tmp/.mount_Jaz/jaz-desktop', args: [] })
      const env = { APPDIR: '/tmp/.mount_Jaz', APPIMAGE: '/home/user/My Apps/Jaz 100%.AppImage', XDG_DATA_HOME: join(home, 'data') }
      const name = installAppImageProtocol(host.executable, home, env)
      const entry = readFileSync(join(env.XDG_DATA_HOME, 'applications', name), 'utf8')
      expect(entry).toContain('MimeType=x-scheme-handler/jaz;')
      expect(entry).toContain('Exec="/home/user/My Apps/Jaz 100%%.AppImage" %U')
      const { launcherPath } = createLauncher(spec(), host, 'linux', home, env)
      expect(readFileSync(launcherPath, 'utf8')).toContain(`Exec="/home/user/My Apps/Jaz 100%%.AppImage" "--jaz-app=${APP_ID}"`)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  test('adds a Linux app to the applications menu under its own window class', () => {
    const home = mkdtempSync(join(tmpdir(), 'jaz-launcher-'))
    try {
      const host = launchHost(home, { executable: '/opt/Jaz/jaz' })
      const env = { APPDIR: '/tmp/.mount_Other', APPIMAGE: '/home/user/Other.AppImage', XDG_DATA_HOME: join(home, 'data') }
      expect(installAppImageProtocol(host.executable, home, env)).toBeUndefined()
      const { launcherPath } = createLauncher(spec(), host, 'linux', home, env)
      expect(launcherPath).toBe(join(home, 'data', 'applications', `dev.wins.jaz.app.${APP_ID}.desktop`))
      const entry = readFileSync(launcherPath, 'utf8')
      expect(entry).toContain(`Exec="/opt/Jaz/jaz" "/work/jaz app" "--jaz-app=${APP_ID}"`)
      expect(entry).toContain(`StartupWMClass=dev.wins.jaz.app.${APP_ID}`)
      expect(entry).toContain(`Icon=${join(host.iconDir, `${APP_ID}.png`)}`)
      expect(existsSync(join(host.iconDir, `${APP_ID}.png`))).toBe(true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

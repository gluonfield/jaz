import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, posix, resolve } from 'node:path'
import type { ShortcutDetails } from 'electron'
import { VALID_APP_ID_RE } from './desktopAppsLogic'

// An installed app is a launcher the OS lists like any other program: a macOS
// app bundle built from Electron's app shim loader, a Start menu shortcut on
// Windows and a desktop entry on Linux. Each starts this copy of Jaz, which
// opens the app in a window of its own.

const APP_ARG = '--jaz-app='
// Passed by a macOS launcher that had to start Jaz before connecting to it.
export const SHIM_LAUNCH_ARG = '--jaz-app-shim'

export interface LaunchHost {
  // The executable and arguments that start this copy of Jaz.
  executable: string
  args: string[]
  // The folder launchers are installed into, such as "Jaz Apps".
  folder: string
  // The reverse-DNS prefix of each app's bundle, taskbar and desktop entry identity.
  identity: string
  // Where each app's icon is kept for its windows and for rebuilding its launcher.
  iconDir: string
  // The app shim server a macOS launcher connects to.
  serverName: string
  writeShortcut: (path: string, details: ShortcutDetails) => boolean
}

export interface LauncherSpec {
  appId: string
  title: string
  previousPath?: string
  // The app's icon as a square PNG of the given size.
  png: (size: number) => Buffer
}

export interface Launcher {
  launcherPath: string
  codeHash?: string
}

export const appIdentity = (host: LaunchHost, appId: string): string => `${host.identity}.${appId}`

export const appIconPath = (host: LaunchHost, appId: string, platform: NodeJS.Platform = process.platform): string =>
  join(host.iconDir, `${appId}.${platform === 'win32' ? 'ico' : 'png'}`)

export function appLaunchArg(argv: readonly string[]): string | null {
  const id = argv.find((arg) => arg.startsWith(APP_ARG))?.slice(APP_ARG.length)
  return id && VALID_APP_ID_RE.test(id) ? id : null
}

export function windowsArgs(host: LaunchHost, appId: string): string {
  return [...host.args, APP_ARG + appId].map((arg) => (/[\s"]/.test(arg) ? `"${arg.replaceAll('"', '\\"')}"` : arg)).join(' ')
}

export function launcherName(title: string, appId: string): string {
  const cleaned = title
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 60)
    .trim()
  return cleaned || `Jaz App ${appId.slice(0, 8)}`
}

export function createLauncher(
  spec: LauncherSpec,
  host: LaunchHost,
  platform: NodeJS.Platform = process.platform,
  home = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): Launcher {
  if (platform === 'darwin') return createShimBundle(spec, host, join(home, 'Applications', host.folder))
  prepareInstall(spec, host)
  if (platform === 'win32') return createShortcut(spec, host, join(env['APPDATA'] ?? join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', host.folder))
  if (platform === 'linux') return createDesktopEntry(spec, host, home, env)
  throw new Error(`Installing apps is not supported on ${platform}`)
}

function prepareInstall(spec: LauncherSpec, host: LaunchHost): void {
  const icon = spec.png(1024)
  mkdirSync(host.iconDir, { recursive: true })
  writeFileSync(join(host.iconDir, `${spec.appId}.png`), icon)
  if (spec.previousPath) rmSync(spec.previousPath, { recursive: true, force: true })
}

export function removeLauncher(host: LaunchHost, appId: string, launcherPath?: string): void {
  for (const path of [launcherPath, join(host.iconDir, `${appId}.png`), join(host.iconDir, `${appId}.ico`)]) {
    if (path) rmSync(path, { recursive: true, force: true })
  }
}

// The app a macOS launcher opens, as its bundle records it.
export function shimAppId(bundlePath: string): string | undefined {
  try {
    return plistString(readFileSync(join(bundlePath, 'Contents', 'Info.plist'), 'utf8'), 'JazAppId')
  } catch {
    return undefined
  }
}

function createShortcut(spec: LauncherSpec, host: LaunchHost, dir: string): Launcher {
  mkdirSync(dir, { recursive: true })
  const icon = appIconPath(host, spec.appId, 'win32')
  writeFileSync(icon, ico(spec.png(256)))
  const launcherPath = freePath(dir, spec, '.lnk')
  const written = host.writeShortcut(launcherPath, {
    target: host.executable,
    args: windowsArgs(host, spec.appId),
    description: spec.title,
    icon,
    iconIndex: 0,
    appUserModelId: appIdentity(host, spec.appId),
  })
  if (!written) throw new Error('Could not add the app to the Start menu')
  return { launcherPath }
}

// APPIMAGE and APPDIR can also be inherited from the program that launched Jaz.
function appImage(executable: string, env: NodeJS.ProcessEnv): string | undefined {
  if (env.APPIMAGE && posix.isAbsolute(env.APPIMAGE) && env.APPDIR === posix.dirname(executable)) return env.APPIMAGE
}

function writeDesktopEntry(home: string, env: NodeJS.ProcessEnv, name: string, fields: string[]): string {
  const dir = join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'applications')
  const path = join(dir, name)
  const entry = ['[Desktop Entry]', 'Type=Application', ...fields, ''].join('\n')
  if (existsSync(path) && readFileSync(path, 'utf8') === entry) return path
  mkdirSync(dir, { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, entry)
  renameSync(temp, path)
  return path
}

function desktopArg(arg: string): string {
  if (/[\r\n]/.test(arg)) throw new Error('Invalid desktop entry argument')
  const escaped = arg.replaceAll('%', '%%').replace(/["`$\\]/g, '\\$&')
  return `"${escaped.replaceAll('\\', '\\\\')}"`
}

// A standalone AppImage's bundled desktop entry is invisible to the host's URI handler registry.
export function installAppImageProtocol(executable: string, home = homedir(), env: NodeJS.ProcessEnv = process.env): string | undefined {
  const image = appImage(executable, env)
  if (!image) return
  const name = 'jaz-appimage.desktop'
  writeDesktopEntry(home, env, name, [
    'Name=Jaz',
    'NoDisplay=true',
    `Exec=${desktopArg(image)} %U`,
    'MimeType=x-scheme-handler/jaz;',
  ])
  return name
}

function createDesktopEntry(spec: LauncherSpec, host: LaunchHost, home: string, env: NodeJS.ProcessEnv): Launcher {
  const identity = appIdentity(host, spec.appId)
  const executable = appImage(host.executable, env) ?? host.executable
  const exec = [executable, ...host.args, APP_ARG + spec.appId].map(desktopArg).join(' ')
  const launcherPath = writeDesktopEntry(home, env, `${identity}.desktop`, [
    `Name=${launcherName(spec.title, spec.appId)}`,
    `Exec=${exec}`,
    `Icon=${appIconPath(host, spec.appId, 'linux')}`,
    `StartupWMClass=${identity}`,
    'Terminal=false',
    'Categories=Utility;',
  ])
  return { launcherPath }
}

function createShimBundle(spec: LauncherSpec, host: LaunchHost, dir: string): Launcher {
  const hostBundle = resolve(host.executable, '../../..')
  const hostInfo = readFileSync(join(hostBundle, 'Contents', 'Info.plist'), 'utf8')
  const name = launcherName(spec.title, spec.appId)
  mkdirSync(dir, { recursive: true })
  using staging = mkdtempDisposableSync(join(dir, '.install-'))
  const bundle = join(staging.path, 'launcher')
  const contents = join(bundle, 'Contents')
  mkdirSync(join(contents, 'MacOS'), { recursive: true })
  // Verify the standalone loader before Info.plist makes codesign treat it as a bundle.
  const loader = join(hostBundle, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Helpers', 'app_shim_loader')
  const codeHash = copySignedLoader(loader, join(contents, 'MacOS', 'app_shim'))
  mkdirSync(join(contents, 'Resources'))
  writeFileSync(join(contents, 'Info.plist'), plist({
    CFBundleIdentifier: appIdentity(host, spec.appId),
    CFBundleName: name,
    CFBundleDisplayName: name,
    CFBundleExecutable: 'app_shim',
    CFBundleIconFile: 'app',
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: '1.0',
    CFBundleVersion: '1',
    LSMinimumSystemVersion: plistString(hostInfo, 'LSMinimumSystemVersion') ?? '12.0',
    NSHighResolutionCapable: true,
    NSPrincipalClass: 'NSApplication',
    JazAppId: spec.appId,
    ElectronAppShimHostPath: hostBundle,
    ElectronAppShimHostBundleIdentifier: plistString(hostInfo, 'CFBundleIdentifier') ?? '',
    ElectronAppShimServerName: host.serverName,
    ElectronAppShimHostArguments: [...host.args, SHIM_LAUNCH_ARG],
  }))
  writeFileSync(join(contents, 'PkgInfo'), 'APPL????')
  writeFileSync(join(contents, 'Resources', 'app.icns'), icns(spec.png))
  prepareInstall(spec, host)
  const launcherPath = freePath(dir, spec, '.app')
  renameSync(bundle, launcherPath)
  return { launcherPath, codeHash }
}

function freePath(dir: string, spec: LauncherSpec, extension: string): string {
  const name = launcherName(spec.title, spec.appId)
  const path = join(dir, name + extension)
  return existsSync(path) ? join(dir, `${name} ${spec.appId.slice(0, 6)}${extension}`) : path
}

export const shimRequirement = (hash: string) => `cdhash H"${hash}"`

function copySignedLoader(loader: string, shim: string): string {
  const result = spawnSync('/usr/bin/codesign', ['-dvvv', loader], { encoding: 'utf8' })
  const hash = /^CDHash=([0-9a-f]{40})$/m.exec(result.stderr ?? '')?.[1]
  if (result.status !== 0 || !hash) throw new Error('Could not read the app launcher signature')
  writeFileSync(shim, readFileSync(loader), { mode: 0o755 })
  const check = spawnSync('/usr/bin/codesign', ['--verify', '--strict', `-R=${shimRequirement(hash)}`, shim])
  if (check.status !== 0) throw new Error('Could not verify the app launcher signature')
  return hash
}

function plistString(text: string, key: string): string | undefined {
  return new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(text)?.[1]
}

function escapeXml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function plist(entries: Record<string, string | boolean | string[]>): string {
  const string = (value: string): string => `<string>${escapeXml(value)}</string>`
  const body = Object.entries(entries).map(([key, value]) =>
    `  <key>${key}</key>\n  ${typeof value === 'boolean' ? `<${value}/>` : Array.isArray(value) ? `<array>${value.map(string).join('')}</array>` : string(value)}`)
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body.join('\n')}
</dict>
</plist>
`
}

// An icns file is a chunk of PNG chunks, each a four-letter type and a big-endian length.
function icns(png: (size: number) => Buffer): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(8)
    head.write(type, 'latin1')
    head.writeUInt32BE(data.length + 8, 4)
    return Buffer.concat([head, data])
  }
  const sizes = [['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024]] as const
  return chunk('icns', Buffer.concat(sizes.map(([type, size]) => chunk(type, png(size)))))
}

// A single 256 px PNG image in an ico container, which Windows shortcuts and taskbars need.
function ico(png: Buffer): Buffer {
  const head = Buffer.alloc(22)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(1, 4)
  head.writeUInt16LE(1, 10)
  head.writeUInt16LE(32, 12)
  head.writeUInt32LE(png.length, 14)
  head.writeUInt32LE(22, 18)
  return Buffer.concat([head, png])
}

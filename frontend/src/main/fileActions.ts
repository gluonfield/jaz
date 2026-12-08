import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, normalize, parse, sep } from 'node:path'
import { ipcMain, shell } from 'electron'
import type { createConnectionSession } from '@main/connectionSession'
import { trustedWindow } from '@main/permissions'
import { FILE_ACTIONS_CHANNEL, INSPECT_DROPPED_FILE_CHANNEL, isOutsideSessionRoots, type DroppedPath } from '@shared/fileActions'
import { isPreviewProxyTargetHostname } from '@shared/preview'
import type { SessionSnapshot } from '@shared/connectionSession'

async function externalFileToReveal(path: string): Promise<string | null> {
  if (!isAbsolute(path) || /^[/\\]{2}/.test(path)) return null
  const clean = normalize(path)
  const { root } = parse(clean)
  const relative = clean.slice(root.length)
  if (!relative || (process.platform === 'win32' && (!/^[a-z]:\\$/i.test(root) || relative.includes(':')))) return null
  let child = root
  let info
  for (const segment of relative.split(sep)) {
    child = join(child, segment)
    info = await lstat(child).catch(() => null)
    if (!info || info.isSymbolicLink()) return null
  }
  return info?.isFile() ? child : null
}

export function installDroppedFileInspection(): void {
  ipcMain.handle(INSPECT_DROPPED_FILE_CHANNEL, async (event, path: unknown): Promise<DroppedPath> => {
    trustedWindow(event)
    if (typeof path === 'string' && isAbsolute(path)) {
      const info = await stat(path).catch(() => undefined)
      if (info?.isDirectory()) return { kind: 'directory', path }
      if (info?.isFile()) return { kind: 'file' }
    }
    return { kind: 'unavailable' }
  })
}

export function installFileActions(connection: Pick<ReturnType<typeof createConnectionSession>, 'authorize' | 'current'>): void {
  const read = (active: SessionSnapshot, path: string) =>
    fetch(new URL(path, active.url), {
      redirect: 'error',
      headers: { Authorization: `Bearer ${active.session?.token ?? ''}`, 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(5000),
    })
  const canReveal = async (active: SessionSnapshot) => {
    if (active.phase !== 'connected' || !isPreviewProxyTargetHostname(new URL(active.url).hostname)) return false
    const probe = randomBytes(16).toString('hex')
    const directory = join(tmpdir(), 'jaz-file-access-' + probe)
    await mkdir(directory, { mode: 0o700 })
    try {
      const secret = randomBytes(32)
      await writeFile(join(directory, 'probe'), secret, { mode: 0o600, flag: 'wx' })
      const response = await read(active, '/v1/local/file-reveal-proof/' + probe)
      return response.ok && await response.text() === createHash('sha256').update(secret).digest('hex')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
  ipcMain.handle(FILE_ACTIONS_CHANNEL, async (event, action: 'canReveal' | 'reveal', backendUrl: string, sessionId: string, path?: string) => {
    const document = connection.authorize(event).document
    const active = connection.current()
    if (active.url !== backendUrl) throw new Error('Backend connection changed')
    const checkConnection = () => {
      connection.authorize(event, document)
      if (connection.current().revision !== active.revision) throw new Error('Backend connection changed')
    }
    const available = await canReveal(active).catch(() => false)
    checkConnection()
    if (action === 'canReveal') return available
    if (action !== 'reveal' || !available || !path) throw new Error('Open folder requires Jaz desktop connected to its local server')
    const params = new URLSearchParams({ path })
    const response = await read(active, `/v1/sessions/${encodeURIComponent(sessionId)}/file?${params}`)
    checkConnection()
    let filePath: string
    if (response.ok) {
      const file = await response.json() as { path: string }
      filePath = file.path
      if (!isAbsolute(filePath) || !(await stat(filePath)).isFile()) throw new Error('The file is not on this machine')
    } else if (response.status === 400 && isOutsideSessionRoots(await response.json().catch(() => null))) {
      const external = await externalFileToReveal(path)
      if (!external) throw new Error('The file could not be located on this machine')
      filePath = external
    } else {
      throw new Error('The file is no longer available')
    }
    checkConnection()
    shell.showItemInFolder(filePath)
  })
}

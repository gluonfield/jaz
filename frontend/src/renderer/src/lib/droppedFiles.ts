import { apiBaseUrl, isCloudApiWorkspace, isLocalBackendUrl } from '@/lib/api/client'

export type UploadEntry = { path: string; file: File | null }
export type FolderSummary = { names: string[]; count: number; bytes: number }

type DroppedFolder = { name: string; entries: UploadEntry[] }

export function uploadEntries(files: File[] | FileList, folders: DroppedFolder[] = []): UploadEntry[] {
  return [
    ...Array.from(files, (file) => ({ path: file.name, file })),
    ...folders.flatMap((folder) => folder.entries),
  ]
}

function hidden(name: string) {
  return name.startsWith('.') || /^(desktop\.ini|thumbs\.db)$/i.test(name)
}

function segment({ name }: FileSystemEntry) {
  if (!name || name.trim() !== name || /[\\/:]/.test(name)) {
    throw new Error(`Unsupported folder entry “${name}”`)
  }
  return name
}

async function readFolder(root: FileSystemEntry, signal: AbortSignal): Promise<UploadEntry[]> {
  const entries: UploadEntry[] = []
  const directories = [{ entry: root, path: segment(root) }]
  for (const { entry, path } of directories) {
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    let empty = true
    for (;;) {
      signal.throwIfAborted()
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
      if (!batch.length) break
      await Promise.all(batch.map(async (child) => {
        if (hidden(child.name)) return
        empty = false
        const childPath = `${path}/${segment(child)}`
        if (child.isDirectory) {
          directories.push({ entry: child, path: childPath })
          return
        }
        const file = await new Promise<File>((resolve, reject) => (child as FileSystemFileEntry).file(resolve, reject))
        entries.push({ path: childPath, file })
      }))
    }
    if (empty) entries.push({ path, file: null })
  }
  return entries
}

export async function prepareFileDrop(
  data: DataTransfer,
  chat: boolean,
  signal: AbortSignal,
  confirm: (summary: FolderSummary, signal: AbortSignal) => Promise<boolean>,
) {
  const live = chat && !!window.jaz && isLocalBackendUrl(apiBaseUrl()) && !isCloudApiWorkspace()
  // The drag data store closes as soon as the drop handler yields.
  const items = Array.from(data.items).filter((item) => item.kind === 'file')
  const captured = await Promise.all(items.map(async (item) => {
    const entry = item.webkitGetAsEntry?.()
    const file = item.getAsFile()
    const native = file && (live || !entry?.isDirectory) ? await window.jaz?.inspectDroppedFile(file) : undefined
    return { entry, file, native }
  }))
  const copying = !live && captured.some(({ entry }) => entry?.isDirectory)
  const files: File[] = []
  const paths: string[] = []
  const folders: DroppedFolder[] = []
  let unavailable = false
  for (const { entry, file, native } of captured) {
    if (copying && hidden(entry?.name ?? file?.name ?? '')) continue
    if (live && native?.kind === 'directory') {
      paths.push(native.path)
    } else if (copying && entry?.isDirectory) {
      const name = chat ? entry.name + '.zip' : entry.name
      folders.push({ name, entries: await readFolder(entry, signal) })
    } else if (file && !entry?.isDirectory && (!native || native.kind === 'file')) {
      files.push(file)
    } else {
      unavailable = true
    }
  }
  const entries = uploadEntries(files, folders)
  if (copying) {
    signal.throwIfAborted()
    const names = [...folders, ...files].map(({ name }) => name)
    if (!names.length) throw new Error('Hidden folders are skipped.')
    if (new Set(names).size !== names.length) throw new Error('Rename duplicate items or drop them separately.')
    const summary = { names, count: 0, bytes: 0 }
    for (const { file } of entries) {
      if (!file) continue
      summary.count += 1
      summary.bytes += file.size
    }
    if (!await confirm(summary, signal)) return
    if (chat) {
      for (const folder of folders) files.push(await folderSnapshot(folder, signal))
    }
  }
  return { files, paths, entries, unavailable }
}

async function folderSnapshot(folder: DroppedFolder, signal: AbortSignal): Promise<File> {
  const { Zip, ZipPassThrough } = await import('three/addons/libs/fflate.module.js')
  const size = folder.entries.reduce((sum, entry) => sum + (entry.file?.size ?? 0), 0)
  if (folder.entries.length >= 65535 || size >= 2 ** 32) {
    throw new Error(`“${folder.name}” is too large for a ZIP attachment. Drop smaller folders separately.`)
  }
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let bytes = 0
      const zip = new Zip((error, chunk, final) => {
        if (error) throw error
        bytes += chunk.byteLength
        if (bytes >= 2 ** 32) throw new Error('ZIP attachments must be smaller than 4 GB.')
        controller.enqueue(chunk)
        if (final) controller.close()
      })
      for (const { path, file } of folder.entries) {
        signal.throwIfAborted()
        const entry = new ZipPassThrough(file ? path : path + '/')
        zip.add(entry)
        if (file) {
          await file.stream().pipeTo(new WritableStream({ write: (chunk) => entry.push(chunk) }), { signal })
        }
        entry.push(new Uint8Array(), true)
      }
      zip.end()
    },
  })
  return new File([await new Response(stream).blob()], folder.name, { type: 'application/zip' })
}

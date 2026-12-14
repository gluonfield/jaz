export type UploadEntry = { path: string; file?: File }

type DroppedFolder = { name: string; entries: UploadEntry[] }

export type DroppedFiles = {
  files: File[]
  paths: string[]
  folders: DroppedFolder[]
  unavailable: boolean
}

export function uploadEntries(files: File[] | FileList, folders: DroppedFolder[] = []): UploadEntry[] {
  return [
    ...Array.from(files, (file) => ({ path: file.name, file })),
    ...folders.flatMap((folder) => folder.entries),
  ]
}

function hidden(name: string) {
  return name.startsWith('.') || /^(desktop\.ini|thumbs\.db)$/i.test(name)
}

async function readFolder(root: FileSystemEntry, signal: AbortSignal): Promise<DroppedFolder> {
  const entries: UploadEntry[] = []
  const visit = async (entry: FileSystemEntry, path: string) => {
    signal.throwIfAborted()
    if (!entry.name || entry.name.trim() !== entry.name || /[\\/:]/.test(entry.name)) {
      throw new Error(`Unsupported folder entry “${entry.name}”`)
    }
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject))
      entries.push({ path, file })
      return
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    const start = entries.length
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
      if (!batch.length) break
      for (const child of batch) {
        if (!hidden(child.name)) await visit(child, `${path}/${child.name}`)
      }
    }
    if (entries.length === start) entries.push({ path })
  }
  await visit(root, root.name)
  return { name: root.name, entries }
}

export async function readFileDrop(data: DataTransfer, live: boolean, signal: AbortSignal): Promise<DroppedFiles> {
  const drop: DroppedFiles = { files: [], paths: [], folders: [], unavailable: false }
  const items = Array.from(data.items).filter((item) => item.kind === 'file')
  // The drag data store closes as soon as the drop handler yields.
  const captured = await Promise.all(items.map(async (item) => {
    const entry = item.webkitGetAsEntry?.()
    const file = item.getAsFile()
    const native = file && (live || !entry?.isDirectory) ? await window.jaz?.inspectDroppedFile(file) : undefined
    return { entry, file, native }
  }))
  const copyingFolders = !live && captured.some(({ entry }) => entry?.isDirectory)
  for (const { entry, file, native } of captured) {
    if (copyingFolders && hidden(entry?.name ?? file?.name ?? '')) continue
    if (live && native?.kind === 'directory') {
      drop.paths.push(native.path)
    } else if (!live && entry?.isDirectory) {
      drop.folders.push(await readFolder(entry, signal))
    } else if (file && !entry?.isDirectory && (!native || native.kind === 'file')) {
      drop.files.push(file)
    } else {
      drop.unavailable = true
    }
  }
  if (copyingFolders && !drop.folders.length) throw new Error('Hidden folders are skipped.')
  return drop
}

export async function folderSnapshot(folder: DroppedFolder, signal: AbortSignal): Promise<File> {
  const { Zip, ZipPassThrough } = await import('three/addons/libs/fflate.module.js')
  const size = folder.entries.reduce((sum, entry) => sum + (entry.file?.size ?? 0), 0)
  if (folder.entries.length >= 65535 || size >= 2 ** 32) {
    throw new Error(`“${folder.name}” is too large for a ZIP attachment. Drop smaller folders separately.`)
  }
  const parts: BlobPart[] = []
  let bytes = 0
  const zip = new Zip((error, chunk) => {
    if (error) throw error
    bytes += chunk.byteLength
    if (bytes >= 2 ** 32) throw new Error('ZIP attachments must be smaller than 4 GB.')
    parts.push(chunk)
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
  return new File(parts, folder.name + '.zip', { type: 'application/zip' })
}

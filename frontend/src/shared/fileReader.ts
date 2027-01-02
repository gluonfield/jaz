export interface FileLocation {
  page?: number
  sheet?: string
  range?: string
  line?: number
  text?: string
}

export interface FileReference {
  path: string
  /** The original Cloud upload, independent of later changes to the path. */
  inputId?: string
  location?: FileLocation
}

export interface FileReferenceMatch {
  raw: string
  index: number
  reference: FileReference
}

function isSpreadsheetPath(path: string): boolean {
  return /\.(csv|tsv|xlsx|xls|xlsm|xlsb|ods)$/i.test(path)
}

export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path)
}

export function playbackFormat(path: string) {
  if (/\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(path)) return 'audio'
  if (/\.(mp4|webm|mov)$/i.test(path)) return 'video'
}

export function documentFormat(path: string) {
  if (isMarkdownPath(path)) return 'md'
  if (isSpreadsheetPath(path)) return 'spreadsheet'
  if (/\.html?$/i.test(path)) return 'html'
  if (/\.docx$/i.test(path)) return 'docx'
  if (/\.pptx$/i.test(path)) return 'pptx'
  if (/\.pdf$/i.test(path)) return 'pdf'
  if (/\.svg$/i.test(path)) return 'svg'
  if (/\.(step|stp|iges|igs|brep|brp|stl|obj|gltf|glb|3mf|ply)$/i.test(path)) return 'cad'
  if (/\.txt$/i.test(path)) return 'txt'
  if (playbackFormat(path)) return 'media'
}

export function isFileURL(value: string): boolean {
  return /^file:/i.test(value)
}

// A sandboxed page can link to a file under its own directory, never a host path.
export function resolvePageLink(href: string, page: string): FileReference | null {
  const target = decoded(href.split('#', 1)[0]).trim()
  if (/^[\\/~]|:|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(target) || hasC0Control(target)) return null
  return resolveFileLink(href, page)
}

export function resolveFileLink(value: string, documentPath?: string): FileReference | null {
  const hash = value.indexOf('#')
  const fragment = hash < 0 ? '' : value.slice(hash + 1)
  const target = (hash < 0 ? value : value.slice(0, hash)).trim()
  const fileURL = isFileURL(target)
  const line = fileURL && target.includes('?') ? null : FILE_LINE_SUFFIX.exec(target)
  const address = line ? line[1] : target
  let path = fileURL ? localFileURLPath(address) : decoded(address)
  if (!path || /[\0\r\n]/.test(path)) return null
  if (!fileURL) {
    const absolute = isAbsoluteFilePath(path)
    if (!absolute && (/^[a-z][a-z\d+.-]*:|^#/i.test(path) || !line && !/\.[a-z\d]+$/i.test(path))) return null
    const directory = documentPath?.slice(0, Math.max(documentPath.lastIndexOf('/'), documentPath.lastIndexOf('\\')) + 1) ?? ''
    path = normalizeFilePath(absolute ? path : directory + path)
  }
  const location: FileLocation = line ? { line: Number(line[2]) } : {}
  const params = new URLSearchParams(fragment)
  const page = Number(params.get('page'))
  if (Number.isSafeInteger(page) && page > 0) location.page = page
  const text = params.get('text')
  if (text) location.text = text
  if (isSpreadsheetPath(path) && fragment) {
    const selection = decoded(fragment)
    const split = selection.lastIndexOf('!')
    const range = split < 0 ? selection : selection.slice(split + 1)
    if (/^\$?[a-z]+\$?[1-9]\d*(?::\$?[a-z]+\$?[1-9]\d*)?$/i.test(range)) {
      location.range = range.toUpperCase()
    }
    const sheet = split >= 0 ? selection.slice(0, split) : location.range ? '' : selection
    if (sheet) location.sheet = sheet.replace(/^'(.*)'$/, '$1').replace(/''/g, "'")
  }
  return Object.keys(location).length ? { path, location } : { path }
}

function hasC0Control(value: string): boolean {
  for (const char of value) {
    if (char < ' ') return true
  }
  return false
}

export function localFileURLPath(address: string): string | null {
  if (!/^file:\/\//i.test(address) || address.includes('\\') || hasC0Control(address)) return null
  if (/%(?:2f|5c)/i.test(address.split(/[?#]/, 1)[0])) return null
  try {
    const url = new URL(address)
    if (url.hostname) return null
    const path = decodeURIComponent(url.pathname)
    if (!path.startsWith('/') || path.startsWith('//') || hasC0Control(path)) return null
    return path.replace(/^\/(?=[a-z]:\/)/i, '')
  } catch {
    return null
  }
}

function decoded(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function normalizeFilePath(path: string): string {
  const prefix = /^(?:[a-z]:[\\/]|[\\/]{1,2})/i.exec(path)?.[0] ?? ''
  const separator = path.includes('\\') ? '\\' : '/'
  const parts: string[] = []
  for (const part of path.slice(prefix.length).split(/[\\/]/)) {
    if (!part || part === '.') continue
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop()
    else if (part !== '..' || !prefix) parts.push(part)
  }
  return prefix + parts.join(separator)
}

const FILE_LINE_SUFFIX = /^(.*?):(\d+)(?::\d+)?$/
const FILE_EXT = String.raw`\.[A-Za-z0-9][A-Za-z0-9]*`
const PATH_SEGMENT = String.raw`[^/\\\s<>(){}]+`
const FILE_NAME = `${PATH_SEGMENT}${FILE_EXT}`
const FILE_REFERENCE_LEFT_EDGE = /[\p{L}\p{N}_.~@%+-]/u
const FILE_REFERENCE_RIGHT_EDGE = /[\p{L}\p{N}_~@%+-]/u
const FILE_REFERENCE_PATTERN = new RegExp(
  String.raw`(?:` +
    [
      String.raw`file:\/\/[^\s<>(){}]+${FILE_EXT}`,
      String.raw`\/(?:${PATH_SEGMENT}\/)+${FILE_NAME}`,
      String.raw`[A-Za-z]:[\\/](?:${PATH_SEGMENT}[\\/])*${FILE_NAME}`,
      String.raw`[/\\]{2}${PATH_SEGMENT}[/\\]${PATH_SEGMENT}(?:[/\\]${PATH_SEGMENT})*[/\\]${FILE_NAME}`,
    ].join('|') +
    String.raw`)(?::\d+(?::\d+)?)?(?:#[^\s<>(){}]+)?`,
  'g',
)

export function parseFileReference(value: string): FileReference | null {
  const target = value.trim().replace(/[),.;]+$/, '')
  const reference = resolveFileLink(target)
  return reference && isAbsoluteFilePath(reference.path) ? reference : null
}

export function findFileReferences(value: string): FileReferenceMatch[] {
  if (!value.includes('/') && !value.includes('\\')) return []
  const out: FileReferenceMatch[] = []
  FILE_REFERENCE_PATTERN.lastIndex = 0
  for (const match of value.matchAll(FILE_REFERENCE_PATTERN)) {
    const raw = match[0]
    const index = match.index ?? 0
    if (!hasFileReferenceBoundary(value, index, raw)) continue
    const reference = parseFileReference(raw)
    if (!reference) continue
    out.push({ raw, index, reference })
  }
  return out
}

function hasFileReferenceBoundary(value: string, index: number, raw: string): boolean {
  if (index > 0) {
    const prev = value[index - 1]
    if (prev === '/' || prev === '\\') return false
    if ((raw.startsWith('//') || raw.startsWith('\\\\')) && prev === ':') return false
    if (FILE_REFERENCE_LEFT_EDGE.test(prev)) return false
  }
  const next = value[index + raw.length]
  if (next === undefined) return true
  if (next === '/' || next === '\\') return false
  if (FILE_REFERENCE_RIGHT_EDGE.test(next)) return false
  if (next !== '.') return true
  const afterDot = value[index + raw.length + 1]
  return afterDot === undefined || /\s|[),;!?]/.test(afterDot)
}

export function isAbsoluteFilePath(value: string): boolean {
  return (
    /^file:\/\//i.test(value) ||
    (value.startsWith('/') && !value.startsWith('//')) ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    /^[/\\]{2}[^/\\]+[/\\][^/\\]+/.test(value)
  )
}

import { isAbsoluteFilePath, isFileURL, localFileURLPath } from '@shared/fileReader'

export function withImageParam(url: string, imageId: string): string {
  const sep = url.includes('?') ? '&' : '?'
  return `${url}${sep}image=${encodeURIComponent(imageId)}`
}

export function markdownImageSource(
  src: string,
  documentPath?: string,
): { url: string } | { path: string } | null {
  if (src.startsWith('//')) {
    return { url: 'https:' + src }
  }
  if (/^https?:\/\//i.test(src) || /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml)[;,]/i.test(src)) {
    return { url: src }
  }
  if (!src || src.startsWith('#')) {
    return null
  }
  if (isFileURL(src)) {
    const path = localFileURLPath(src)
    return path ? { path } : null
  }
  let path: string
  try {
    path = decodeURIComponent(src)
  } catch {
    return null
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) {
    return null
  }
  if (documentPath && !isAbsoluteFilePath(path)) {
    const directory = documentPath.slice(0, Math.max(documentPath.lastIndexOf('/'), documentPath.lastIndexOf('\\')) + 1)
    path = directory + path
  }
  return { path }
}

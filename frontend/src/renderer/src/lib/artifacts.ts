import type { ArtifactEvent } from './api/types'

export type HTMLFile = { blob: Blob; kind: 'page' | 'fragment' | 'blank' }

export async function readHTMLFile(source: Blob): Promise<HTMLFile | null> {
  let blob = source
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  const chunk = 4096
  let prefix = ''
  for (let start = 0; start < source.size; start += chunk) {
    const end = start + chunk
    const partial = end < source.size
    const text = decoder.decode(await source.slice(start, end).arrayBuffer(), { stream: partial })
    if (text.includes('\0')) return null
    // After the host script a leading BOM would be body text and close the head.
    if (start === 0 && text.startsWith('\ufeff')) blob = source.slice(3)
    prefix = (prefix + text).trimStart()
    if (prefix && (!partial || prefix.length >= chunk)) {
      return { blob, kind: isFullHTMLDocument(prefix, partial) ? 'page' : 'fragment' }
    }
  }
  return { blob, kind: 'blank' }
}

// A full document lays out its own page; a fragment is laid out by its host.
export function isFullHTMLDocument(code: string, partial = false): boolean {
  let source = code.trimStart()
  while (source.startsWith('<!--')) {
    const end = source.indexOf('-->')
    if (end < 0) return partial
    source = source.slice(end + 3).trimStart()
  }
  if (!source && partial) return true
  return /^(?:<!doctype\s+html|<(?:html|head|body))(?=[\s/>])/i.test(source)
}

export interface ArtifactInput {
  title: string
  code: string
  loadingMessages: string[]
}

export function artifactSourceKey({ title, code }: ArtifactInput): string {
  let hash = 0
  for (let index = 0; index < code.length; index++) {
    hash = (hash * 31 + code.charCodeAt(index)) | 0
  }
  return `artifact:${title}:${hash}`
}

export interface ResolvedAsset {
  url: string
  size: number
  contentType: string
  etag?: string
  expiresAt: string
}

const RESIZE_OBSERVER_LAYOUT_WARNING = 'ResizeObserver loop completed with undelivered notifications.'

export function artifactErrorForDisplay(message: string): string | undefined {
  return message === RESIZE_OBSERVER_LAYOUT_WARNING ? undefined : message
}

// An artifact frame opens at the start height, then takes the height its
// document reports, bounded between the minimum and ceiling while ignoring
// teardown collapses. Public links size it the same way.
export const ARTIFACT_START_HEIGHT = 280
const ARTIFACT_MIN_HEIGHT = 180
export const ARTIFACT_MAX_HEIGHT = 5000
export const ARTIFACT_COLLAPSE_HEIGHT = 8
export const ARTIFACT_HEIGHT_THROTTLE_MS = 180

export function artifactFrameHeight(
  reported: unknown,
  maxHeight = ARTIFACT_MAX_HEIGHT,
  minHeight = ARTIFACT_MIN_HEIGHT,
): number | null {
  if (typeof reported !== 'number' || !Number.isFinite(reported) || reported <= ARTIFACT_COLLAPSE_HEIGHT) {
    return null
  }
  const floor = Math.max(ARTIFACT_MIN_HEIGHT, Math.floor(minHeight))
  const ceiling = Math.max(floor, Math.min(ARTIFACT_MAX_HEIGHT, Math.floor(maxHeight)))
  return Math.min(ceiling, Math.max(floor, Math.ceil(reported)))
}

export function createHeightThrottle(
  apply: (height: number) => void,
  {
    initial,
    intervalMs = ARTIFACT_HEIGHT_THROTTLE_MS,
    minHeight = ARTIFACT_MIN_HEIGHT,
    maxHeight = ARTIFACT_MAX_HEIGHT,
    now = () => Date.now(),
    schedule = (fn: () => void, ms: number) => setTimeout(fn, ms),
    cancel = (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  }: {
    initial: number
    intervalMs?: number
    minHeight?: number
    maxHeight?: number
    now?: () => number
    schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
    cancel?: (handle: ReturnType<typeof setTimeout>) => void
  },
) {
  let applied = initial
  let lastAt = Number.NEGATIVE_INFINITY
  let pending: number | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const flush = (next: number) => {
    pending = null
    if (next === applied) return
    applied = next
    lastAt = now()
    apply(next)
  }

  return {
    push(reported: unknown) {
      const next = artifactFrameHeight(reported, maxHeight, minHeight)
      if (next === null) return
      if (timer !== null) {
        if (next === applied) {
          cancel(timer)
          timer = null
          pending = null
        } else {
          pending = next
        }
        return
      }
      if (next === applied) return
      const remaining = intervalMs - (now() - lastAt)
      if (remaining <= 0) {
        flush(next)
        return
      }
      pending = next
      timer = schedule(() => {
        timer = null
        if (pending !== null) flush(pending)
      }, remaining)
    },
    dispose() {
      if (timer !== null) {
        cancel(timer)
        timer = null
      }
      pending = null
    },
  }
}

export function canOpenFrameLink(frame: HTMLIFrameElement | null): boolean {
  return Boolean(frame && navigator.userActivation?.isActive && document.activeElement === frame)
}

export function isWebLink(href: unknown): href is string {
  return typeof href === 'string' && /^https?:\/\//i.test(href) && URL.canParse(href)
}

export function sanitizeAssetOrigin(raw?: string): string {
  if (!raw) return ''
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'jaz-local:') {
      return parsed.host === 'backend' ? 'jaz-local://backend' : ''
    }
    if (parsed.protocol === 'https:') {
      return parsed.origin
    }
    if (parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
      return parsed.origin
    }
  } catch {
    // Ignore malformed origins.
  }
  return ''
}

export function resolvePluginAssetRelpath(assetPath: string, viewFile?: string): string {
  const trimmed = assetPath.trim()
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\') || trimmed.startsWith('/') || trimmed.endsWith('/') || trimmed.includes('//')) {
    throw new Error('Asset path must be relative to the thread workspace')
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    throw new Error('Asset path must be relative to the thread workspace')
  }
  if (/[?#]/.test(trimmed)) {
    throw new Error('Asset path must not include query or fragment parameters')
  }
  const parts: string[] = []
  if (viewFile) {
    const viewParts = viewFile.trim().replace(/\\/g, '/').split('/').filter((segment) => segment && segment !== '.')
    if (viewParts.includes('..')) {
      throw new Error('View path must stay inside the thread workspace')
    }
    if (viewParts.length > 1) {
      parts.push(...viewParts.slice(0, -1))
    }
  }
  for (const segment of trimmed.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (parts.length === 0) {
        throw new Error('Asset path must stay inside the thread workspace')
      }
      parts.pop()
      continue
    }
    parts.push(segment)
  }
  if (parts.length === 0) {
    throw new Error('Asset path is required')
  }
  return parts.join('/')
}

// What the thread's agent is doing, as a plugin's view hears it: asking means
// a question to the user is open in the chat.
export type AgentState = 'idle' | 'working' | 'asking'

function toolRecord(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) } catch { return undefined }
  }
  return raw && typeof raw === 'object' ? raw as Record<string, unknown> : undefined
}

export function artifactToolError(raw: unknown): string {
  const result = toolRecord(raw)
  if (result?.status !== 'error' && result?.isError !== true) return ''
  return typeof result.error === 'string' ? result.error : 'Artifact failed.'
}

export function parseArtifactToolArgs(raw?: unknown): ArtifactInput | null {
  const input = toolRecord(raw)
  if (!input) return null
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  const source = input.html ?? input.widget_code
  const code = typeof source === 'string' ? source : ''
  if (!title || !code.trim()) return null
  return {
    title,
    code,
    loadingMessages: loadingMessages(input.loading_messages),
  }
}

export function artifactInputFromEvent(artifact?: ArtifactEvent): ArtifactInput | null {
  if (!artifact?.title.trim() || !artifact.widget_code.trim()) return null
  return {
    title: artifact.title.trim(),
    code: artifact.widget_code,
    loadingMessages: loadingMessages(artifact.loading_messages),
  }
}

function loadingMessages(value: unknown): string[] {
  return Array.isArray(value)
    ? value.flatMap((item) => (typeof item === 'string' && item.trim() ? [item.trim()] : [])).slice(0, 4)
    : []
}

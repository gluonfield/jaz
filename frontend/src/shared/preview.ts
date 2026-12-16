import { isFileURL, parseFileReference } from './fileReader'

export const PREVIEW_PARTITION = 'persist:jaz-preview'
export const BROWSER_PASSKEY_FALLBACK_ARGUMENT = '--jaz-browser-passkey-fallback'
export const BROWSER_PASSKEY_FALLBACK_CHANNEL = 'jaz:browser-passkey-fallback'
export const BROWSER_NEW_TAB_CHANNEL = 'jaz:browser-new-tab'

const GOOGLE_PASSKEY_CHALLENGE = /^\/(?:v3\/signin|signin\/v2)\/challenge\/(?:pk|sk)(?:\/|$)/

export function googlePasskeyDestination(url: string, title?: string): string | null {
  const page = URL.parse(url)
  if (page?.origin !== 'https://accounts.google.com' || !GOOGLE_PASSKEY_CHALLENGE.test(page.pathname)) {
    return null
  }
  return title === 'Google Cloud Platform' ? 'https://console.cloud.google.com/' : 'https://accounts.google.com/'
}

const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i

export function isPreviewURL(value: string): boolean {
  return previewURL(value) !== null
}

export function shouldPreviewURLByDefault(value: string): boolean {
  return isPreviewURL(value)
}

function previewURL(value: string): URL | null {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null
  } catch {
    return null
  }
}

function isLoopbackInput(value: string): boolean {
  try {
    return isPreviewProxyTargetHostname(new URL(`http://${value}`).hostname)
  } catch {
    return false
  }
}

export function isPreviewProxyTargetHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  )
}

export function shouldProxyPreview(value: string): boolean {
  const parsed = previewURL(value)
  return parsed !== null && isPreviewProxyTargetHostname(parsed.hostname)
}

const DEFAULT_PREVIEW_PATTERNS = ['localhost', '127\\.0\\.0\\.1']

export function resolvePreviewPatterns(configured?: readonly string[]): string[] {
  const cleaned = (configured ?? []).map((pattern) => pattern.trim()).filter(Boolean)
  return cleaned.length ? cleaned : [...DEFAULT_PREVIEW_PATTERNS]
}

export function matchesPreviewPattern(value: string, patterns: readonly string[]): boolean {
  const parsed = previewURL(value)
  if (!parsed) return false
  return patterns.some((pattern) => testPreviewPattern(pattern, parsed.href))
}

function testPreviewPattern(pattern: string, href: string): boolean {
  try {
    return new RegExp(pattern, 'i').test(href)
  } catch {
    return false
  }
}

const URL_IN_TEXT = /https?:\/\/[^\s<>()[\]"'`]+/gi

// Pull http(s) URLs from assistant prose, keep those matching a preview pattern,
// deduped in first-seen order. Trailing delimiters/punctuation are shaved.
export function findPreviewURLs(text: string, patterns: readonly string[]): string[] {
  const matches = text.match(URL_IN_TEXT)
  if (!matches) return []
  const seen = new Set<string>()
  const urls: string[] = []
  for (const raw of matches) {
    const url = raw.replace(/[\\.,;:!?)\]}'"*_]+$/, '')
    const parsed = previewURL(url)
    if (!parsed || seen.has(parsed.href) || !patterns.some((pattern) => testPreviewPattern(pattern, parsed.href))) continue
    seen.add(parsed.href)
    urls.push(url)
  }
  return urls
}

export function normalizePreviewURL(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  const file = parseFileReference(trimmed)
  if (file) {
    return isFileURL(trimmed) ? trimmed : file.path
  }
  return addressURL(trimmed) ?? `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`
}

// The web address typed input names, or null when it reads as a search.
export function addressURL(value: string): string | null {
  const trimmed = value.trim()
  const withScheme = SCHEME_PATTERN.test(trimmed)
    ? trimmed
    : isLoopbackInput(trimmed)
      ? `http://${trimmed}`
      : `https://${trimmed}`
  const parsed = previewURL(withScheme)
  return parsed && (/^[^/?#]*:/.test(trimmed) || /[.:]|^localhost$/.test(parsed.hostname)) ? parsed.toString() : null
}

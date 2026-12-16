// What a public link shows to anyone who opens it: a read-only snapshot of one
// thread or app. Nothing here signs in, and every read stays under the link's
// own token.

export interface PublicShareAttachment {
  id: string
  name: string
  mime_type: string
  size: number
}

export interface PublicShareMessage {
  seq: number
  role: 'user' | 'assistant'
  content: string
  created_at: string
  images?: { media_type: string; base64: string }[]
  attachments?: PublicShareAttachment[]
}

export interface PublicShareArtifact {
  seq: number
  title: string
}

export interface PublicShareThread {
  messages: PublicShareMessage[]
  artifacts: PublicShareArtifact[]
}

export interface PublicShareApp {
  kind: 'artifact' | 'document'
  description: string
  entry_path: string
  content_url: string
  // A whole HTML page, which lays itself out. Cloud omits it for fragments and
  // for links shared before it recorded the difference.
  page?: boolean
}

// The owner's colour theme. Light or dark follows whoever reads the link.
export interface PublicShareAppearance {
  hue: number
  tint: number
}

export type PublicShare = { title: string; shared_at: string; appearance?: PublicShareAppearance } & (
  | { kind: 'thread'; thread: PublicShareThread }
  | { kind: 'app'; app: PublicShareApp }
)

export type PublicThreadItem =
  | { seq: number; message: PublicShareMessage }
  | { seq: number; artifact: PublicShareArtifact }

const SHARE_PAGE = '/share'
const SHARE_API = '/v1/public/shares/'
const TOKEN = /^[A-Za-z0-9_-]{43}$/

// The token of a public link's page, or null when the page is not one. A link
// with a missing or malformed token is still a public page: it reads as removed.
export function publicShareToken(pathname: string): string | null {
  if (pathname !== SHARE_PAGE && !pathname.startsWith(SHARE_PAGE + '/')) return null
  return pathname.slice(SHARE_PAGE.length + 1).replace(/\/+$/, '')
}

// A thread as it is read: messages and the artifacts shown between them.
export function publicThreadItems(thread: PublicShareThread): PublicThreadItem[] {
  return [
    ...thread.messages.map((message) => ({ seq: message.seq, message })),
    ...thread.artifacts.map((artifact) => ({ seq: artifact.seq, artifact })),
  ].sort((a, b) => a.seq - b.seq)
}

export function publicShareAssetPath(token: string, kind: 'artifacts' | 'attachments', id: string | number): string {
  return `${SHARE_API}${token}/${kind}/${encodeURIComponent(id)}`
}

// The colours this window is drawn in, which a public link carries to its page.
export function pageAppearance(): PublicShareAppearance {
  const style = getComputedStyle(document.documentElement)
  return { hue: Number(style.getPropertyValue('--hue')), tint: Number(style.getPropertyValue('--tint')) }
}

// The only links a public page follows lead to the web.
export function isWebLink(href: unknown): href is string {
  return typeof href === 'string' && /^https?:\/\//i.test(href)
}

function read(path: string, signal?: AbortSignal): Promise<Response> {
  return fetch(path, { credentials: 'omit', referrerPolicy: 'no-referrer', signal })
}

// The snapshot behind a link, or null once the link is removed or was never valid.
export async function fetchPublicShare(token: string, signal?: AbortSignal): Promise<PublicShare | null> {
  if (!TOKEN.test(token)) return null
  const response = await read(SHARE_API + token, signal)
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`Could not load this page (${response.status})`)
  return (await response.json()) as PublicShare
}

export async function fetchPublicShareText(path: string, signal?: AbortSignal): Promise<string> {
  const response = await read(path, signal)
  if (!response.ok) throw new Error(`Could not load this content (${response.status})`)
  return response.text()
}

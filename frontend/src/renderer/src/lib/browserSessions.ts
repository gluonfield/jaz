import { createContext, useContext, useLayoutEffect } from 'react'
import type { Attachment } from '@/lib/api/types'
import type { BrowserAnnotation } from '@/lib/messageContext'

export type PreviewTarget = { displayUrl: string; sourceUrl: string; title?: string; favicon?: string }
export type BrowserPresentation = {
  onClose?: () => void
  onOpenTab?: (url: string) => void
  onAddBrowserAnnotation?: (annotation: BrowserAnnotation, screenshot?: Attachment) => void
  onUploadAttachment?: (file: File) => Promise<Attachment>
}
export type BrowserSession = {
  id: string
  ownerId?: string
  controlled?: boolean
  generation?: number
  reloads?: number
  target: PreviewTarget
  presentation?: BrowserPresentation
}

const EMPTY_TARGET: PreviewTarget = { displayUrl: '', sourceUrl: '' }

export class BrowserSessions {
  private sessions: BrowserSession[] = []
  private listeners = new Set<() => void>()
  private viewers = new Map<string, (id: string) => void | Promise<void>>()
  private pendingReveals = new Set<string>()

  getSnapshot = (): BrowserSession[] => this.sessions

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  // A conversation's viewer reveals the browser tabs it owns.
  bind(ownerId: string, show: (id: string) => void | Promise<void>): () => void {
    this.viewers.set(ownerId, show)
    // Binding runs during React's commit; revealing can synchronously render the panel.
    queueMicrotask(() => {
      for (const id of [...this.pendingReveals]) {
        if (this.ownerOf(id) === ownerId) this.show(id)
      }
    })
    return () => {
      if (this.viewers.get(ownerId) === show) this.viewers.delete(ownerId)
    }
  }

  hasTab(ownerId: string, id: string): boolean {
    return this.sessions.some((entry) => entry.id === id && entry.ownerId === ownerId)
  }

  open(id: string, url: string): void {
    this.update(id, { ownerId: id, target: { displayUrl: url, sourceUrl: url } })
    this.show(id)
  }

  show(id: string): void | Promise<void> {
    this.pendingReveals.delete(id)
    const entry = this.sessions.find((session) => session.id === id)
    if (entry?.presentation) return
    const show = this.viewers.get(entry?.ownerId ?? id)
    if (!show) {
      this.pendingReveals.add(id)
      return
    }
    // Agent commands can reveal the primary tab before its first navigation.
    if (!entry?.ownerId) this.update(id, { ownerId: id })
    return show(id)
  }

  // A page's new tab belongs to the conversation that owns the page: it opens
  // beside the page while it is shown, otherwise when that conversation is next
  // visited, and never in another conversation.
  openFrom(id: string, url: string): void {
    const source = this.sessions.find((session) => session.id === id)
    if (source?.presentation?.onOpenTab) {
      source.presentation.onOpenTab(url)
    } else if (source) {
      this.show(this.openTab(this.ownerOf(id), url))
    }
  }

  openTab(ownerId: string, url = ''): string {
    const existing = url && this.sessions.find((entry) => entry.ownerId === ownerId && entry.target.displayUrl === url)
    if (existing) {
      return existing.id
    }
    const primary = this.sessions.find((entry) => entry.id === ownerId)
    const id = primary?.ownerId ? crypto.randomUUID() : ownerId
    this.update(id, { ownerId, target: { displayUrl: url, sourceUrl: url } })
    return id
  }

  duplicate(ownerId: string, id: string): string {
    const copy = crypto.randomUUID()
    this.update(copy, { ownerId, target: this.sessions.find((session) => session.id === id)?.target ?? EMPTY_TARGET })
    return copy
  }

  reload(id: string): void {
    const entry = this.sessions.find((session) => session.id === id)
    if (entry) {
      this.update(id, { reloads: (entry.reloads ?? 0) + 1 })
    }
  }

  update(id: string, patch: Partial<Omit<BrowserSession, 'id'>>): void {
    const current = this.sessions.find((session) => session.id === id)
    const next = { id, target: EMPTY_TARGET, ...current, ...patch }
    this.sessions = current
      ? this.sessions.map((session) => session === current ? next : session)
      : [...this.sessions, next]
    this.listeners.forEach((listener) => listener())
  }

  present(id: string, presentation: BrowserPresentation): () => void {
    this.update(id, { presentation })
    return () => {
      if (this.sessions.find((session) => session.id === id)?.presentation === presentation) {
        this.update(id, { presentation: undefined })
      }
    }
  }

  close(id: string): void {
    this.pendingReveals.delete(id)
    const entry = this.sessions.find((session) => session.id === id)
    if (!entry) {
      return
    }
    if (!entry.ownerId || entry.ownerId === id) {
      this.update(id, { ownerId: undefined, controlled: false, target: EMPTY_TARGET, presentation: undefined, generation: (entry.generation ?? 0) + 1 })
    } else {
      this.sessions = this.sessions.filter((session) => session.id !== id)
      this.listeners.forEach((listener) => listener())
    }
  }

  private ownerOf(id: string): string {
    return this.sessions.find((session) => session.id === id)?.ownerId ?? id
  }

  clear(): void {
    this.sessions = []
    this.viewers.clear()
    this.pendingReveals.clear()
    this.listeners.forEach((listener) => listener())
  }
}

export const BrowserSessionsContext = createContext<BrowserSessions | null>(null)

export function useBrowserSessions(): BrowserSessions {
  const sessions = useContext(BrowserSessionsContext)
  if (!sessions) throw new Error('Browser sessions require BrowserWorkspace')
  return sessions
}

// Without `show` the conversation's browser works out of sight, as it does
// while the conversation is closed.
export function useSessionPreview(sessionId: string, show?: (id: string) => void | Promise<void>) {
  const sessions = useBrowserSessions()
  useLayoutEffect(() => show && sessions.bind(sessionId, show), [sessions, sessionId, show])
}

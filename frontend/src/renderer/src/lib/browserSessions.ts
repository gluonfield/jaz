import { createContext, useContext, useLayoutEffect } from 'react'
import type { BrowserPageAPI, BrowserPageEvent, BrowserPopup } from '@shared/browserPages'
import type { Attachment } from '@/lib/api/types'
import type { BrowserAnnotation } from '@/lib/messageContext'

export type PreviewTarget = { displayUrl: string; sourceUrl: string; title?: string; favicon?: string }
export type BrowserPresentation = {
  onClose?: () => void
  onShowTab?: (id: string) => void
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
  popup?: BrowserPopup & { id: number; owner: string }
  presentation?: BrowserPresentation
}

const EMPTY_TARGET: PreviewTarget = { displayUrl: '', sourceUrl: '' }

export class BrowserSessions {
  private sessions: BrowserSession[] = []
  private listeners = new Set<() => void>()
  private viewers = new Map<string, (id: string) => void | Promise<void>>()
  private pendingReveals = new Set<string>()

  constructor(private readonly pages?: BrowserPageAPI) {}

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

  // Route page actions to their conversation even when a different chat is visible.
  pageEvent(owner: string, event: BrowserPageEvent) {
    const source = this.sessions.find((entry) => entry.id === owner)
    if (!source?.ownerId) return
    if (event.type === 'tab') {
      this.revealFrom(source, this.openTab(source.ownerId, event.url))
      return
    }
    if (event.type === 'passkey') {
      const active = this.sessions.find((entry) => entry.popup?.owner === owner && entry.presentation)
      active?.presentation?.onShowTab?.(owner)
      return
    }
    const id = `popup:${event.id}`
    const existing = this.sessions.find((entry) => entry.id === id)
    if (!event.popup) {
      if (existing) this.remove(existing)
      return
    }
    const target = { displayUrl: event.popup.origin, sourceUrl: '' }
    this.update(id, { ownerId: source.ownerId, target, popup: { ...event.popup, id: event.id, owner } })
    if (!existing) this.revealFrom(source, id)
  }

  private revealFrom(source: BrowserSession, id: string) {
    if (source.presentation?.onShowTab) source.presentation.onShowTab(id)
    else this.show(id)
  }

  openTab(ownerId: string, url = ''): string {
    const existing = url && this.sessions.find((entry) => entry.ownerId === ownerId && !entry.popup && entry.target.displayUrl === url)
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
    this.replace(current
      ? this.sessions.map((session) => session === current ? next : session)
      : [...this.sessions, next])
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
    const entry = this.sessions.find((session) => session.id === id)
    if (!entry) return
    if (entry.popup) this.pages?.command(entry.popup.id, 'close')
    this.remove(entry)
  }

  private remove(entry: BrowserSession) {
    const { id, popup, presentation } = entry
    if (popup && presentation?.onShowTab) {
      const opener = popup.openerId ? `popup:${popup.openerId}` : popup.owner
      if (this.sessions.some((tab) => tab.id === opener)) presentation.onShowTab(opener)
    }
    // Closing a webview also destroys its native children. Publish one snapshot.
    const remaining: BrowserSession[] = []
    for (const tab of this.sessions) {
      if (tab.id !== id && tab.popup?.owner !== id) {
        remaining.push(tab)
        continue
      }
      this.pendingReveals.delete(tab.id)
      if (!tab.ownerId || tab.ownerId === tab.id) {
        remaining.push({ id: tab.id, target: EMPTY_TARGET, generation: (tab.generation ?? 0) + 1 })
      }
    }
    this.replace(remaining)
  }

  private replace(sessions: BrowserSession[]) {
    this.sessions = sessions
    this.listeners.forEach((listener) => listener())
  }

  private ownerOf(id: string): string {
    return this.sessions.find((session) => session.id === id)?.ownerId ?? id
  }

  clear(): void {
    this.viewers.clear()
    this.pendingReveals.clear()
    this.replace([])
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

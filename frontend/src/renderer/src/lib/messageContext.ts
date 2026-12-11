export interface BrowserAnnotation {
  url?: string
  frame?: string
  target?: string
  selector?: string
  path?: string
  node_position?: { x?: number; y?: number }
  viewport?: { width?: number; height?: number }
  requested_changes?: string
  comment?: string
  screenshot_attachment_id?: string
}

export interface ContextAttachment {
  id: string
  name?: string
  uri?: string
  mime_type?: string
  size?: number
}

// The earlier message a reply answers, in the one shape it keeps from the
// composer to the saved message: `id` is the key its element carries in the
// transcript, `text` an excerpt of it.
export interface ReplyTarget {
  id: string
  role: 'user' | 'assistant'
  text: string
}

export type ComposerContext =
  | ({ type: 'reply' } & ReplyTarget)
  | {
      id: string
      type: 'selection'
      text: string
      comment?: string
    }
  | {
      id: string
      type: 'browser_annotation'
      browser_annotation: BrowserAnnotation
      screenshotAttachment?: ContextAttachment
    }
  | {
      // The active canvas page, optionally with a selected item; never stored
      // in a draft.
      id: string
      type: 'canvas'
      page: string
      node?: string
      label: string
    }
  | {
      // What an MCP App's view reports of its state; never stored in a draft.
      id: string
      type: 'app'
      tool: string
      text: string
    }

export type MessageContextInput =
  | { type: 'voice'; id: string; request_id: string; text: string }
  | ({ type: 'reply' } & ReplyTarget)
  | { type: 'selection'; text: string; comment?: string }
  | { type: 'browser_annotation'; browser_annotation: BrowserAnnotation }
  | { type: 'canvas'; page: string; id?: string; text: string }
  | { type: 'app'; id: string; text: string }

export function hasMessageContextContent(contexts: MessageContextInput[]): boolean {
  return contexts.some((context) => {
    switch (context.type) {
      case 'selection':
      case 'browser_annotation':
        return true
      case 'voice':
        return Boolean(context.text)
      case 'canvas':
        return Boolean(context.id)
      default:
        return false
    }
  })
}

export function contextInputs(contexts: ComposerContext[] = []): MessageContextInput[] {
  return contexts.flatMap<MessageContextInput>((context) => {
    if (context.type === 'reply') return [context]
    if (context.type === 'selection') {
      const text = context.text.trim()
      if (!text) return []
      return [{ type: 'selection' as const, text, comment: context.comment?.trim() || undefined }]
    }
    if (context.type === 'canvas') return [{ type: 'canvas' as const, page: context.page, id: context.node, text: context.label }]
    if (context.type === 'app') return [{ type: 'app' as const, id: context.tool, text: context.text }]
    const annotation = normalizeBrowserAnnotation(context.browser_annotation)
    if (!annotation) return []
    const screenshotAttachmentID = context.screenshotAttachment?.id ?? annotation.screenshot_attachment_id
    return [
      {
        type: 'browser_annotation' as const,
        browser_annotation: {
          ...annotation,
          ...(screenshotAttachmentID ? { screenshot_attachment_id: screenshotAttachmentID } : {}),
        },
      },
    ]
  })
}

export function contextAttachments(contexts: ComposerContext[] = []): (ContextAttachment & { name: string })[] {
  return contexts.flatMap((context) => {
    if (context.type !== 'browser_annotation') return []
    const annotation = normalizeBrowserAnnotation(context.browser_annotation)
    if (!annotation) return []
    const id = context.screenshotAttachment?.id ?? annotation.screenshot_attachment_id
    return id ? [{ ...context.screenshotAttachment, id, name: context.screenshotAttachment?.name ?? 'annotation screenshot' }] : []
  })
}

export function contextLabel(context: ComposerContext): string {
  if (context.type === 'canvas') return context.label
  if (context.type === 'app') return context.tool
  if (context.type === 'reply') return 'Reply'
  if (context.type !== 'selection') return 'Annotation'
  return context.comment?.trim() ? 'Comment' : 'Quote'
}

export function contextPreviewText(context: ComposerContext): string {
  if (context.type === 'selection') {
    return [context.text, context.comment?.trim()].filter(Boolean).join('\n\n')
  }
  if (context.type === 'canvas') return context.label
  if (context.type === 'app' || context.type === 'reply') return context.text
  const annotation = context.browser_annotation
  return [annotation.target, annotation.comment || annotation.requested_changes].filter(Boolean).join('\n\n')
}

export function browserAnnotationFromJSON(raw?: string): BrowserAnnotation | null {
  if (!raw) return null
  try {
    return browserAnnotationFromUnknown(JSON.parse(raw))
  } catch {
    return null
  }
}

export function browserAnnotationFromUnknown(value: unknown): BrowserAnnotation | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const annotation: BrowserAnnotation = {
    url: stringField(raw.url),
    frame: stringField(raw.frame),
    target: stringField(raw.target),
    selector: stringField(raw.selector),
    path: stringField(raw.path),
    requested_changes: stringField(raw.requested_changes),
    comment: stringField(raw.comment),
    screenshot_attachment_id: stringField(raw.screenshot_attachment_id),
  }
  const nodePosition = pointField(raw.node_position)
  if (nodePosition) annotation.node_position = nodePosition
  const viewport = viewportField(raw.viewport)
  if (viewport) annotation.viewport = viewport
  return normalizeBrowserAnnotation(annotation)
}

export function normalizeBrowserAnnotation(annotation: BrowserAnnotation | null | undefined): BrowserAnnotation | null {
  if (!annotation) return null
  const normalized: BrowserAnnotation = {
    url: stringField(annotation.url),
    frame: stringField(annotation.frame),
    target: stringField(annotation.target),
    selector: stringField(annotation.selector),
    path: stringField(annotation.path),
    requested_changes: stringField(annotation.requested_changes),
    comment: stringField(annotation.comment),
    screenshot_attachment_id: stringField(annotation.screenshot_attachment_id),
  }
  const nodePosition = pointField(annotation.node_position)
  if (nodePosition) normalized.node_position = nodePosition
  const viewport = viewportField(annotation.viewport)
  if (viewport) normalized.viewport = viewport
  return normalized.url || normalized.target || normalized.selector || normalized.comment || normalized.requested_changes
    ? normalized
    : null
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function pointField(value: unknown): { x?: number; y?: number } | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const point = { x: numberField(raw.x), y: numberField(raw.y) }
  return point.x === undefined && point.y === undefined ? undefined : point
}

function viewportField(value: unknown): { width?: number; height?: number } | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const viewport = { width: numberField(raw.width), height: numberField(raw.height) }
  return viewport.width === undefined && viewport.height === undefined ? undefined : viewport
}

function numberField(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

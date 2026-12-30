import type { BundleKind, PendingAppDraft } from '@/lib/api/apps'
import type { PublishedAppRef } from '@/lib/sidePanelTabs'
import type { SessionEvent } from '@/lib/api/types'
import { type DisplayToolCall, isJazTool, isRunningToolStatus } from '@/lib/toolVisibility'

// What create_artifact returned: the saved artifact, or a draft held until the
// user approves its capabilities.
export type AppToolResult = { app: PublishedAppRef & { kind: BundleKind; in_library?: boolean } } | { draft: PendingAppDraft }

export type AppDeliverable = 'saving' | AppToolResult
export type AppCall = Pick<DisplayToolCall, 'tool_name' | 'title' | 'mcp' | 'raw_input' | 'raw_output' | 'status'>

const MAX_EXTRACT_DEPTH = 6

// The last two names still appear in saved transcripts.
const APP_TOOLS = ['create_artifact', 'publish_app', 'prepare_app_draft']

export function isAppToolCall(call: AppCall): boolean {
  const input = asRecord(typeof call.raw_input === 'string' ? parseJsonString(call.raw_input) : call.raw_input)
  const server = call.mcp?.server_id ?? input?.server
  if (server && server !== 'jaztools') return false
  const tool = call.mcp?.tool ?? input?.tool
  const name = call.tool_name || (server && typeof tool === 'string' ? tool : call.title)
  if (isJazTool(name, APP_TOOLS)) return true
  if (!isJazTool(name, ['call_tool'])) return false
  const wrapped = input?.name ?? asRecord(input?.arguments)?.name
  return typeof wrapped === 'string' && isJazTool(wrapped, APP_TOOLS)
}

export function appDeliverable(call: AppCall): AppDeliverable | null {
  if (!isAppToolCall(call)) return null
  if (isRunningToolStatus(call.status)) return 'saving'
  if (call.status && call.status !== 'completed') return null
  return parseAppToolOutput(call.raw_output)
}

export function completedAppResults(event: SessionEvent, threadId: string) {
  if (event.session_id !== threadId) return []
  const presentation = event.artifact
  if (event.type === 'artifact' && presentation?.kind === 'app' && presentation.presented) {
    return [{ id: `artifact:${event.seq ?? presentation.app.id}`, result: { app: presentation.app } }]
  }
  if (event.type !== 'acp_tool' || event.acp?.id !== threadId) return []
  return (event.acp.tool_calls ?? []).flatMap((call) => {
    if (!call.id || call.status !== 'completed') return []
    const result = appDeliverable(call)
    return result && result !== 'saving' ? [{ id: call.id, result }] : []
  })
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function parseJsonString(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function extractCandidate(raw: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > MAX_EXTRACT_DEPTH || raw == null) return null
  if (typeof raw === 'string') {
    const parsed = parseJsonString(raw)
    return parsed ? extractCandidate(parsed, depth + 1) : null
  }
  const obj = asRecord(raw)
  if (!obj) return null
  if (obj.isError === true || (obj.error != null && obj.error !== '' && obj.error !== false)) {
    return null
  }

  if (typeof obj.app_id === 'string' || (typeof obj.draft_id === 'string' && typeof obj.bundle_sha256 === 'string')) {
    return obj
  }
  for (const key of ['draft', 'structuredContent', 'result'] as const) {
    if (obj[key] != null) {
      const nested = extractCandidate(obj[key], depth + 1)
      if (nested) return nested
    }
  }
  if (Array.isArray(obj.content)) {
    for (const part of obj.content) {
      const rec = asRecord(part)
      if (rec && typeof rec.text === 'string') {
        const nested = extractCandidate(rec.text, depth + 1)
        if (nested) return nested
      }
    }
  }
  return null
}

export function isAppDraftExpired(expiresAt?: string, nowMs = Date.now()): boolean {
  if (!expiresAt) return false
  const parsed = Date.parse(expiresAt)
  return Number.isFinite(parsed) && parsed <= nowMs
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []

export function parseAppToolOutput(rawOutput: unknown): AppToolResult | null {
  const c = extractCandidate(rawOutput)
  if (!c) return null
  const title = typeof c.title === 'string' && c.title.trim() ? c.title.trim() : 'Untitled artifact'
  const kind: BundleKind = c.kind === 'document' ? 'document' : 'artifact'
  if (typeof c.app_id === 'string') {
    if (!c.app_id) return null
    const library = typeof c.in_library === 'boolean' ? { in_library: c.in_library } : {}
    return { app: { id: c.app_id, title, kind, ...library } }
  }
  if (typeof c.draft_id !== 'string' || !c.draft_id || typeof c.bundle_sha256 !== 'string' || !c.bundle_sha256) return null
  return {
    draft: {
      draft_id: c.draft_id,
      bundle_sha256: c.bundle_sha256,
      target_app_id: typeof c.target_app_id === 'string' && c.target_app_id ? c.target_app_id : undefined,
      title,
      kind,
      capabilities: strings(c.capabilities),
      allowed_tools: strings(c.allowed_tools),
      expires_at: typeof c.expires_at === 'string' ? c.expires_at : '',
    },
  }
}

export function savedArtifact(call: AppCall) {
  const result = appDeliverable(call)
  return result && result !== 'saving' && 'app' in result ? result.app : null
}

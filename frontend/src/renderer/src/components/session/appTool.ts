import type { QueryClient } from '@tanstack/react-query'
import type { SessionEvent } from '@/lib/api/types'
import type { BundleKind, PendingAppDraft } from '@/lib/api/apps'
import { keys } from '@/lib/query/keys'
import type { PublishedAppRef } from '@/lib/sidePanelTabs'
import { isRunningToolStatus, type DisplayToolCall } from './toolPresentation'
import { isJazTool } from './toolVisibility'

// What create_artifact returned: the saved artifact, or a draft held until the
// user approves its capabilities.
export type AppToolResult = { app: PublishedAppRef & { kind: BundleKind } } | { draft: PendingAppDraft }

const MAX_EXTRACT_DEPTH = 6

// The last two names still appear in saved transcripts.
const APP_TOOLS = ['create_artifact', 'publish_app', 'prepare_app_draft']

export function isAppToolCall(call: Pick<DisplayToolCall, 'tool_name' | 'title' | 'raw_input'>): boolean {
  const name = call.tool_name || call.title
  if (isJazTool(name, APP_TOOLS)) return true
  if (!isJazTool(name, ['call_tool'])) return false
  const input = typeof call.raw_input === 'string' ? parseJsonString(call.raw_input) : call.raw_input
  const wrapped = asRecord(input)?.name
  return typeof wrapped === 'string' && isJazTool(wrapped, APP_TOOLS)
}

export function showsAppCard(call: DisplayToolCall): boolean {
  if (!isAppToolCall(call)) return false
  if (isRunningToolStatus(call.status)) return true
  return (!call.status || call.status === 'completed') && parseAppToolOutput(call.raw_output) !== null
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
    return c.app_id ? { app: { id: c.app_id, title, kind } } : null
  }
  if (!c.draft_id || !c.bundle_sha256) return null
  return {
    draft: {
      draft_id: c.draft_id as string,
      bundle_sha256: c.bundle_sha256 as string,
      target_app_id: typeof c.target_app_id === 'string' && c.target_app_id ? c.target_app_id : undefined,
      title,
      kind,
      capabilities: strings(c.capabilities),
      allowed_tools: strings(c.allowed_tools),
      expires_at: typeof c.expires_at === 'string' ? c.expires_at : '',
    },
  }
}

// The artifact a create_artifact call saved, or null for a draft, a failure or another tool.
export function savedArtifact(call: Pick<DisplayToolCall, 'tool_name' | 'title' | 'raw_input' | 'raw_output' | 'status'>): (PublishedAppRef & { kind: BundleKind }) | null {
  if (call.status && call.status !== 'completed') return null
  const result = isAppToolCall(call) ? parseAppToolOutput(call.raw_output) : null
  return result && 'app' in result ? result.app : null
}

// Remember replayed completions too. A provider can repeat a result in a later update.
export function liveArtifacts(threadId: string, client: QueryClient) {
  const seen = new Set<string>()
  return (event: SessionEvent, live: boolean) => {
    if (event.type !== 'acp_tool' || event.session_id !== threadId || event.acp?.id !== threadId) return []
    const apps = (event.acp.tool_calls ?? []).flatMap((call) => {
      if (!call.id || seen.has(call.id) || call.status !== 'completed') return []
      const app = savedArtifact(call)
      if (!app) return []
      seen.add(call.id)
      return [app]
    })
    if (apps.length) void client.invalidateQueries({ queryKey: keys.appsRoot })
    return live ? apps : []
  }
}

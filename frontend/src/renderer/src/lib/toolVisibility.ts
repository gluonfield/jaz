import type { ACPToolCall } from '@/lib/api/types'

export type DisplayToolCall = Omit<ACPToolCall, 'raw_input'> & { raw_input?: unknown }

const prefixes = /^(?:MCP Tool |jaztools: |mcp_jaztools_|mcp__jaztools__|(?:mcp\.)?jaztools\.)/

export function isRunningToolStatus(status?: string): boolean {
  return ['pending', 'in_progress', 'in-progress', 'running'].includes(status?.trim().toLowerCase() ?? '')
}

export const isJazTool = (name: string | undefined, tools: string[]) =>
  !!name && tools.includes(name.replace(prefixes, ''))

// Older transcripts keep the names used before each rename.
export const isWidgetToolName = (name?: string) =>
  isJazTool(name, ['show_widget', 'show_artifact', 'visualise_show_widget', 'visualize_show_widget', 'visualize:show_widget'])

export const isHiddenToolName = (name?: string) =>
  isJazTool(name, ['widget_guide', 'artifact_guide', 'visualise_read_me', 'visualize_read_me', 'visualize:read_me'])

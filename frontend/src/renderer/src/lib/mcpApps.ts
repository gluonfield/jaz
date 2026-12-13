import { CallToolResultSchema } from '@modelcontextprotocol/core'
import type { MCPAppEvent, MCPEntrypoint, MCPInvocation } from '@/lib/api/types'

// Jaz marks every view it displays presented. Events without the mark predate
// that: those of an entrypoint's tool were shown, and the lookups stay hidden.
export function isPresentedApp(app: MCPAppEvent, entrypoints: MCPEntrypoint[]): boolean {
  return app.presented === true || entrypoints.some((point) => point.server_id === app.server_id && point.tool === app.tool)
}

export function readMCPAppResult(value: unknown) {
  return CallToolResultSchema.safeParse(value).data
}

export function mcpLabel(mcp: MCPInvocation): string {
  const name = mcp.plugin_name
  const tool = mcp.title && mcp.title !== mcp.tool ? mcp.title :
    mcp.tool.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase())
  if (!name || tool.toLowerCase().includes(name.toLowerCase())) return tool
  return `${name} ${tool}`
}

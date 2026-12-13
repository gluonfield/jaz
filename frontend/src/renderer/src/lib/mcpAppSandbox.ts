import type { Transport } from '@modelcontextprotocol/client'
import { JSONRPCMessageSchema } from '@modelcontextprotocol/core'
import { MCP_WIDGET_SCHEME } from '@shared/localBackend'
import { clientRuntime } from '@/lib/clientRuntime'

function sandboxOrigin(domain?: string): string {
  const nonce = crypto.randomUUID().replaceAll('-', '')
  if (clientRuntime.kind === 'electron') return `${MCP_WIDGET_SCHEME}://${nonce}`
  if (!domain || !/^([a-z0-9-]+\.)+[a-z0-9-]+$/.test(domain) || location.hostname === domain || location.hostname.endsWith(`.${domain}`)) {
    throw new Error('Invalid widget domain')
  }
  return `https://mcp-${nonce}.${domain}`
}

// Pin both directions of the bridge to this mount, including after iframe navigation.
export function mcpAppSandbox(iframe: HTMLIFrameElement, html: string, domain?: string): Transport {
  const origin = sandboxOrigin(domain)
  const target = iframe.contentWindow!
  let mounted = false
  const receive = (event: MessageEvent) => {
    if (event.source !== target || event.origin !== origin) return
    if (!mounted) {
      if (event.data?.type !== 'jaz:sandbox-ready') return
      mounted = true
      target.postMessage({ documentHTML: html }, origin)
      return
    }
    const message = JSONRPCMessageSchema.safeParse(event.data)
    if (message.success) transport.onmessage?.(message.data)
  }
  const transport: Transport = {
    async start() {
      window.addEventListener('message', receive)
      iframe.src = `${origin}/mcp-sandbox`
    },
    async send(message) {
      target.postMessage(message, origin)
    },
    async close() {
      window.removeEventListener('message', receive)
      transport.onclose?.()
    },
  }
  return transport
}

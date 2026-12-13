import type { Transport } from '@modelcontextprotocol/client'
import { JSONRPCMessageSchema } from '@modelcontextprotocol/core'
import { MCP_WIDGET_SCHEME } from '@shared/localBackend'
import { clientRuntime } from '@/lib/clientRuntime'

function sandboxOrigin(url?: string): string {
  const nonce = crypto.randomUUID().replaceAll('-', '')
  if (clientRuntime.kind === 'electron') return `${MCP_WIDGET_SCHEME}://${nonce}`
  if (!url) throw new Error('No widget domain configured')
  const base = new URL(url)
  if (base.protocol !== 'https:' || !/^mcp-[a-f0-9]{32}\./.test(base.hostname) || base.hostname === location.hostname) {
    throw new Error('Invalid widget domain')
  }
  base.hostname = base.hostname.replace(/^mcp-[^.]+/, `mcp-${nonce}`)
  return base.origin
}

// Pin both directions of the bridge to this mount, including after iframe navigation.
export function mcpAppSandbox(iframe: HTMLIFrameElement, html: string, url?: string): Transport {
  const origin = sandboxOrigin(url)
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

import { apiWebSocket } from '@/lib/api/client'
import type { BrowserCommand } from '@shared/browserControl'

type Execute = (request: BrowserCommand, emit: (message: unknown) => void) => unknown

export function openBrowserSocket(path: string, execute: Execute): WebSocket {
  const socket = apiWebSocket(path)
  const send = (message: unknown) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
  }
  socket.onmessage = async (event) => {
    if (socket.readyState !== WebSocket.OPEN) return
    let request: BrowserCommand & { id: number }
    try {
      request = JSON.parse(event.data)
    } catch {
      socket.close()
      return
    }
    try {
      const result = await execute(request, send)
      send({ id: request.id, result })
    } catch (error) {
      send({ id: request.id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } })
    }
  }
  return socket
}

export function connectBrowser(path: string, execute: Execute, cancel: () => void = () => {}): () => void {
  let socket: WebSocket
  let retry: ReturnType<typeof setTimeout>
  const connect = () => {
    socket = openBrowserSocket(path, execute)
    socket.onclose = () => {
      cancel()
      retry = setTimeout(connect, 2000)
    }
  }
  connect()
  return () => {
    clearTimeout(retry)
    socket.onclose = null
    socket.close()
    cancel()
  }
}

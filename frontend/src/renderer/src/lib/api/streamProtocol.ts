import { readAPIResponse } from './response'
import type { ToolCallJSON } from './types'

export interface AgentStreamEvent {
  type: 'accepted' | 'delta' | 'reasoning' | 'tool_call' | 'tool_result' | 'error' | 'done' | (string & {})
  transcript_omitted?: boolean
  delta?: string
  reasoning?: string
  tool_call?: ToolCallJSON
  tool_name?: string
  result?: string
  error?: string
  at?: string
}

export async function readSessionMessageStream(
  response: Promise<Response>,
  onEvent: (event: AgentStreamEvent) => void,
): Promise<void> {
  let acknowledged = false
  const res = await response
  if (!res.ok) await readAPIResponse(res)
  if (!res.body) throw new Error('Message acknowledgement was not received.')

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const handleFrame = (frame: string) => {
    for (const line of frame.split('\n')) {
      if (!line.startsWith('data: ')) continue
      let event: AgentStreamEvent
      try {
        event = JSON.parse(line.slice(6)) as AgentStreamEvent
      } catch {
        continue
      }
      if (event.type === 'accepted') acknowledged = true
      onEvent(event)
      if (event.type === 'error') {
        throw new Error(event.error || 'Something went wrong.')
      }
    }
  }

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let sep = buffer.indexOf('\n\n')
      while (sep !== -1) {
        handleFrame(buffer.slice(0, sep))
        buffer = buffer.slice(sep + 2)
        sep = buffer.indexOf('\n\n')
      }
    }
    if (buffer.trim()) handleFrame(buffer)
    if (!acknowledged) throw new Error('Message acknowledgement was not received.')
  } finally {
    reader.releaseLock()
  }
}

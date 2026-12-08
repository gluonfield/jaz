import type { SwarmMessage } from '@/lib/api/canonicalThreadTypes'

export function swarmFeed(latest: SwarmMessage[], history: SwarmMessage[]) {
  const bySeq = new Map(history.map((message) => [message.seq, message]))
  for (const message of latest) bySeq.set(message.seq, message)
  const messages = [...bySeq.values()].sort((a, b) => b.seq - a.seq)
  const gap = messages.find((message, index) => message.seq > 1 && messages[index + 1]?.seq !== message.seq - 1)
  return { messages, before: gap?.seq }
}

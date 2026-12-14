import type { ChatEntry } from '@/lib/bots'

type UserEntry = Extract<ChatEntry, { kind: 'user' }>

export type GroupPost = { after: number; entry: UserEntry }
export type GroupPosts = { pending: GroupPost[]; saved: Map<string, string> }

// The room links mentions and returns no receipt. Match only later posts with the same files.
function words(text: string) {
  return text.trim().replace(/\]\(bot:[^)]*\)/g, ']')
}

function matches(post: GroupPost, entry: UserEntry) {
  const files = post.entry.attachments ?? []
  return (entry.eventSeq ?? 0) > post.after &&
    words(entry.text) === words(post.entry.text) &&
    (entry.attachments?.length ?? 0) === files.length &&
    files.every((file, i) => file.id === entry.attachments?.[i].id)
}

export function groupLog(entries: ChatEntry[], posts: GroupPosts) {
  if (!posts.pending.length && !posts.saved.size) return { entries, posts }
  let next = posts
  const rows = entries.map((entry) => {
    if (entry.kind !== 'user' || !entry.seq) return entry
    let key = next.saved.get(entry.key)
    if (!key) {
      const index = next.pending.findIndex((post) => matches(post, entry))
      if (index < 0) return entry
      if (next === posts) next = { pending: posts.pending.slice(), saved: new Map(posts.saved) }
      const [post] = next.pending.splice(index, 1)
      key = post.entry.key
      next.saved.set(entry.key, key)
    }
    return { ...entry, key, localId: key }
  })
  for (const { entry } of next.pending) rows.push({ ...entry, localId: entry.key })
  return { entries: rows, posts: next }
}

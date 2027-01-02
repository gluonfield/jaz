import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useRef, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ChatLog } from '@/components/bots/ChatLog'
import { UserBubble } from '@/components/session/Bubble'
import { ComposerCard } from '@/components/session/Composer'
import { ToastProvider } from '@/components/ui/toast'
import type { Attachment } from '@/lib/api/types'
import { FileReaderLinkProvider } from '@/lib/fileLinks'
import type { FileReference } from '@shared/fileReader'

// Documents attached in a local thread, a Cloud thread, a bot's chat and a
// thread's composer, each surface opening files in its own reader.
const opened: string[] = []
const open = (surface: string) => (file: FileReference) => {
  opened.push(`${surface}:${file.path}`)
}
const saved = (session: string, id: string, name: string): Attachment => ({
  id,
  name,
  server_path: `/srv/jaz/.jaz-attachments/${session}/${id}-${name}`,
})
const LONG_NAME = 'JYSK_AI_Programme_Proposed_Adoption_Plan_for_2027_final.pdf'
const thread = [
  saved('thread-1', 'a1', LONG_NAME),
  saved('thread-1', 'a2', 'Board deck.pptx'),
  saved('thread-1', 'a3', 'Forecast.xlsx'),
  saved('thread-1', 'a4', 'Legacy.xls'),
  saved('thread-1', 'a5', 'export.csv'),
  saved('thread-1', 'a6', 'Contract.docx'),
  saved('thread-1', 'a7', 'NOTES.md'),
  saved('thread-1', 'a8', 'archive.zip'),
  saved('thread-1', 'a9', 'Track.mp3'),
]
const cloud = [
  { id: 'c1', name: 'Q4 plan.xlsx', uri: '/v1/runs/run_cloud-1/files/uploads/Q4%20plan.xlsx' },
  { id: 'c2', name: 'Elsewhere.pdf', uri: '/v1/runs/run_other/files/Elsewhere.pdf' },
]

let uploads = 0
async function upload(file: File): Promise<Attachment> {
  if (file.name === 'Slow.pdf') return new Promise(() => {})
  if (file.name === 'Broken.docx') throw new Error('Disk full')
  uploads += 1
  return { ...saved('thread-1', `up${uploads}`, file.name), mime_type: file.type, size: file.size }
}

function BotChatLog() {
  const scrollRef = useRef<HTMLDivElement>(null)
  return (
    <div ref={scrollRef}>
      <ChatLog
        entries={[{ kind: 'user', key: 'u1', at: '2026-12-16T12:00:00Z', text: '', attachments: [saved('bot-1', 'b1', 'Brief.docx')], attachmentSessionId: 'bot-1' }]}
        bots={[]}
        named={false}
        working={[]}
        scrollRef={scrollRef}
        paging={{ hasEarlier: false, loading: false, loadEarlier: async () => false }}
      />
    </div>
  )
}

function Surface({ id, children }: { id: string; children: ReactNode }) {
  return <section id={id} className="flex flex-col p-4">{children}</section>
}

createRoot(document.body).render(
  <QueryClientProvider client={new QueryClient()}>
    <ToastProvider>
      <main className="mx-auto w-[640px] bg-bg text-ink">
        <Surface id="thread">
          <FileReaderLinkProvider sessionId="thread-1" onOpen={open('thread')}>
            <UserBubble text="" attachments={thread} attachmentSessionId="thread-1" />
          </FileReaderLinkProvider>
        </Surface>
        <Surface id="cloud">
          <FileReaderLinkProvider sessionId="cloud-1" cloudRunId="run_cloud-1" onOpen={open('cloud')}>
            <UserBubble text="" attachments={cloud} attachmentSessionId="cloud-1" />
          </FileReaderLinkProvider>
        </Surface>
        <Surface id="bot">
          <FileReaderLinkProvider sessionId="bot-1" onOpen={open('bot')}>
            <BotChatLog />
          </FileReaderLinkProvider>
        </Surface>
        <Surface id="composer">
          <FileReaderLinkProvider sessionId="thread-1" onOpen={open('composer')}>
            <ComposerCard streaming={false} draftStorageKey="cards" draftStorage="local" onSend={async () => {}} onUploadAttachment={upload} />
          </FileReaderLinkProvider>
        </Surface>
      </main>
    </ToastProvider>
  </QueryClientProvider>,
)

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

function nameLabel(surface: string, name: string) {
  return [...document.querySelectorAll<HTMLElement>(`#${surface} span`)].find((span) => !span.children.length && span.textContent === name)
}

// What a person sees of one attached file: the type under its name, whether it
// opens, and the colour of its icon.
function card(surface: string, name: string) {
  const label = nameLabel(surface, name)
  if (!label) return null
  const button = label.closest('button')
  const icon = label.parentElement?.previousElementSibling
  return {
    type: label.nextElementSibling?.textContent ?? null,
    opens: button?.getAttribute('aria-label') === `Open ${name}`,
    icon: icon instanceof SVGElement ? getComputedStyle(icon).color : null,
  }
}

Object.assign(window, {
  async attach() {
    const input = document.querySelector<HTMLInputElement>('#composer input[type=file]')!
    const files = new DataTransfer()
    for (const name of ['Plan.pdf', 'Slow.pdf', 'Broken.docx', 'Budget.csv']) files.items.add(new File(['x'], name))
    input.files = files.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
    for (let i = 0; i < 10; i++) await frame()
  },
  cards() {
    return {
      thread: Object.fromEntries(thread.map(({ name }) => [name, card('thread', name)])),
      cloud: Object.fromEntries(cloud.map(({ name }) => [name, card('cloud', name)])),
      bot: { 'Brief.docx': card('bot', 'Brief.docx') },
      composer: Object.fromEntries(['Plan.pdf', 'Slow.pdf', 'Broken.docx', 'Budget.csv'].map((name) => [name, card('composer', name)])),
    }
  },
  // The long name's card as laid out: its size, its corners and border, and
  // whether the name is cut short with an ellipsis rather than overflowing.
  layout() {
    const label = nameLabel('thread', LONG_NAME)
    const box = label?.closest('button')
    if (!label || !box) return null
    const style = getComputedStyle(box)
    return {
      width: box.getBoundingClientRect().width,
      radius: parseFloat(style.borderTopLeftRadius),
      border: style.borderTopWidth,
      ellipsis: getComputedStyle(label).textOverflow === 'ellipsis' && label.scrollWidth > label.clientWidth,
      contained: label.getBoundingClientRect().right <= box.getBoundingClientRect().right,
    }
  },
  // The centre of a file's card, or of its remove button, brought into view.
  point(surface: string, name: string, part: 'card' | 'remove' = 'card') {
    const target = part === 'card' ? nameLabel(surface, name)?.closest('button') : document.querySelector(`#${surface} [aria-label="Remove ${name}"]`)
    if (!target) return null
    target.scrollIntoView({ block: 'center' })
    const { left, top, width, height } = target.getBoundingClientRect()
    return { x: Math.round(left + width / 2), y: Math.round(top + height / 2) }
  },
  opened: () => opened.splice(0),
  frame,
})

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ComposerCard } from '@/components/session/Composer'
import { FileDropScope, installFileDropGuard, useFileDropTarget } from '@/components/ui/FileDrop'
import { ToastProvider } from '@/components/ui/toast'
import { frame, until } from './frames'

// A chat with the real composer at its foot and a file uploader nested in it
// as a region of its own, a sidebar outside every region, and a canvas chat
// whose composer takes no files.
installFileDropGuard()

const uploaded: string[] = []

function Uploader() {
  const { overlay } = useFileDropTarget({ onUpload: (entries) => uploaded.push(...entries.map(({ path }) => path)) })
  return (
    <>
      <p id="upload-row">Project files</p>
      {overlay}
    </>
  )
}

createRoot(document.body).render(
  <QueryClientProvider client={new QueryClient()}>
    <ToastProvider>
      <div className="flex h-screen">
        <aside id="sidebar" className="w-40 shrink-0">Sidebar</aside>
        <FileDropScope id="chat" className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto">
            <p id="first" className="p-4">First message</p>
            <p id="second" className="p-4">Second message</p>
          </div>
          <FileDropScope id="uploads" className="h-20 shrink-0">
            <Uploader />
          </FileDropScope>
          <ComposerCard streaming={false} draftStorageKey="chat" draftStorage="local" onSend={async () => {}} />
        </FileDropScope>
        <FileDropScope id="canvas" className="w-56 shrink-0">
          <ComposerCard streaming={false} draftStorageKey="canvas" draftStorage="local" attachable={false} onSend={async () => {}} />
        </FileDropScope>
      </div>
    </ToastProvider>
  </QueryClientProvider>,
)

const element = (selector: string) => document.querySelector<HTMLElement>(selector)!
const files = new DataTransfer()
files.items.add(new File(['notes'], 'notes.txt', { type: 'text/plain' }))
// A DataTransfer made by script ignores dropEffect; keep what the page sets.
let effect = 'none'
Object.defineProperty(files, 'dropEffect', { get: () => effect, set: (value: string) => { effect = value } })

// A file dragged over the middle of `target`; the effect is what the window
// shows under the pointer.
function drag(type: string, target: HTMLElement, relatedTarget: HTMLElement | null = null) {
  const { left, top, width, height } = target.getBoundingClientRect()
  target.dispatchEvent(new DragEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: left + width / 2,
    clientY: top + height / 2,
    dataTransfer: files,
    relatedTarget,
  }))
  return files.dropEffect
}

// As Chromium moves a drag onto a new element: dragenter there and dragleave
// where it was in one task, and dragover only from the next update on.
async function move(from: HTMLElement | null, to: HTMLElement) {
  drag('dragenter', to, from)
  if (from) drag('dragleave', from, to)
  await frame()
  return drag('dragover', to)
}

function overlay(scope: string) {
  return element(scope).querySelector(':scope > .z-file-drop')
}

function fullyLit(scope: string) {
  const node = overlay(scope)
  return node && getComputedStyle(node).opacity === '1' && !node.getAnimations().length
}

const litUp = (scope: string) => until(`${scope} did not light up`, () => fullyLit(scope))
const cleared = (scope: string) => until(`${scope} stayed lit`, () => !overlay(scope))

// The regions lit up, each as 'whole' when its overlay covers all of it.
function lit() {
  return Object.fromEntries(['#chat', '#uploads', '#canvas'].flatMap((scope) => {
    const shown = overlay(scope)
    if (!shown) return []
    const a = shown.getBoundingClientRect()
    const b = element(scope).getBoundingClientRect()
    return [[scope, a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height ? 'whole' : 'part']]
  }))
}

// The lowest opacity the chat's overlay shows, frame by frame, while the drag
// crosses from one element into another and keeps moving there.
async function crossing(from: HTMLElement, to: HTMLElement) {
  drag('dragenter', to, from)
  drag('dragleave', from, to)
  let lowest = 1
  for (let index = 0; index < 12; index += 1) {
    await frame()
    const node = overlay('#chat')
    if (!node) return 0
    lowest = Math.min(lowest, Number(getComputedStyle(node).opacity))
    drag('dragover', to)
  }
  return lowest
}

async function scenario() {
  const textarea = await until('chat composer did not mount', () => element('#chat textarea'))
  const canvas = await until('canvas composer did not mount', () => element('#canvas textarea'))
  const effects: Record<string, string> = {}
  effects.sidebar = await move(null, element('#sidebar'))
  effects.message = await move(element('#sidebar'), element('#second'))
  await litUp('#chat')
  const overMessage = lit()
  const crossingMessages = await crossing(element('#second'), element('#first'))
  const crossingIntoComposer = await crossing(element('#first'), textarea)
  effects.nested = await move(textarea, element('#upload-row'))
  await Promise.all([cleared('#chat'), litUp('#uploads')])
  const overNested = lit()
  effects.outside = await move(element('#upload-row'), element('#sidebar'))
  await cleared('#uploads')
  const overSidebar = lit()
  effects.canvas = await move(element('#sidebar'), canvas)
  await frame()
  const overCanvas = lit()
  await move(canvas, element('#second'))
  await litUp('#chat')
  // The leave itself must start dismissal, before the lost-drag watchdog can help.
  flushSync(() => drag('dragleave', element('#second')))
  await frame()
  if (fullyLit('#chat')) throw new Error('The chat stayed lit on dragleave')
  await cleared('#chat')
  const leftWindow = lit()
  await move(null, element('#first'))
  await litUp('#chat')
  drag('drop', element('#first'))
  await cleared('#chat')
  await until('the dropped file did not attach', () => element('#chat').textContent?.includes('notes.txt'))
  return {
    effects,
    overMessage,
    crossingMessages,
    crossingIntoComposer,
    overNested,
    overSidebar,
    overCanvas,
    leftWindow,
    afterDrop: lit(),
    uploaded,
  }
}

// Whether the label rises into place as the chat lights up.
async function entrance() {
  await move(null, element('#second'))
  const label = await until('the drop label did not appear', () => overlay('#chat')?.lastElementChild)
  const rising = getComputedStyle(label).transform !== 'none'
  drag('dragleave', element('#second'))
  await cleared('#chat')
  return rising
}

Object.assign(window, { scenario, entrance })

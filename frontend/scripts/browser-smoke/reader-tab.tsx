import { useState, type ComponentProps } from 'react'
import { BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import { FileReaderPanel } from '@/components/session/FileReaderPanel'
import { SidePanelTabBody, type TabBody, type TabMenuRows } from '@/components/session/SidePanelState'
import { SidePanelTabs } from '@/components/session/SidePanelTabs'

// A file as the side panel shows it: under its own tab, whose menu carries the
// file's actions and whose close asks the file first.
export function ReaderTab({ onClose, ...reader }: ComponentProps<typeof FileReaderPanel> & { onClose: () => void }) {
  const [held] = useState<{ guard?: () => Promise<boolean>; rows?: TabMenuRows }>({})
  const [body] = useState<TabBody>(() => ({
    guardClose: (guard) => {
      held.guard = guard
      return () => { held.guard = undefined }
    },
    addMenu: (rows) => {
      held.rows = rows
      return () => { held.rows = undefined }
    },
  }))
  const close = async () => {
    if (!held.guard || await held.guard()) onClose()
  }
  return <BrowserWorkspace>
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-[46px] shrink-0 items-center px-2">
        <SidePanelTabs tabs={[{ id: 'file', kind: 'file', file: reader.fileRef }]} activeId="file" onSelect={() => {}} onReorder={() => {}} onClose={() => void close()} onAdd={() => {}} onDuplicate={() => {}} tabMenu={() => held.rows} />
      </div>
      <SidePanelTabBody value={body}>
        <div className="min-h-0 flex-1"><FileReaderPanel {...reader} /></div>
      </SidePanelTabBody>
    </div>
  </BrowserWorkspace>
}

// Right-clicks the reader's tab, as a person opens its menu, and returns the menu.
export async function openTabMenu(host: ParentNode): Promise<Element> {
  const tab = host.querySelector('[data-tab-id="file"]')
  if (!tab) throw new Error('The reader has no tab')
  const box = tab.getBoundingClientRect()
  tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 8, clientY: box.bottom }))
  const deadline = performance.now() + 5000
  const menu = () => document.querySelector('[role="menu"][aria-label="Tab actions"]')
  while (!menu()) {
    if (performance.now() > deadline) throw new Error('The reader tab menu did not open')
    await new Promise(requestAnimationFrame)
  }
  return menu()!
}

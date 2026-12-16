import { useState, type ComponentProps } from 'react'
import { BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import { FileReaderPanel } from '@/components/session/FileReaderPanel'
import { SidePanelTabMenu, type TabMenuRows } from '@/components/session/SidePanelState'
import { SidePanelTabs } from '@/components/session/SidePanelTabs'

// A file as the side panel shows it: under its own tab, whose menu carries the
// file's actions.
export function ReaderTab({ onClose, ...reader }: ComponentProps<typeof FileReaderPanel> & { onClose: () => void }) {
  const [menu] = useState<{ rows?: TabMenuRows }>({})
  return <BrowserWorkspace>
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-[46px] shrink-0 items-center px-2">
        <SidePanelTabs tabs={[{ id: 'file', kind: 'file', file: reader.fileRef }]} activeId="file" onSelect={() => {}} onReorder={() => {}} onClose={onClose} onAdd={() => {}} onDuplicate={() => {}} tabMenu={() => menu.rows} />
      </div>
      <SidePanelTabMenu value={(rows) => {
        menu.rows = rows
        return () => { menu.rows = undefined }
      }}>
        <div className="min-h-0 flex-1"><FileReaderPanel {...reader} /></div>
      </SidePanelTabMenu>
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

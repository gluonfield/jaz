import { MessageSquarePlus, Trash2 } from 'lucide-react'
import { useState, type MouseEvent } from 'react'
import { ContextMenu, MenuRow } from '@/components/ui/Popover'
import { focusFirstRow } from '@/components/ui/ActionMenu'
import type { BrowserAnnotation } from '@/lib/messageContext'
import type { Tree } from './tree'

type Target = { x: number; y: number; title: string; path: string; annotation: BrowserAnnotation }

export type Annotate = (note: BrowserAnnotation, draft?: string) => void

export function useAtlasMenu(tree: Tree, thread: string, topic: string, annotate?: Annotate) {
  const [target, setTarget] = useState<Target>()
  const [editing, setEditing] = useState(false)
  function open(event: MouseEvent) {
    const el = (event.target as Element).closest<HTMLElement>('[data-atlas-node]')
    const node = tree.nodes.get(el?.dataset.atlasNode ?? '')
    if (!node || !annotate) return
    event.preventDefault()
    const path = tree.breadcrumb(node.id)
    const selection = window.getSelection()
    const quote = selection && el?.contains(selection.anchorNode) ? selection.toString().trim() : ''
    setEditing(false)
    setTarget({
      x: event.clientX,
      y: event.clientY,
      title: node.title,
      path,
      annotation: {
        url: `jaz://atlas/thread/${encodeURIComponent(thread)}/topic/${encodeURIComponent(topic)}/${node.id}`,
        target: quote || node.title,
        path: node.file ? `${path} · ${node.file}` : path,
        selector: `[data-atlas-node="${node.id}"]`,
        node_position: { x: Math.round(event.clientX), y: Math.round(event.clientY) },
        viewport: { width: window.innerWidth, height: window.innerHeight },
      },
    })
  }
  function close() {
    setTarget(undefined)
  }
  function attach(comment?: string) {
    if (!target) return
    const draft = comment ? undefined : `Please remove “${target.title}” from Atlas (${target.path}).`
    annotate?.({ ...target.annotation, comment }, draft)
    close()
  }
  const menu = target && (
    <ContextMenu point={target} onClose={close}>
      {editing ? (
        <form
          className="grid w-60 gap-2 p-2"
          onSubmit={(e) => {
            e.preventDefault()
            const text = String(new FormData(e.currentTarget).get('comment')).trim()
            if (text) attach(text)
          }}
        >
          <strong className="truncate text-xs">{target.title}</strong>
          <textarea
            autoFocus
            required
            name="comment"
            aria-label="Comment"
            className="resize-none rounded-lg bg-bg p-2 text-sm"
            placeholder="Add a comment…"
          />
          <button className="justify-self-end px-1 text-xs text-primary">Attach comment</button>
        </form>
      ) : (
        <div role="menu" aria-label={target.title} ref={focusFirstRow}>
          <MenuRow role="menuitem" onClick={() => setEditing(true)}>
            <MessageSquarePlus size={14} />
            Comment
          </MenuRow>
          <MenuRow role="menuitem" onClick={() => attach()}>
            <Trash2 size={14} />
            Delete
          </MenuRow>
        </div>
      )}
    </ContextMenu>
  )
  return { open, menu }
}

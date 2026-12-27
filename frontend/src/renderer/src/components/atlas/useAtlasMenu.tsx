import { MessageSquarePlus, Trash2 } from 'lucide-react'
import { useState, type MouseEvent } from 'react'
import { useComposerDraft } from '@/components/session/useComposerDraft'
import { ContextMenu, MenuRow } from '@/components/ui/Popover'
import { focusFirstRow } from '@/components/ui/ActionMenu'
import type { BrowserAnnotation } from '@/lib/messageContext'
import type { Project } from '@/lib/api/projects'
import type { Tree } from './tree'

type Target = { x: number; y: number; title: string; path: string; annotation: BrowserAnnotation }

export function useAtlasMenu(tree: Tree, project: Project, draftKey: string, onComment?: (note: BrowserAnnotation) => void) {
  const [target, setTarget] = useState<Target>()
  const [editing, setEditing] = useState(false)
  const draft = useComposerDraft({ storageKey: draftKey, storage: 'local' })
  function open(event: MouseEvent) {
    const el = (event.target as Element).closest<HTMLElement>('[data-atlas-node]')
    const node = tree.nodes.get(el?.dataset.atlasNode ?? '')
    if (!node || !onComment) return
    event.preventDefault()
    const path = [project.name, ...tree.path(node.id).map((n) => n.title)].join(' › ')
    const quote = window.getSelection()?.toString().trim()
    setEditing(false)
    setTarget({
      x: event.clientX,
      y: event.clientY,
      title: node.title,
      path,
      annotation: {
        url: `jaz://atlas/${project.id}/${node.id}`,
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
    onComment?.({ ...target.annotation, comment })
    if (!comment) {
      const previous = draft.currentDraft()
      const text = `Please remove “${target.title}” from Atlas (${target.path}). Keep the source files.`
      draft.setDraft({ ...previous, text: [previous.text, text].filter(Boolean).join('\n') })
    }
    close()
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.canvas-chat-card .composer-input')?.focus())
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

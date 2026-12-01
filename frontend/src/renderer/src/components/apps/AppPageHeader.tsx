import { type ReactNode, useMemo } from 'react'
import { clientRuntime } from '@/lib/clientRuntime'
import { useTitlebarActions, useTitlebarSlot } from '@/lib/titlebar'

// What an opened app is called, then what can be done with it. The main
// window carries both on its title row, beside its own back and forward; a
// window of its own shows them as a bar over the app.
export function AppPageHeader({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return clientRuntime.windowKind === 'main'
    ? <TitleRow title={title}>{children}</TitleRow>
    : (
      <header className="flex h-11 shrink-0 items-center gap-1 bg-bg px-2">
        <div className="min-w-0 flex-1 px-1.5 text-[13.5px] font-medium text-ink">{title}</div>
        {children}
      </header>
    )
}

function TitleRow({ title, children }: { title: ReactNode; children?: ReactNode }) {
  // Kept stable: setting the title row re-renders this, and a new node would set it again.
  const heading = useMemo(() => <div className="min-w-0 flex-1 text-[13px] font-medium text-ink-2">{title}</div>, [title])
  useTitlebarSlot(heading)
  useTitlebarActions(children)
  return null
}

import { Link } from '@tanstack/react-router'
import { Folders, Search, SquarePen } from 'lucide-react'
import { NAV_LINK_CLASS, PANEL_ICON_BUTTON_CLASS, SidebarHeader, SidebarScroll } from './SidebarScroll'
import { SidebarSessions } from './SidebarSessions'

// Chat's side of the panel: a new task, search, the projects, and the threads.
export function ChatPanel({ open, mobile, onOpenCommandPalette }: { open: boolean; mobile: boolean; onOpenCommandPalette: () => void }) {
  return (
    <>
      <SidebarHeader
        below={
          <Link to="/projects" className={NAV_LINK_CLASS} activeProps={{ className: 'bg-list-active!' }}>
            <span className="grid size-[18px] shrink-0 place-items-center">
              <Folders size={15} className="text-ink-2 max-sm:size-[18px]" />
            </span>
            <span className="flex-1">All projects</span>
          </Link>
        }
      >
        <Link to="/new" className={`${NAV_LINK_CLASS} h-10! min-w-0 flex-1 bg-primary px-3 font-semibold text-on-primary hover:bg-primary-strong active:scale-[0.96] motion-reduce:transform-none`}>
          <span className="grid size-[18px] shrink-0 place-items-center">
            <SquarePen size={15} className="max-sm:size-[18px]" />
          </span>
          <span className="flex-1">New task</span>
        </Link>
        <button
          type="button"
          onClick={onOpenCommandPalette}
          aria-label="Open search"
          className={`${PANEL_ICON_BUTTON_CLASS} bg-bg/55 active:scale-[0.96] motion-reduce:transform-none`}
        >
          <Search size={15} className="max-sm:size-[18px]" />
        </button>
      </SidebarHeader>
      <SidebarScroll mobile={mobile}>
        <SidebarSessions open={open} />
      </SidebarScroll>
    </>
  )
}

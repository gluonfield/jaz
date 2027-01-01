import { LayoutList, PanelRight } from 'lucide-react'
import type { SidePanelMode } from '@/lib/sidePanelTabs'

export function SidePanelControl({ open, mode, modes = ['tabs', 'overview'], overviewLabel = 'Overview', onToggle }: {
  open: boolean
  mode: SidePanelMode
  modes?: SidePanelMode[]
  overviewLabel?: string
  onToggle: (mode: SidePanelMode) => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]">
      {modes.map((option) => {
        const active = open && mode === option
        const label = option === 'tabs' ? 'Side Panel' : overviewLabel
        const Icon = option === 'tabs' ? PanelRight : LayoutList
        return (
          <button
            key={option}
            type="button"
            aria-label={label}
            aria-pressed={active}
            aria-keyshortcuts={option === 'tabs' ? 'Meta+Shift+S' : 'Meta+O'}
            title={`${active ? 'Hide' : 'Open'} ${label}`}
            onClick={() => onToggle(option)}
            className="group/control grid size-10 cursor-pointer place-items-center rounded-none"
          >
            <span className={`pointer-events-none grid size-7 place-items-center rounded-lg transition-[background-color,color,scale] duration-150 motion-safe:group-active/control:scale-[0.96] ${active ? 'bg-list-hover text-ink' : 'text-ink-2 group-hover/control:bg-list-hover group-hover/control:text-ink'}`}>
              <Icon size={16} aria-hidden className="shrink-0" />
            </span>
          </button>
        )
      })}
    </div>
  )
}

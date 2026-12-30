export const TAB_CLASS =
  'relative grid size-10 shrink-0 place-items-center rounded-[9px] transition-[background-color,color,scale] duration-150 motion-safe:active:scale-[0.96] [&_svg]:size-[19px] [&_svg]:stroke-[1.75]'

export const tabClass = (active: boolean) =>
  `${TAB_CLASS} ${active ? 'bg-primary-soft text-primary-strong' : 'text-ink-2 hover:bg-list-hover hover:text-ink'}`

// The rail is icon-only, so each tab names itself in a tooltip beside the icon.
export const tabTip = (label: string, shortcut?: number) => ({
  title: label,
  'data-tooltip-side': 'right',
  'aria-keyshortcuts': shortcut && shortcut <= 9 ? `Meta+${shortcut}` : undefined,
})

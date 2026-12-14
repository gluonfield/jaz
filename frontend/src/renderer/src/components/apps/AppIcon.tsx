import { IconImage } from '@/components/ui/IconImage'
import type { MCPEntrypoint } from '@/lib/api/types'

// An app's icon, or its title's initial when the server publishes none.
export function AppIcon({ app, size = 18 }: { app: Pick<MCPEntrypoint, 'icon' | 'title'>; size?: number }) {
  if (!app.icon) {
    return (
      <span aria-hidden className="shrink-0 font-semibold leading-none" style={{ fontSize: Math.round(size * 0.72) }}>
        {app.title.slice(0, 1).toUpperCase()}
      </span>
    )
  }
  return <IconImage src={app.icon} style={{ width: size, height: size }} />
}

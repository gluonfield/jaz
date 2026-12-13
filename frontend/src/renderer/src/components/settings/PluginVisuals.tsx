import { type CSSProperties, type ReactNode, useState } from 'react'
import github from '@/assets/integrations/github.svg'
import gmail from '@/assets/integrations/gmail.svg'
import google_calendar from '@/assets/integrations/google_calendar.svg'
import google_drive from '@/assets/integrations/google_drive.png'
import slack from '@/assets/integrations/slack.svg'
import telegram from '@/assets/integrations/telegram.svg'
import whatsapp from '@/assets/integrations/whatsapp.svg'
import type { Plugin } from '@/lib/api/plugins'

const pluginAssetUrls: Record<string, string> = {
  github,
  gmail,
  google_calendar,
  google_drive,
  slack,
  telegram,
  whatsapp,
}

export function PluginAvatar({ plugin, size = 'md' }: { plugin: Plugin; size?: 'sm' | 'md' | 'lg' }) {
  const sizeClass = size === 'sm' ? 'size-6 rounded-[6px]' : size === 'lg' ? 'size-10 rounded-[10px]' : 'size-7 rounded-[7px]'
  const textSize = size === 'sm' ? 'text-[10px]' : size === 'lg' ? 'text-[14px]' : 'text-[11px]'
  return (
    <PluginImage plugin={plugin} className={`${sizeClass} shrink-0`}>
      <span
        aria-hidden
        className={`grid ${sizeClass} shrink-0 place-items-center bg-surface-2 ${textSize} font-semibold text-ink`}
        style={plugin.icon.background ? { background: plugin.icon.background } : undefined}
      >
        {pluginInitials(plugin)}
      </span>
    </PluginImage>
  )
}

export function PluginGlyph({ plugin, size }: { plugin: Plugin; size: number }) {
  return (
    <PluginImage plugin={plugin} style={{ width: size, height: size }}>
      <span aria-hidden className="font-semibold text-ink">{pluginInitials(plugin)}</span>
    </PluginImage>
  )
}

// The plugin's own image, or `children` when it has none or it fails to load.
export function PluginImage({ plugin, className = '', style, children }: { plugin: Plugin; className?: string; style?: CSSProperties; children?: ReactNode }) {
  const src = pluginImageSrc(plugin)
  const [failed, setFailed] = useState<string>()
  if (!src || failed === src) return children
  return <img src={src} alt="" className={`object-contain ${className}`} style={style} referrerPolicy="no-referrer" onError={() => setFailed(src)} />
}

function pluginInitials(plugin: Plugin): string {
  const provided = plugin.icon.kind === 'initials' ? plugin.icon.value : ''
  return (provided || plugin.display_name.slice(0, 2)).toUpperCase()
}

function pluginImageSrc(plugin: Plugin): string | undefined {
  if (plugin.icon.kind === 'asset') return pluginAssetUrls[plugin.icon.value] || plugin.icon_data_url
  if (plugin.icon.kind === 'data' || plugin.icon.kind === 'url') return plugin.icon.value || plugin.icon_data_url
  return plugin.icon_data_url
}

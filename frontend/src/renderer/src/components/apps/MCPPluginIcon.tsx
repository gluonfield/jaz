import { useQuery } from '@tanstack/react-query'
import { Plug } from 'lucide-react'
import { useState } from 'react'
import { PluginGlyph } from '@/components/settings/PluginVisuals'
import { IconImage } from '@/components/ui/IconImage'
import { pluginsQuery } from '@/lib/api/plugins'
import type { MCPInvocation } from '@/lib/api/types'

export function MCPPluginIcon({ mcp }: { mcp?: MCPInvocation }) {
  const [failed, setFailed] = useState<string>()
  const src = mcp?.icon
  const image = src && src !== failed && /^(https:\/\/|data:image\/)/i.test(src)
  const pluginId = mcp?.plugin_id ?? mcp?.server_id.match(/^plugin:([^:]+):/)?.[1]
  const plugins = useQuery({ ...pluginsQuery, enabled: !image && !!pluginId })
  if (image) return <IconImage src={src} className="size-4" onError={() => setFailed(src)} />
  const plugin = pluginId && plugins.data?.find((item) => item.id === pluginId)
  return plugin ? <PluginGlyph plugin={plugin} size={16} /> : <Plug size={14} aria-hidden />
}

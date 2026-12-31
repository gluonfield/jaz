import {
  ArchiveRestore,
  AudioLines,
  Bell,
  Bot,
  Boxes,
  Brain,
  ChartNoAxesColumn,
  Globe,
  HardDrive,
  Keyboard,
  Laptop,
  Layers,
  Lock,
  type LucideIcon,
  Mic,
  MonitorSmartphone,
  Palette,
  Plug,
  Puzzle,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react'

export type SettingsSection =
  | 'general'
  | 'storage'
  | 'notifications'
  | 'appearance'
  | 'personalization'
  | 'memory'
  | 'vault'
  | 'browser'
  | 'computer'
  | 'machines'
  | 'cloud'
  | 'admin'
  | 'usage'
  | 'keyboard'
  | 'mcp'
  | 'plugins'
  | 'providers'
  | 'agents'
  | 'voice'
  | 'transcription'
  | 'archived'

export type SettingsGroup = 'workspace' | 'app'

export type SettingsNavItem = {
  id: SettingsSection
  label: string
  icon: LucideIcon
  group: SettingsGroup
  fullHeight?: boolean
  wide?: boolean
  requiresCloud?: boolean
  requiresCloudAdmin?: boolean
  requiresLocal?: boolean
  requiresLocalOrCloud?: boolean
}

export const SETTINGS_SECTIONS: SettingsNavItem[] = [
  { id: 'cloud', label: 'Workspace', icon: Layers, group: 'workspace' },
  { id: 'admin', label: 'Admin', icon: ShieldCheck, group: 'workspace', wide: true, requiresCloudAdmin: true },
  { id: 'personalization', label: 'Personalization', icon: Sparkles, group: 'workspace', fullHeight: true },
  { id: 'memory', label: 'Memory', icon: Brain, group: 'workspace', requiresLocalOrCloud: true },
  { id: 'vault', label: 'Vault', icon: Lock, group: 'workspace', requiresLocalOrCloud: true },
  { id: 'agents', label: 'Agents (ACP)', icon: Bot, group: 'workspace', requiresLocalOrCloud: true },
  { id: 'plugins', label: 'Plugins', icon: Puzzle, group: 'workspace', wide: true },
  { id: 'mcp', label: 'MCP servers', icon: Plug, group: 'workspace' },
  { id: 'machines', label: 'Connected Machines', icon: Laptop, group: 'workspace', requiresCloud: true },
  { id: 'usage', label: 'Usage', icon: ChartNoAxesColumn, group: 'workspace', wide: true },
  { id: 'archived', label: 'Archived threads', icon: ArchiveRestore, group: 'workspace' },
  { id: 'general', label: 'General', icon: SlidersHorizontal, group: 'app' },
  { id: 'storage', label: 'Storage', icon: HardDrive, group: 'app', requiresLocal: true },
  { id: 'appearance', label: 'Appearance', icon: Palette, group: 'app' },
  { id: 'notifications', label: 'Notifications', icon: Bell, group: 'app' },
  { id: 'keyboard', label: 'Keyboard shortcuts', icon: Keyboard, group: 'app' },
  { id: 'voice', label: 'Voice', icon: AudioLines, group: 'app', requiresLocalOrCloud: true },
  { id: 'transcription', label: 'Transcription', icon: Mic, group: 'app' },
  { id: 'providers', label: 'Model Providers', icon: Boxes, group: 'app', requiresLocal: true },
  { id: 'browser', label: 'Browser', icon: Globe, group: 'app', requiresLocal: true },
  { id: 'computer', label: 'Computer Use', icon: MonitorSmartphone, group: 'app', requiresLocal: true },
]

export const isSettingsSection = (value: unknown): value is SettingsSection =>
  SETTINGS_SECTIONS.some((item) => item.id === value)

// The Settings page a line of text names, as in "Settings > Appearance".
export function settingsReference(text: string) {
  for (const { id, label } of SETTINGS_SECTIONS) {
    const name = `Settings > ${label}`
    const at = text.indexOf(name)
    if (at >= 0) return { section: id, name, before: text.slice(0, at), after: text.slice(at + name.length) }
  }
}

export function visibleSettingsSections(
  hasCloud = false,
  localBackend = true,
  cloudAdmin = false,
): SettingsNavItem[] {
  return SETTINGS_SECTIONS.filter((item) => {
    if (item.requiresCloud && !hasCloud) return false
    if (item.requiresCloudAdmin && !cloudAdmin) return false
    if (item.requiresLocal && !localBackend) return false
    if (item.requiresLocalOrCloud && !localBackend && !hasCloud) return false
    return true
  })
}

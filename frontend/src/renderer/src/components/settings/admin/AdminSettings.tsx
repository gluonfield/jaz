import { SettingsHeader } from '@/components/settings/SettingsCard'
import { OrgAPIKeysSection } from './OrgAPIKeysSection'
import { OrgIdentitySection } from './OrgIdentitySection'
import { OrgPluginsSection } from './OrgPluginsSection'

// Org-wide settings, shown only to org admins of the active Cloud workspace.
export function AdminSettings() {
  return (
    <section className="flex flex-col gap-4">
      <SettingsHeader title="Admin" />
      <OrgIdentitySection />
      <OrgAPIKeysSection />
      <OrgPluginsSection />
    </section>
  )
}

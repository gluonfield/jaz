import {
  declaredDesktopPermissions,
  isMachineAccess,
  type DesktopAppPermission,
  type InstalledDesktopApp,
} from '@shared/desktopApps'

export const VALID_APP_ID_RE = /^[a-z0-9]{26}$/

// The permissions an install may grant: only what the app declares, never machine
// access for apps from outside the org, and full access only where the org allows it.
export function filterPermissionsForPolicy(
  requested: readonly DesktopAppPermission[],
  declaredCapabilities: readonly string[],
  isExternalOrg: boolean,
  allowDesktopFullAccess: boolean,
): DesktopAppPermission[] {
  return declaredDesktopPermissions(declaredCapabilities).filter((permission) =>
    requested.includes(permission) &&
    !(isExternalOrg && isMachineAccess(permission)) &&
    (permission !== 'full_access' || allowDesktopFullAccess))
}

export function syncDesktopAppBundle(
  record: InstalledDesktopApp,
  latestBundleSha256: string,
  declaredCapabilities?: string[],
): InstalledDesktopApp {
  const nextSha = latestBundleSha256.trim() || record.latestBundleSha256
  const changed = Boolean(nextSha && record.approvedBundleSha256 && nextSha !== record.approvedBundleSha256)
  return {
    ...record,
    latestBundleSha256: nextSha,
    declaredCapabilities: declaredCapabilities ?? record.declaredCapabilities,
    permissionsPaused: record.permissionsPaused || (changed && record.permissions.length > 0),
    updatedAt: new Date().toISOString(),
  }
}

export function canUseDesktopPermission(
  record: InstalledDesktopApp | undefined,
  permission: DesktopAppPermission,
): boolean {
  if (!record) return false
  if (record.permissionsPaused) return false
  if (!record.approvedBundleSha256 || record.latestBundleSha256 !== record.approvedBundleSha256) return false
  if (record.isExternalOrg && isMachineAccess(permission)) return false
  return record.permissions.includes(permission)
}

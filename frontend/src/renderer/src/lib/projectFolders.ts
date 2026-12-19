import type { ProjectFolderInput } from '@/lib/api/projects'

// Local Jaz calls its own machine "local"; a Cloud workspace uses the paired machine's ID.
export const LOCAL_DEVICE_ID = 'local'

// A folder added here has no device until the project saves.
export function isOnDevice(folder: ProjectFolderInput, deviceId: string | undefined): boolean {
  return deviceId !== undefined && (folder.device_id ?? deviceId) === deviceId
}

// The folder new chats on this device start in: the project's default when
// it is here, otherwise the first folder here.
export function defaultFolder<T extends ProjectFolderInput>(folders: T[], deviceId: string | undefined): T | undefined {
  const here = folders.filter((folder) => isOnDevice(folder, deviceId))
  return here.find((folder) => folder.is_default) ?? here[0]
}

export function folderName(folder: Pick<ProjectFolderInput, 'path' | 'label'>): string {
  return folder.label || folder.path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || folder.path
}

export function addFolder(folders: ProjectFolderInput[], deviceId: string, path: string): ProjectFolderInput[] {
  if (folders.some((folder) => isOnDevice(folder, deviceId) && folder.path === path)) return folders
  return [...folders, { path, is_default: !folders.length }]
}

// A project has one default folder across all of its owner's computers.
export function makeDefault(folders: ProjectFolderInput[], chosen: ProjectFolderInput): ProjectFolderInput[] {
  return folders.map((folder) => ({ ...folder, is_default: folder === chosen }))
}

export function removeFolder(folders: ProjectFolderInput[], removed: ProjectFolderInput): ProjectFolderInput[] {
  const rest = folders.filter((folder) => folder !== removed)
  return removed.is_default && rest.length ? makeDefault(rest, rest[0]) : rest
}

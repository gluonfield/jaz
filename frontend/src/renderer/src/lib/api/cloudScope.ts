export const CLOUD_WORKSPACE_HEADER = 'X-Jaz-Cloud-Workspace'

export function cloudWorkspaceHeaders(workspaceID?: string): Record<string, string> {
  return workspaceID ? { [CLOUD_WORKSPACE_HEADER]: workspaceID } : {}
}

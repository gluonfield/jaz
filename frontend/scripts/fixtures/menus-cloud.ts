// The Cloud boundary the workspace switcher reads, with two workspaces and Local.
const workspace = (id: string, org_name: string) => ({
  id,
  url: `https://${id}.example`,
  org_id: `org_${id}`,
  org_name,
  email: 'person@example.com',
  display_name: 'Person',
  role: 'member',
})
const workspaces = [workspace('first', 'First'), workspace('second', 'Second')]

export const LOCAL_WORKSPACE_ID = 'local'
export const switchWorkspace = async () => null
export const AddCloudWorkspaceModal = () => null
export const useCloudSession = () => ({ source: 'attached', activeWorkspaceId: 'first', workspaces })

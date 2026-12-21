// The Cloud boundary the Plugins page reads: a member, not an admin, of one workspace.
const workspace = { id: 'team', url: 'https://team.example', org_id: 'org_team', org_name: 'Team', email: 'member@example.com', display_name: 'Member', role: 'member' }

export const useCloudSession = () => ({ active: true, activeWorkspaceId: workspace.id, workspaces: [workspace], user: workspace })
export const useIsCloudViewer = () => false
export const useIsCloudOnly = () => false

package acp

import (
	"context"
	"errors"

	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

// PlaceInProject runs a project's new chat in the project's folders on this
// device, its default first, unless the request chose a folder, and files a
// Local chat started in a project's folder into that project. A Local project
// without folders runs chats in its files. A Local project must exist.
func PlaceInProject(ctx context.Context, service *projects.Service, workspace string, spawn *SpawnRequest) error {
	if spawn.SpaceID == "" {
		if workspace != storage.LocalWorkspaceID || spawn.Directory == "" {
			return nil
		}
		id, err := service.ProjectAt(spawn.Directory)
		spawn.SpaceID = id
		return err
	}
	if spawn.Directory != "" {
		if workspace != storage.LocalWorkspaceID {
			return nil
		}
		_, err := service.Get(spawn.SpaceID)
		return err
	}
	folders, err := projectFolders(ctx, service, workspace, spawn.SpaceID)
	switch {
	case err != nil:
	case len(folders) > 0:
		spawn.Directory, spawn.Worktree, spawn.Folders = folders[0].Path, folders[0].Worktree, folders[1:]
	case workspace == storage.LocalWorkspaceID:
		spawn.Directory, err = service.FilesDir(spawn.SpaceID)
	}
	return err
}

// projectFolders returns where a project's new chat on this device works: its
// default folder here first, each on a worktree of its own when it asks for one.
func projectFolders(ctx context.Context, service *projects.Service, workspace, spaceID string) ([]Folder, error) {
	folders, err := service.Folders(ctx, workspace, spaceID)
	out := make([]Folder, len(folders))
	for i, folder := range folders {
		out[i] = Folder{Path: folder.Path, Worktree: projects.InWorktree(ctx, folder)}
	}
	return out, err
}

func (m *Manager) placeDelegatedThread(ctx context.Context, workspace string, req *SpawnRequest) error {
	if req.Directory != "" || req.Home != "" {
		return nil
	}
	session := storage.Session{
		SpaceID: req.SpaceID, ParentID: req.ParentID, WorkspaceID: workspace,
		SourceType: req.SourceType, SourceID: req.SourceID,
	}
	if workspace == storage.LocalWorkspaceID && m.Projects != nil && (req.ParentID != "" || req.SourceType == storage.SourceBotMember) {
		id, err := m.Projects.ProjectOf(session)
		if err != nil {
			return err
		}
		if id != "" {
			placement := *req
			placement.SpaceID = id
			if err := PlaceInProject(ctx, m.Projects, workspace, &placement); err != nil {
				return err
			}
			req.Directory, req.Worktree, req.Folders = placement.Directory, req.Worktree || placement.Worktree, placement.Folders
			return nil
		}
	}
	if owner := session.Owner(); owner != "" && !req.Worktree {
		bot, err := m.store.LoadSession(owner)
		if err != nil {
			if errors.Is(err, storage.ErrSessionNotFound) {
				return nil
			}
			return err
		}
		if bot.SourceType == storage.SourceBot && bot.RuntimeRef != nil {
			req.Directory = bot.RuntimeRef.Cwd
		}
	}
	return nil
}

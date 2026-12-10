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
	if spawn.Directory != "" {
		if workspace != storage.LocalWorkspaceID {
			return nil
		}
		if spawn.SpaceID != "" {
			_, err := service.Get(spawn.SpaceID)
			return err
		}
		id, err := service.ProjectAt(spawn.Directory)
		spawn.SpaceID = id
		return err
	}
	if spawn.SpaceID == "" {
		return nil
	}
	return applyProjectFolders(ctx, service, workspace, spawn.SpaceID, spawn)
}

func applyProjectFolders(ctx context.Context, service *projects.Service, workspace, id string, spawn *SpawnRequest) error {
	folders, err := service.Folders(ctx, workspace, id)
	if err != nil {
		return err
	}
	if len(folders) == 0 {
		if workspace == storage.LocalWorkspaceID {
			spawn.Directory, err = service.FilesDir(id)
		}
		return err
	}
	spawn.Directory = folders[0].Path
	spawn.Worktree = spawn.Worktree || projects.InWorktree(ctx, folders[0])
	spawn.Folders = make([]Folder, 0, len(folders)-1)
	for _, folder := range folders[1:] {
		spawn.Folders = append(spawn.Folders, Folder{Path: folder.Path, Worktree: projects.InWorktree(ctx, folder)})
	}
	return nil
}

func (m *Manager) placeDelegatedThread(ctx context.Context, req *SpawnRequest) error {
	if req.Directory != "" || req.Home != "" {
		return nil
	}
	session := storage.Session{
		SpaceID: req.SpaceID, ParentID: req.ParentID, WorkspaceID: req.WorkspaceID,
		SourceType: req.SourceType, SourceID: req.SourceID,
	}
	owner := session.Owner()
	if req.WorkspaceID == storage.LocalWorkspaceID && m.Projects != nil && (req.SpaceID != "" || req.ParentID != "" || owner != "") {
		id, err := m.Projects.ProjectOf(session)
		if err != nil {
			return err
		}
		if id != "" {
			return applyProjectFolders(ctx, m.Projects, req.WorkspaceID, id, req)
		}
	}
	if owner == "" || req.Worktree {
		return nil
	}
	bot, err := m.store.LoadSession(owner)
	if errors.Is(err, storage.ErrSessionNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if bot.SourceType == storage.SourceBot && bot.RuntimeRef != nil && storage.NormalizeWorkspaceID(bot.WorkspaceID) == req.WorkspaceID {
		req.Directory = bot.RuntimeRef.Cwd
	}
	return nil
}

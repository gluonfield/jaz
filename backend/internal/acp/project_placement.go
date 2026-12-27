package acp

import (
	"context"
	"errors"

	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/visualize"
)

// PlaceInProject runs a project's new chat in the project's folders on this
// device, its default first, unless the request chose a folder, and files a
// Local chat started in a project's folder into that project. A Local project
// without folders runs chats in its files. A Local project must exist.
func PlaceInProject(ctx context.Context, service *projects.Service, spawn *SpawnRequest, inheritWorktree bool) error {
	if spawn.Directory != "" {
		if spawn.WorkspaceID != storage.LocalWorkspaceID {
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
	return applyProjectFolders(ctx, service, spawn.SpaceID, spawn, inheritWorktree)
}

func applyProjectFolders(ctx context.Context, service *projects.Service, id string, spawn *SpawnRequest, inheritWorktree bool) error {
	folders, err := service.Folders(ctx, spawn.WorkspaceID, id)
	if err != nil {
		return err
	}
	if len(folders) == 0 {
		if !inheritWorktree && spawn.Worktree {
			return errors.New("worktree requires an attached project folder")
		}
		if spawn.WorkspaceID == storage.LocalWorkspaceID {
			spawn.Directory, err = service.FilesDir(id)
		}
		return err
	}
	spawn.Directory = folders[0].Path
	if inheritWorktree && !spawn.Worktree {
		spawn.Worktree = projects.InWorktree(ctx, folders[0])
	}
	spawn.Folders = make([]Folder, 0, len(folders)-1)
	for _, folder := range folders[1:] {
		spawn.Folders = append(spawn.Folders, Folder{Path: folder.Path, Worktree: projects.InWorktree(ctx, folder)})
	}
	return nil
}

func (m *Manager) placeDelegatedThread(ctx context.Context, req *SpawnRequest) error {
	pinProject := req.projectSelector != "" || req.ArtifactSurface == string(visualize.SurfaceAtlas)
	local := req.WorkspaceID == storage.LocalWorkspaceID
	if pinProject && !local {
		return errors.New("Atlas and project selection require a local workspace")
	}
	if req.projectSelector != "" && m.Projects == nil {
		return errors.New("local projects are unavailable")
	}
	hasDirectory := req.Directory != "" || req.Home != ""
	session := storage.Session{
		SpaceID: req.SpaceID, ParentID: req.ParentID, WorkspaceID: req.WorkspaceID,
		SourceType: req.SourceType, SourceID: req.SourceID,
	}
	owner := session.Owner()
	if local && m.Projects != nil && (pinProject || !hasDirectory) {
		id, err := m.Projects.ResolveProject(session, req.projectSelector)
		if err != nil {
			return err
		}
		if pinProject {
			req.SpaceID = id
		}
		if id != "" && !hasDirectory {
			return applyProjectFolders(ctx, m.Projects, id, req, true)
		}
	}
	if hasDirectory || owner == "" || req.Worktree {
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

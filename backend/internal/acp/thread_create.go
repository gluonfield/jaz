package acp

import (
	"context"
	"errors"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/worktrees"
)

func (m *Manager) CreateThread(ctx context.Context, req SpawnRequest, creation storage.ThreadCreation, prepareOpening func(string, *storage.QueuedMessage) error) (storage.ThreadCreationResult, error) {
	store, ok := m.store.(storage.PreparedThreadStore)
	if !ok {
		return storage.ThreadCreationResult{}, errors.New("thread creation storage is unavailable")
	}
	// Resolve provider configuration only for a new thread. Replays use saved metadata.
	req.WorkspaceID = m.spawnWorkspace(req)
	input := storage.CreateSession{
		Title: req.Title, Description: req.Description, TitleLocked: req.TitleLocked, Slug: req.Slug, WorkspaceID: req.WorkspaceID,
		SpaceID: req.SpaceID, ParentID: req.ParentID, Commitment: req.Commitment,
	}
	var unlock func()
	defer func() {
		if unlock != nil {
			unlock()
		}
	}()
	result, err := store.CreateThread(ctx, input, creation, func(session *storage.Session) error {
		req, cfg, effort, err := m.prepareSessionConfig(ctx, req)
		if err != nil {
			return err
		}
		configured := m.storedSessionInput(req, cfg, effort)
		session.RuntimeRef = configured.RuntimeRef
		session.ModelProvider = configured.ModelProvider
		session.Model = configured.Model
		session.ReasoningEffort = configured.ReasoningEffort
		session.SourceType = configured.SourceType
		session.SourceID = configured.SourceID
		if len(session.QueuedMessages) > 0 {
			if err := prepareOpening(session.ID, &session.QueuedMessages[0]); err != nil {
				return err
			}
		}
		cwd, project, err := m.prepareSessionDir(ctx, req, cfg, session.Slug, session.ID, func(cwd, _ string) error {
			unlock = worktrees.LockCheckout(m.cfg.Workspace, cwd)
			return nil
		})
		if err != nil {
			return err
		}
		session.RuntimeRef.Cwd = cwd
		session.RuntimeRef.ProjectPath = project
		session.RuntimeRef.AdditionalDirectories, err = m.prepareFolders(ctx, req.Folders, session.Slug, session.ID)
		return err
	})
	if err == nil && !result.Replayed {
		m.publishSessionChanged(result.Session.ID)
	}
	return result, err
}

package server

import (
	"context"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func (s *Server) setSessionArchivedState(sessionID string, archived bool) (storage.Session, error) {
	if err := s.Store.SetArchived(sessionID, archived); err != nil {
		return storage.Session{}, err
	}
	return s.Store.LoadSession(sessionID)
}

func (s *Server) PatchThreadUserState(id string, patch storage.ThreadUserStatePatch) (storage.ThreadUserState, error) {
	store, ok := s.Store.(storage.ThreadMutations)
	if !ok {
		return storage.ThreadUserState{}, errThreadMutationsUnavailable
	}
	state, err := store.PatchThreadUserState(id, patch)
	if err != nil {
		return storage.ThreadUserState{}, err
	}
	if patch.Archived != nil && state.Archived {
		s.pruneManagedWorktreesSoon()
	}
	s.publishSessionChanged(id)
	return state, nil
}

func (s *Server) pruneManagedWorktreesSoon() {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		s.PruneManagedWorktrees(ctx)
	}()
}

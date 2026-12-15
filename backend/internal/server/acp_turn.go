package server

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

var errACPTurnRunning = errors.New("session is already running")

func (s *Server) beginACPTurn(ctx context.Context, session storage.Session, message string) (storage.Session, error) {
	unlock := s.lockSession(session.ID)
	defer unlock()

	current, err := s.Store.LoadSession(session.ID)
	if err != nil {
		return session, err
	}
	session = current
	if session.Status == storage.StatusRunning || s.sessionRuntimeRunning(session) {
		return session, errACPTurnRunning
	}
	if err := s.ensureManagedWorktree(ctx, session); err != nil {
		return session, err
	}
	// The agent may have begun a run of its own since the check; the claim
	// leaves that run the thread, and the caller steers the message into it.
	claimed, err := s.Store.ClaimTurn(session.ID, storage.Turn{})
	if err != nil {
		return session, err
	}
	if !claimed {
		return session, errACPTurnRunning
	}
	markSessionRunning(&session)
	if session.Title == "" {
		session.Title = titleFromMessage(message)
	}
	if err := s.Store.SaveSession(session); err != nil {
		return session, err
	}
	s.TitleThread(session, message)
	s.publishSessionChanged(session.ID)
	return session, nil
}

func acpSendError(session storage.Session, err error) error {
	if strings.Contains(err.Error(), "active acp session not found") {
		return fmt.Errorf("acp session %q (%s) could not be resumed: %v", session.Slug, session.ID, err)
	}
	return err
}

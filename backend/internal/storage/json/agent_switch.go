package jsonstore

import (
	"context"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

func (s *Store) SwitchSessionAgent(ctx context.Context, id string, choice storage.AgentSelection) (sessionevents.Event, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return sessionevents.Event{}, err
	}
	session, err := s.loadSessionByID(id)
	if err != nil {
		return sessionevents.Event{}, err
	}
	if session.Turn != nil || session.IsArchivedWorker() {
		return sessionevents.Event{}, storage.ErrThreadRunning
	}
	session.RuntimeRef.Agent = choice.Agent
	session.RuntimeRef.SessionID = ""
	session.RuntimeRef.CloudCredentialProfileID = choice.CredentialProfileID
	session.ModelProvider = choice.ModelProvider
	session.Model = choice.Model
	session.ReasoningEffort = choice.ReasoningEffort
	if err := s.saveSession(session); err != nil {
		return sessionevents.Event{}, err
	}
	events := []sessionevents.Event{{SessionID: id, Type: sessionevents.TypeAgentSwitch, Content: choice.Agent, At: time.Now().UTC()}}
	err = s.appendSessionEvents(id, events...)
	return events[0], err
}

package sqlite

import (
	"context"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/threaddb"
)

func (s *Store) SwitchSessionAgent(ctx context.Context, id string, choice storage.AgentSelection) (sessionevents.Event, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return sessionevents.Event{}, err
	}
	defer tx.Rollback()
	rows, err := threaddb.New(tx).SwitchSessionAgent(ctx, threaddb.SwitchSessionAgentParams{
		ID: id, Agent: nullDBString(choice.Agent), CredentialProfileID: nullDBString(choice.CredentialProfileID),
		ModelProvider: nullDBString(choice.ModelProvider), Model: nullDBString(choice.Model), ReasoningEffort: nullDBString(choice.ReasoningEffort),
	})
	if err != nil {
		return sessionevents.Event{}, err
	}
	if rows == 0 {
		return sessionevents.Event{}, storage.ErrThreadRunning
	}
	now := time.Now().UTC()
	events := []sessionevents.Event{{SessionID: id, Type: sessionevents.TypeAgentSwitch, Content: choice.Agent, At: now}}
	if _, err := appendSessionEventsIn(ctx, tx, id, now, false, "", events, nil, nil); err != nil {
		return sessionevents.Event{}, err
	}
	if err := tx.Commit(); err != nil {
		return sessionevents.Event{}, err
	}
	if session, err := s.LoadSession(id); err == nil {
		s.mirrorSession(session)
	}
	return events[0], nil
}

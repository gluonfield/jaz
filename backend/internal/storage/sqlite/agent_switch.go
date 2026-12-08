package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	swarmqueries "github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/swarm"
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
	event, err := switchSessionAgent(ctx, tx, id, choice, time.Now().UTC())
	if err != nil {
		return sessionevents.Event{}, err
	}
	if err := tx.Commit(); err != nil {
		return sessionevents.Event{}, err
	}
	if session, err := s.LoadSession(id); err == nil {
		s.mirrorSession(session)
	}
	return event, nil
}

func switchSessionAgent(ctx context.Context, tx *sql.Tx, id string, choice storage.AgentSelection, now time.Time) (sessionevents.Event, error) {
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
	events := []sessionevents.Event{{SessionID: id, Type: sessionevents.TypeAgentSwitch, Content: choice.Agent, At: now}}
	if _, err := appendSessionEventsIn(ctx, tx, id, now, false, "", events, nil, nil); err != nil {
		return sessionevents.Event{}, err
	}
	return events[0], nil
}

func stagedSwarmModel(ctx context.Context, tx *sql.Tx, id string) (*storage.AgentSelection, error) {
	body, err := swarmqueries.New(tx).StagedModel(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var selection storage.AgentSelection
	if err := json.Unmarshal([]byte(body), &selection); err != nil {
		return nil, err
	}
	return &selection, nil
}

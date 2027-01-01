package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/botdb"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/eventdb"
	"github.com/gluonfield/jaz/protocol"
)

func (s *Store) HasOpenQuestion(id string) (bool, error) {
	return eventdb.New(s.db).HasOpenQuestion(context.Background(), id)
}

func (s *Store) LoadSessionQuestionEvents(id string) ([]sessionevents.Event, error) {
	rows, err := eventdb.New(s.db).ListSessionQuestionEvents(context.Background(), id)
	if err != nil {
		return nil, err
	}
	events := make([]sessionevents.Event, 0, len(rows))
	for _, row := range rows {
		event := sessionevents.Event{SessionID: id, Seq: row.Seq, Type: row.Type, At: msToTime(row.CreatedAtMs)}
		if err := json.Unmarshal([]byte(row.Permission.String), &event.Permission); err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	return events, nil
}

func resolveTaskQuestion(ctx context.Context, tx *sql.Tx, id int64, answered bool) (*sessionevents.Event, error) {
	form, err := botdb.New(tx).OpenTaskQuestion(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	response := protocol.TaskQuestionResponse(form.BotID, form.RequestID, answered)
	events := []sessionevents.Event{{Type: "permission_response", Permission: &response}}
	_, err = appendSessionEventsIn(ctx, tx, form.BotID, time.Now().UTC(), false, "", events, nil, nil)
	return &events[0], err
}

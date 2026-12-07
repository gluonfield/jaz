package sqlite

import (
	"context"
	"database/sql"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/eventdb"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/messagedb"
)

func (s *Store) LoadBotConversation(ctx context.Context, id string, limit int) (storage.BotConversation, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return storage.BotConversation{}, err
	}
	defer tx.Rollback()

	var result storage.BotConversation
	messages, err := messagedb.New(tx).ListRecentHumanMessages(ctx, messagedb.ListRecentHumanMessagesParams{
		ThreadID: id, LimitCount: int64(limit),
	})
	if err != nil {
		return result, err
	}
	for _, row := range messages {
		message, err := messageFromDB(row)
		if err != nil {
			return result, err
		}
		result.Messages = append(result.Messages, message)
	}

	events, err := eventdb.New(tx).ListRecentBotConversationEvents(ctx, eventdb.ListRecentBotConversationEventsParams{
		ThreadID: id, LimitCount: int64(limit),
	})
	if err != nil {
		return result, err
	}
	for _, row := range events {
		event := sessionevents.Event{Type: row.Type, Content: row.Content, At: msToTime(row.CreatedAtMs)}
		sessionevents.NormalizeStoredPayload(&event)
		result.Events = append(result.Events, event)
	}
	return result, tx.Commit()
}

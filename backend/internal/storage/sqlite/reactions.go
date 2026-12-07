package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"strconv"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/messagedb"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/reactions"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/threaddb"
)

// ChangeMessageReaction returns the reactions the message then has. A stored
// message is named by its seq; an event shown as a message by the key clients
// render it under, which is taken as given.
func (s *Store) ChangeMessageReaction(ctx context.Context, threadID, messageID, emoji string, action storage.ReactionAction) ([]storage.Reaction, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	if seq, err := strconv.ParseInt(messageID, 10, 64); err == nil {
		_, err := messagedb.New(tx).GetMessageTime(ctx, messagedb.GetMessageTimeParams{ThreadID: threadID, Seq: seq})
		if errors.Is(err, sql.ErrNoRows) {
			return nil, storage.ErrMessageNotFound
		}
		if err != nil {
			return nil, err
		}
	}
	queries := reactions.New(tx)
	var changed int64
	if action != storage.ReactionAdd {
		changed, err = queries.RemoveMessageReaction(ctx, reactions.RemoveMessageReactionParams{ThreadID: threadID, MessageID: messageID, Emoji: emoji})
		if err != nil {
			return nil, err
		}
	}
	if action == storage.ReactionAdd || (action == storage.ReactionToggle && changed == 0) {
		changed, err = queries.AddMessageReaction(ctx, reactions.AddMessageReactionParams{ThreadID: threadID, MessageID: messageID, Emoji: emoji})
		if err != nil {
			return nil, err
		}
	}
	if changed > 0 {
		if err := threaddb.New(tx).AdvanceTranscriptRevision(ctx, threadID); err != nil {
			return nil, err
		}
	}
	emojis, err := queries.ListMessageReactions(ctx, reactions.ListMessageReactionsParams{ThreadID: threadID, MessageID: messageID})
	if err != nil {
		return nil, err
	}
	given := make([]storage.Reaction, len(emojis))
	for i, emoji := range emojis {
		given[i] = ownReaction(emoji)
	}
	return given, tx.Commit()
}

func (s *Store) MessageReactions(ctx context.Context, threadID string) (map[string][]storage.Reaction, error) {
	rows, err := reactions.New(s.db).ListThreadReactions(ctx, threadID)
	if err != nil {
		return nil, err
	}
	byMessage := make(map[string][]storage.Reaction)
	for _, row := range rows {
		byMessage[row.MessageID] = append(byMessage[row.MessageID], ownReaction(row.Emoji))
	}
	return byMessage, nil
}

// Local Jaz has one person, so every stored reaction is theirs alone.
func ownReaction(emoji string) storage.Reaction {
	return storage.Reaction{Emoji: emoji, Count: 1, ReactedByMe: true}
}

package sqlite

import (
	"cmp"
	"context"
	"database/sql"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/threaddb"
	"github.com/gluonfield/jaz/protocol/turnengine"
)

func (s *Store) SaveSessionQueue(id string, update storage.QueueUpdate) error {
	previous, err := storage.MarshalQueuedMessages(update.Before)
	if err != nil {
		return err
	}
	ctx := context.Background()
	s.writeMu.Lock()
	err = func() error {
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer tx.Rollback()
		q := threaddb.New(tx)
		row, err := q.GetSession(ctx, id)
		if err != nil {
			return err
		}
		current, err := storage.UnmarshalQueuedMessages(row.QueuedMessages)
		if err != nil {
			return err
		}
		actual, err := storage.MarshalQueuedMessages(current)
		if err != nil {
			return err
		}
		if actual != previous {
			return storage.ErrQueueChanged
		}
		if update.Mutation != nil {
			update.After, err = storage.MutateQueue(current, *update.Mutation)
			if err != nil {
				return err
			}
		}
		if update.Input != nil {
			session, err := sessionFromDB(row)
			if err != nil {
				return err
			}
			switch session.DecideTurn(*update.Input) {
			case turnengine.Start, turnengine.Submit, turnengine.Enqueue:
			default:
				return storage.ErrQueueChanged
			}
		}
		next, err := storage.MarshalQueuedMessages(update.After)
		if err != nil {
			return err
		}
		if err := q.SetQueuedMessages(ctx, threaddb.SetQueuedMessagesParams{ID: id, QueuedMessages: next}); err != nil {
			return err
		}
		if update.DiscardID != "" {
			if err := q.DiscardTurnReceipt(ctx, threaddb.DiscardTurnReceiptParams{ThreadID: id, TurnID: update.DiscardID}); err != nil {
				return err
			}
			if err := q.DeletePendingMessage(ctx, threaddb.DeletePendingMessageParams{ThreadID: id, TurnID: update.DiscardID}); err != nil {
				return err
			}
		}
		if !update.Attention.IsZero() {
			err = q.TouchSessionAttention(ctx, threaddb.TouchSessionAttentionParams{
				ID: id, UpdatedAtMs: timeToMs(update.Attention), LastAttentionAtMs: timeToMs(update.Attention),
			})
			if err != nil {
				return err
			}
		}
		if receipt := update.Receipt; receipt != nil {
			err := insertTurnReceipt(ctx, q, id, receipt)
			if err != nil {
				return err
			}
		}
		if err := recordPendingSends(ctx, tx, id, update.After); err != nil {
			return err
		}
		return tx.Commit()
	}()
	s.writeMu.Unlock()
	if err == nil {
		if current, loadErr := s.LoadSession(id); loadErr == nil {
			s.mirrorSession(current)
		}
	}
	return err
}

func recordPendingSends(ctx context.Context, tx *sql.Tx, id string, queue []storage.QueuedMessage) error {
	q := threaddb.New(tx)
	for _, send := range queue {
		if send.Record == nil {
			continue
		}
		records := []storage.Message{*send.Record}
		if err := appendMessageRecords(tx, id, records, send.SentAt); err != nil {
			return err
		}
		if err := q.RecordPendingSend(ctx, threaddb.RecordPendingSendParams{
			ThreadID: id, TurnID: send.ID, Seq: records[0].Seq,
		}); err != nil {
			return err
		}
	}
	return nil
}

func insertTurnReceipt(ctx context.Context, q *threaddb.Queries, id string, receipt *storage.TurnReceipt) error {
	for _, key := range storage.TurnRequestKeys(receipt.RequestID, receipt.VoiceKey) {
		params := threaddb.InsertThreadTurnReceiptParams{
			ThreadID: id, RequestKey: key, Fingerprint: receipt.Fingerprint,
			TurnID: receipt.TurnID, CreatedAtMs: timeToMs(receipt.CreatedAt), CloudSteer: receipt.Steered,
		}
		if key != receipt.RequestID {
			params.AliasOf = receipt.RequestID
		}
		if err := q.InsertThreadTurnReceipt(ctx, params); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) LoadTurnReceipt(threadID, requestID string) (storage.TurnReceipt, bool, error) {
	row, err := threaddb.New(s.db).GetThreadTurnReceipt(context.Background(), threaddb.GetThreadTurnReceiptParams{
		ThreadID: threadID, RequestKey: requestID,
	})
	if err == sql.ErrNoRows {
		return storage.TurnReceipt{}, false, nil
	}
	return storage.TurnReceipt{
		TurnID: row.TurnID, Fingerprint: row.Fingerprint, RequestID: cmp.Or(row.AliasOf, requestID),
		CreatedAt: msToTime(row.CreatedAtMs), Steered: row.CloudSteer, Discarded: row.Discarded,
	}, err == nil, err
}

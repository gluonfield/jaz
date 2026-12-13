package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/gluonfield/jaz/backend/internal/media"
	"github.com/gluonfield/jaz/backend/internal/provider"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/botdb"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/messagedb"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/threaddb"
	"github.com/gluonfield/jaz/protocol/prompt"
)

func (s *Store) LoadMessages(id string) ([]provider.Message, error) {
	records, err := s.loadMessageRecords(id, false)
	if err != nil {
		return nil, err
	}
	return providerMessagesFromRecords(records, false)
}

func (s *Store) LoadMessageRecords(id string) ([]storage.Message, error) {
	return s.loadMessageRecords(id, true)
}

func (s *Store) HasInputMessageReceipt(id string, receipts []storage.Block) (bool, error) {
	encoded, err := json.Marshal(receipts)
	if err != nil {
		return false, err
	}
	_, err = messagedb.New(s.db).FindInputMessageReceipt(context.Background(), messagedb.FindInputMessageReceiptParams{
		ThreadID: id, Receipts: string(encoded),
	})
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func (s *Store) SaveMessages(id string, messages []provider.Message) error {
	records, err := recordsFromProviderMessages(messages, time.Now().UTC())
	if err != nil {
		return err
	}
	s.writeMu.Lock()
	err = s.replaceMessagesLocked(id, 0, records)
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	s.mirrorMessages(id, messages)
	return nil
}

func (s *Store) SaveMessagesWithReasoning(id string, messages []provider.Message, reasoningByMessage map[int]string) error {
	return s.SaveMessagesWithReasoningAndMedia(id, messages, reasoningByMessage, nil)
}

func (s *Store) SaveMessagesWithReasoningAndMedia(id string, messages []provider.Message, reasoningByMessage map[int]string, mediaRefs map[string][]media.Ref) error {
	records, err := recordsFromProviderMessagesWithReasoningAndMedia(messages, reasoningByMessage, mediaRefs, time.Now().UTC())
	if err != nil {
		return err
	}
	s.writeMu.Lock()
	err = s.replaceMessagesLocked(id, 0, records)
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	s.mirrorMessages(id, messages)
	return nil
}

func (s *Store) AppendMessages(id string, messages ...provider.Message) error {
	if len(messages) == 0 {
		return nil
	}
	now := time.Now().UTC()
	next, err := recordsFromProviderMessages(messages, now)
	if err != nil {
		return err
	}
	s.writeMu.Lock()
	err = s.appendMessageRecordsLocked(id, next, now)
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	if s.exportMirror != nil {
		_ = s.exportMirror.AppendMessages(id, messages...)
	}
	return nil
}

func (s *Store) AppendMessageRecords(id string, records ...storage.Message) error {
	if len(records) == 0 {
		return nil
	}
	now := time.Now().UTC()
	s.writeMu.Lock()
	err := s.appendMessageRecordsLocked(id, records, now)
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	s.mirrorMessageRecords(id, records)
	return nil
}

func (s *Store) appendMessageRecordsLocked(id string, records []storage.Message, now time.Time) error {
	tx, err := s.db.BeginTx(context.Background(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := appendMessageRecords(tx, id, records, now); err != nil {
		return err
	}
	if err := threaddb.New(tx).TouchThread(context.Background(), threaddb.TouchThreadParams{UpdatedAtMs: timeToMs(now), ID: id}); err != nil {
		return err
	}
	return tx.Commit()
}

func appendMessageRecords(tx *sql.Tx, id string, records []storage.Message, now time.Time) error {
	if len(records) == 0 {
		return nil
	}
	messageq := messagedb.New(tx)
	nextSeq, err := messageq.NextMessageSeq(context.Background(), id)
	if err != nil {
		return err
	}
	for i := range records {
		records[i].ThreadID = id
		records[i].Seq = nextSeq + int64(i)
		if records[i].CreatedAt.IsZero() {
			records[i].CreatedAt = now.Add(time.Duration(i+1) * time.Millisecond)
		}
	}
	for _, record := range records {
		if err := insertMessage(messageq, record); err != nil {
			return err
		}
		if record.Receipt != nil {
			if err := insertTurnReceipt(context.Background(), threaddb.New(tx), id, record.Receipt); err != nil {
				return err
			}
		}
		if record.FromUser {
			if err := botdb.New(tx).RecordTaskReply(context.Background(), botdb.RecordTaskReplyParams{BotID: id, ReplySeq: record.Seq, Status: storage.CommitmentWaitingForUser}); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Store) loadMessageRecords(id string, includePending bool) ([]storage.Message, error) {
	rows, err := messagedb.New(s.db).ListMessagesByThread(context.Background(), messagedb.ListMessagesByThreadParams{
		ThreadID: id, IncludePending: includePending,
	})
	if err != nil {
		return nil, err
	}
	return messageRecordsFromDB(rows)
}

func messageRecordsFromDB(rows []messagedb.Message) ([]storage.Message, error) {
	records := make([]storage.Message, 0, len(rows))
	for _, row := range rows {
		record, err := messageFromDB(row)
		if err != nil {
			return nil, err
		}
		records = append(records, record)
	}
	return records, nil
}

func (s *Store) replaceMessagesLocked(id string, after int64, records []storage.Message) error {
	rows, err := messagedb.New(s.db).ListMessagesByThreadRange(context.Background(), messagedb.ListMessagesByThreadRangeParams{
		ThreadID: id, StartSeq: after + 1, BeforeSeq: 0, ChatOnly: false,
	})
	if err != nil {
		return err
	}
	existing, err := messageRecordsFromDB(rows)
	if err != nil {
		return err
	}
	tx, err := s.db.BeginTx(context.Background(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	messageq := messagedb.New(tx)
	threadq := threaddb.New(tx)
	if err := messageq.DeleteMessagesAfter(context.Background(), messagedb.DeleteMessagesAfterParams{ThreadID: id, AfterSeq: after}); err != nil {
		return err
	}
	now := time.Now().UTC()
	for i, record := range records {
		record.ThreadID = id
		record.Seq = after + int64(i+1)
		// Already-stored rows keep their timestamps and writers; only new rows
		// are stamped.
		if i < len(existing) && existing[i].Seq == record.Seq && existing[i].Role == record.Role {
			record.CreatedAt = existing[i].CreatedAt
			record.FromUser = existing[i].FromUser && record.Content == existing[i].Content
			record = storage.MergeDurableBlocks(record, existing[i])
			if record.Content == existing[i].Content {
				record.ProviderInput = existing[i].ProviderInput
			}
		} else if record.CreatedAt.IsZero() {
			record.CreatedAt = now.Add(time.Duration(i+1) * time.Millisecond)
		}
		if err := insertMessage(messageq, record); err != nil {
			return err
		}
	}
	if err := threadq.TouchThread(context.Background(), threaddb.TouchThreadParams{UpdatedAtMs: timeToMs(now), ID: id}); err != nil {
		return err
	}
	if err := threadq.AdvanceTranscriptRevision(context.Background(), id); err != nil {
		return err
	}
	return tx.Commit()
}

func insertMessage(q *messagedb.Queries, record storage.Message) error {
	var input []byte
	if record.ProviderInput != nil {
		payload, err := json.Marshal(record.ProviderInput)
		if err != nil {
			return err
		}
		input = payload
	}
	blocks, err := marshalBlocks(record.Blocks)
	if err != nil {
		return err
	}
	return q.InsertMessage(context.Background(), messagedb.InsertMessageParams{
		ThreadID:      record.ThreadID,
		Seq:           record.Seq,
		Role:          record.Role,
		Content:       record.Content,
		Reasoning:     nullDBString(record.Reasoning),
		Blocks:        blocks,
		CreatedAtMs:   timeToMs(record.CreatedAt),
		FromUser:      boolInt(record.FromUser),
		ProviderInput: input,
	})
}

func messageFromDB(row messagedb.Message) (storage.Message, error) {
	blocks, err := unmarshalBlocks(row.Blocks)
	if err != nil {
		return storage.Message{}, err
	}
	var input *prompt.Input
	if len(row.ProviderInput) > 0 {
		input = new(prompt.Input)
		if err := json.Unmarshal(row.ProviderInput, input); err != nil {
			return storage.Message{}, err
		}
	}
	return storage.Message{
		ProviderInput: input,
		ThreadID:      row.ThreadID,
		Seq:           row.Seq,
		Role:          row.Role,
		Content:       row.Content,
		Reasoning:     row.Reasoning.String,
		Blocks:        blocks,
		CreatedAt:     msToTime(row.CreatedAtMs),
		FromUser:      row.FromUser != 0,
	}, nil
}

func (s *Store) AdmitProviderInput(id string, input storage.Message) (int64, []provider.Message, map[string][]media.Ref, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	history, err := s.loadMessageRecords(id, false)
	if err != nil {
		return 0, nil, nil, err
	}
	messages, err := providerMessagesFromRecords(history, true)
	if err != nil {
		return 0, nil, nil, err
	}
	records := []storage.Message{input}
	if err := s.appendMessageRecordsLocked(id, records, time.Now().UTC()); err != nil {
		return 0, nil, nil, err
	}
	s.mirrorMessageRecords(id, records)
	return records[0].Seq, messages, storage.MediaRefsByToolCall(history), nil
}

func (s *Store) SaveProviderTail(id string, after, expectedLast int64, messages []provider.Message, reasoning map[int]string, refs map[string][]media.Ref) (int64, error) {
	records, err := recordsFromProviderMessagesWithReasoningAndMedia(messages, reasoning, refs, time.Now().UTC())
	if err != nil {
		return 0, err
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	next, err := messagedb.New(s.db).NextMessageSeq(context.Background(), id)
	if err != nil {
		return 0, err
	}
	if next != expectedLast+1 {
		return 0, fmt.Errorf("thread %s changed since its provider input was admitted", id)
	}
	if err := s.replaceMessagesLocked(id, after, records); err != nil {
		return 0, err
	}
	if s.exportMirror != nil {
		if visible, err := s.LoadMessages(id); err == nil {
			s.mirrorMessages(id, visible)
		}
	}
	return after + int64(len(records)), nil
}

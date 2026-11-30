package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"

	"github.com/wins/jaz/backend/internal/sessionevents"
	"github.com/wins/jaz/backend/internal/storage"
	"github.com/wins/jaz/backend/internal/storage/sqlite/generated/eventdb"
	"github.com/wins/jaz/backend/internal/storage/sqlite/generated/messagedb"
	"github.com/wins/jaz/backend/internal/storage/sqlite/generated/threaddb"
)

func (s *Store) canonicalHistory(ctx context.Context, id string, request storage.TranscriptPageRequest) (storage.TranscriptPage, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return storage.TranscriptPage{}, err
	}
	defer tx.Rollback()

	page := storage.TranscriptPage{}
	page.HistoryRevision, err = threaddb.New(tx).GetTranscriptRevision(ctx, id)
	if err != nil {
		return page, err
	}
	if (request.HistoryRevision > 0 || request.AfterSeq != nil) && page.HistoryRevision != request.HistoryRevision {
		return page, storage.ErrTranscriptChanged
	}
	events := eventdb.New(tx)
	page.ServerHead, err = events.CanonicalHistoryHead(ctx, id)
	if err != nil {
		return page, err
	}
	var window []eventdb.TranscriptWindow
	if request.AfterSeq != nil {
		after := *request.AfterSeq
		if after > page.ServerHead {
			return page, storage.ErrTranscriptChanged
		}
		if after == page.ServerHead {
			page.Unchanged = true
			return page, nil
		}
		window, err = events.CanonicalHistoryDelta(ctx, eventdb.CanonicalHistoryDeltaParams{
			ThreadID: id, AfterSeq: after, LimitCount: int64(request.Limit + 1), ChatOnly: request.ChatOnly,
		})
	} else {
		before := request.BeforeSeq
		if before == 0 {
			before = math.MaxInt64
		}
		window, err = events.CanonicalHistoryWindow(ctx, eventdb.CanonicalHistoryWindowParams{
			ThreadID: id, BeforeSeq: before, LimitCount: int64(request.Limit + 1), ChatOnly: request.ChatOnly,
		})
	}
	if err != nil {
		return page, err
	}
	seqs := make([]int64, 0, min(request.Limit, len(window)))
	bytes := int64(0)
	for i, row := range window {
		if i == request.Limit || (i > 0 && bytes+row.Bytes > storage.MaxTranscriptPageBytes) {
			break
		}
		if row.Bytes > storage.MaxTranscriptPageBytes {
			return page, fmt.Errorf("history record %d exceeds the transcript byte limit", row.Seq)
		}
		seqs = append(seqs, row.Seq)
		bytes += row.Bytes
	}
	if request.AfterSeq != nil {
		page.ReplayCursor = page.ServerHead
		if len(seqs) > 0 {
			page.OldestSeq = seqs[0]
			if len(seqs) < len(window) {
				page.ReplayCursor = seqs[len(seqs)-1]
			}
		}
	} else {
		page.HasEarlier = len(seqs) < len(window)
		if len(seqs) > 0 {
			page.OldestSeq = seqs[len(seqs)-1]
			page.ReplayCursor = seqs[0]
		}
		if request.BeforeSeq == 0 {
			page.ReplayCursor = page.ServerHead
		}
	}
	page.LatestEventSeq = page.ReplayCursor

	rows, err := messagedb.New(tx).CanonicalHistoryMessages(ctx, messagedb.CanonicalHistoryMessagesParams{
		ThreadID: id, Seqs: seqs,
	})
	if err != nil {
		return page, err
	}
	for _, row := range rows {
		message, err := messageFromDB(messagedb.Message(row))
		if err != nil {
			return page, err
		}
		page.Messages = append(page.Messages, message)
	}
	if request.ChatOnly && request.BeforeSeq == 0 {
		status, err := events.CanonicalBotStatus(ctx, id)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return page, err
		}
		inRange := request.AfterSeq == nil || (status.Seq > *request.AfterSeq && status.Seq <= page.ReplayCursor)
		if err == nil && inRange && status.Bytes <= storage.MaxTranscriptPageBytes-bytes {
			seqs = append(seqs, status.Seq)
		}
	}
	page.Events, err = readCanonicalEvents(ctx, events, id, seqs, request.ChatOnly)
	if err != nil {
		return page, err
	}
	return page, nil
}

func (s *Store) CanonicalEventHead(ctx context.Context, id string) (int64, error) {
	return eventdb.New(s.db).CanonicalHistoryHead(ctx, id)
}

func (s *Store) HasCanonicalMessagesInRange(ctx context.Context, id string, after, head int64) (bool, error) {
	if head <= after {
		return false, nil
	}
	return eventdb.New(s.db).HasCanonicalMessagesInRange(ctx, eventdb.HasCanonicalMessagesInRangeParams{
		ThreadID: id, AfterSeq: after, HeadSeq: head,
	})
}

func (s *Store) LoadCanonicalEvents(ctx context.Context, id string, after, head int64) ([]sessionevents.Event, int64, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, after, err
	}
	defer tx.Rollback()

	queries := eventdb.New(tx)
	window, err := queries.CanonicalReplayWindow(ctx, eventdb.CanonicalReplayWindowParams{
		ThreadID: id, AfterSeq: after, HeadSeq: head,
	})
	if err != nil {
		return nil, after, err
	}
	if len(window) == 0 {
		return nil, head, nil
	}
	seqs := make([]int64, 0, len(window))
	var bytes int64
	for _, row := range window {
		if len(seqs) > 0 && bytes+row.Bytes > storage.MaxTranscriptEventBytes {
			break
		}
		seqs = append(seqs, row.Seq)
		bytes += row.Bytes
	}
	events, err := readCanonicalEvents(ctx, queries, id, seqs, false)
	return events, seqs[len(seqs)-1], err
}

func readCanonicalEvents(ctx context.Context, queries *eventdb.Queries, id string, seqs []int64, chatOnly bool) ([]sessionevents.Event, error) {
	rows, err := queries.CanonicalHistoryEvents(ctx, eventdb.CanonicalHistoryEventsParams{ThreadID: id, Seqs: seqs})
	if err != nil {
		return nil, err
	}
	events := make([]sessionevents.Event, 0, len(rows))
	for _, row := range rows {
		event, err := eventFromDBFields(row.ThreadID, row.SourceSeq, row.ProjectionKey, row.ProjectionOp, row.Type, row.Content, row.Acp, row.Plan, row.Permission, row.CreatedAtMs)
		if err != nil {
			return nil, err
		}
		if chatOnly && event.Artifact != nil && !event.Artifact.Presented {
			visible, err := queries.ArtifactChatVisibility(ctx, eventdb.ArtifactChatVisibilityParams{ThreadID: id, Seq: row.SourceSeq})
			if err != nil {
				return nil, err
			}
			event.Artifact.Presented = visible != 0
		}
		if event.ProjectionKey == "" {
			event.SourceSeq = row.SourceSeq
		}
		event.Seq = row.Seq
		events = append(events, event)
	}
	return events, nil
}

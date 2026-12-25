package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/eventdb"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/messagedb"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/threaddb"
	"github.com/gluonfield/jaz/protocol"
)

const (
	transcriptEventPageRows  = 256
	transcriptEventPageBytes = storage.MaxTranscriptEventBytes
)

func (s *Store) LoadTranscriptSession(ctx context.Context, ref string) (storage.Session, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return storage.Session{}, fmt.Errorf("session id or slug is required")
	}
	row, err := threaddb.New(s.db).GetSession(ctx, ref)
	if err == sql.ErrNoRows {
		return storage.Session{}, fmt.Errorf("%w: %s", storage.ErrSessionNotFound, ref)
	}
	if err != nil {
		return storage.Session{}, err
	}
	return sessionFromDB(row)
}

func (s *Store) LoadTranscriptPage(ctx context.Context, id string, request storage.TranscriptPageRequest) (storage.TranscriptPage, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return storage.TranscriptPage{}, err
	}
	defer tx.Rollback()
	checkpoint, err := threaddb.New(tx).GetTranscriptCheckpoint(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return storage.TranscriptPage{}, storage.ErrSessionNotFound
	}
	if err != nil {
		return storage.TranscriptPage{}, err
	}
	if (request.HistoryRevision > 0 || request.AfterSeq != nil) && checkpoint.Revision != request.HistoryRevision {
		return storage.TranscriptPage{}, storage.ErrTranscriptChanged
	}
	page := storage.TranscriptPage{HistoryCursor: protocol.HistoryCursor{HistoryRevision: checkpoint.Revision, ServerHead: checkpoint.Head}}
	if request.Limit > 0 {
		return canonicalHistory(ctx, tx, id, request, page)
	}
	return turnHistory(ctx, tx, id, request, page)
}

func turnHistory(ctx context.Context, tx *sql.Tx, id string, request storage.TranscriptPageRequest, page storage.TranscriptPage) (storage.TranscriptPage, error) {
	if request.Turns <= 0 {
		return storage.TranscriptPage{}, fmt.Errorf("turn count must be positive")
	}
	if (request.BeforeMessageSeq > 0 || request.BeforeEventSeq > 0) && request.HistoryRevision <= 0 {
		return storage.TranscriptPage{}, fmt.Errorf("history revision is required with a transcript cursor")
	}
	messages := messagedb.New(tx)
	events := eventdb.New(tx)
	var err error
	if request.ChatOnly && request.HistoryRevision == 0 {
		page.HistoryTargetEventSeq, err = events.BotChatPageTarget(ctx, eventdb.BotChatPageTargetParams{
			ThreadID: id, Turns: int64(request.Turns),
		})
		if err != nil {
			return storage.TranscriptPage{}, err
		}
	}
	var eventRows []eventdb.ListSessionEventPageRow
	eventsMore := false
	if request.HistoryRevision == 0 || request.BeforeEventSeq > 0 {
		eventRows, eventsMore, err = loadTranscriptEventRows(ctx, events, id, request)
		if err != nil {
			return storage.TranscriptPage{}, err
		}
	}
	messageHasEarlier := false
	if request.HistoryRevision == 0 || request.BeforeMessageSeq > 0 {
		boundaries, loadErr := messages.ListUserMessageBoundaries(ctx, messagedb.ListUserMessageBoundariesParams{
			ThreadID: id, BeforeSeq: request.BeforeMessageSeq, ChatOnly: request.ChatOnly, LimitCount: int64(request.Turns + 1),
		})
		if loadErr != nil {
			return storage.TranscriptPage{}, loadErr
		}
		messageHasEarlier = len(boundaries) > request.Turns
		messageStart := int64(0)
		if messageHasEarlier {
			messageStart = boundaries[request.Turns-1].Seq
		}
		baseStart := messageStart
		messageRows, loadErr := messages.ListMessageRangeSizes(ctx, messagedb.ListMessageRangeSizesParams{
			ThreadID: id, StartSeq: messageStart, BeforeSeq: request.BeforeMessageSeq, ChatOnly: request.ChatOnly,
		})
		if loadErr != nil {
			return storage.TranscriptPage{}, loadErr
		}
		eventOwner := int64(0)
		if !request.ChatOnly && len(eventRows) > 0 {
			owner, ownerErr := messages.LatestUserMessageBeforeEvent(ctx, messagedb.LatestUserMessageBeforeEventParams{
				ThreadID: id, CreatedAtMs: eventRows[len(eventRows)-1].CreatedAtMs,
			})
			if ownerErr != nil && ownerErr != sql.ErrNoRows {
				return storage.TranscriptPage{}, ownerErr
			}
			if ownerErr == nil {
				eventOwner = owner.Seq
			}
		}
		alignedStart := eventAlignedMessageStart(messageRows, messageStart, eventOwner)
		eventAligned := alignedStart > messageStart
		var truncated bool
		messageStart, truncated, err = boundedTranscriptMessageStart(messageRows, alignedStart)
		messageHasEarlier = messageHasEarlier || truncated || messageStart > baseStart
		if err == nil {
			err = loadTranscriptMessages(ctx, messages, id, messageStart, request, &page)
		}
		if err != nil {
			return storage.TranscriptPage{}, fmt.Errorf("load transcript cursor: %w", err)
		}
		if eventAligned && messageStart > 0 {
			startAt, loadErr := messages.GetMessageTime(ctx, messagedb.GetMessageTimeParams{
				ThreadID: id, Seq: messageStart,
			})
			if loadErr != nil {
				return storage.TranscriptPage{}, loadErr
			}
			for len(eventRows) > 1 && eventRows[len(eventRows)-1].CreatedAtMs < startAt {
				eventRows = eventRows[:len(eventRows)-1]
				eventsMore = true
			}
		}
		if messageHasEarlier {
			page.BeforeMessageSeq = messageStart
		} else {
			page.BeforeMessageSeq = 0
		}
	}
	page.Events = make([]sessionevents.Event, 0, len(eventRows))
	for i := len(eventRows) - 1; i >= 0; i-- {
		row := eventRows[i]
		event, decodeErr := eventFromDBFields(row.ThreadID, row.Seq, row.ProjectionKey, row.ProjectionOp, row.Type, row.Content, row.Acp, row.Plan, row.Permission, row.CreatedAtMs)
		if decodeErr != nil {
			return storage.TranscriptPage{}, decodeErr
		}
		if request.ChatOnly {
			keep, err := projectChatArtifact(ctx, events, &event)
			if err != nil {
				return storage.TranscriptPage{}, err
			}
			if !keep {
				continue
			}
		}
		page.Events = append(page.Events, event)
	}
	if eventsMore && len(eventRows) > 0 {
		page.BeforeEventSeq = eventRows[len(eventRows)-1].Seq
	}
	page.HasEarlier = eventsMore || messageHasEarlier
	page.LatestEventSeq, err = events.LatestSessionEventSeq(ctx, id)
	if err != nil {
		return storage.TranscriptPage{}, err
	}
	return page, nil
}

func projectChatArtifact(ctx context.Context, queries *eventdb.Queries, event *sessionevents.Event) (bool, error) {
	if event.Type != "acp_tool" && (event.Artifact == nil || event.Artifact.Presented) {
		return true, nil
	}
	visible, err := queries.ArtifactChatVisibility(ctx, eventdb.ArtifactChatVisibilityParams{ThreadID: event.SessionID, Seq: event.Seq})
	if err != nil {
		return false, err
	}
	if event.Artifact != nil {
		event.Artifact.Presented = visible != 0
		return true, nil
	}
	if visible == 0 {
		return false, nil
	}
	call := event.ACP.ToolCalls[0]
	event.Content = ""
	event.ACP = &sessionevents.ACPEvent{
		ID: event.SessionID,
		ToolCalls: []sessionevents.ACPToolCall{{
			ID: call.ID, ToolName: protocol.ToolCreateArtifact, Status: call.Status, RawOutput: call.RawOutput,
		}},
	}
	return true, nil
}

func loadTranscriptEventRows(
	ctx context.Context,
	events *eventdb.Queries,
	id string,
	request storage.TranscriptPageRequest,
) ([]eventdb.ListSessionEventPageRow, bool, error) {
	beforeSeq := request.BeforeEventSeq
	if beforeSeq == 0 {
		beforeSeq = math.MaxInt64
	}
	startSeq := int64(0)
	if request.ChatOnly {
		var err error
		startSeq, err = events.BotChatPageStart(ctx, eventdb.BotChatPageStartParams{
			ThreadID: id, BeforeSeq: beforeSeq, Turns: int64(request.Turns),
		})
		if err != nil {
			return nil, false, err
		}
	}
	sizes, err := events.ListSessionEventPageSizes(ctx, eventdb.ListSessionEventPageSizesParams{
		ThreadID: id, BeforeSeq: beforeSeq, StartSeq: startSeq, LimitCount: int64(transcriptEventPageRows + 1), ChatOnly: request.ChatOnly,
	})
	if err != nil {
		return nil, false, err
	}
	selected := 0
	selectedBytes := int64(0)
	for selected < len(sizes) && selected < transcriptEventPageRows {
		if sizes[selected].Bytes > transcriptEventPageBytes {
			return nil, false, fmt.Errorf("session event %d is %d bytes; limit is %d", sizes[selected].Seq, sizes[selected].Bytes, transcriptEventPageBytes)
		}
		if selectedBytes+sizes[selected].Bytes > transcriptEventPageBytes {
			break
		}
		selectedBytes += sizes[selected].Bytes
		selected++
	}
	rows, err := events.ListSessionEventPage(ctx, eventdb.ListSessionEventPageParams{
		ThreadID: id, BeforeSeq: beforeSeq, StartSeq: startSeq, LimitCount: int64(selected), ChatOnly: request.ChatOnly,
	})
	return rows, startSeq > 0 || len(sizes) > selected, err
}

// ACP events replace assistant message rows for some turns. Return the earliest
// suffix whose turns preceding the loaded event owner all have assistant rows.
func eventAlignedMessageStart(rows []messagedb.ListMessageRangeSizesRow, startSeq, eventOwnerSeq int64) int64 {
	if eventOwnerSeq > startSeq {
		openUser := int64(0)
		answered := false
		ownerSeen := false
		for i := len(rows) - 1; i >= 0; i-- {
			row := rows[i]
			if row.Seq > eventOwnerSeq {
				break
			}
			switch row.Role {
			case "user":
				if openUser > 0 && !answered {
					startSeq = row.Seq
				}
				openUser = row.Seq
				answered = false
				ownerSeen = row.Seq == eventOwnerSeq
			case "assistant":
				answered = openUser > 0
			}
			if ownerSeen {
				break
			}
		}
		if !ownerSeen && openUser > 0 && openUser < eventOwnerSeq && !answered {
			startSeq = eventOwnerSeq
		}
	}
	return startSeq
}

func boundedTranscriptMessageStart(rows []messagedb.ListMessageRangeSizesRow, startSeq int64) (int64, bool, error) {
	bytes := int64(0)
	acceptedStart := int64(0)
	for _, row := range rows {
		if row.Seq < startSeq {
			break
		}
		if row.Bytes > storage.MaxTranscriptMessageBytes {
			return 0, false, fmt.Errorf("message %d is %d bytes; limit is %d", row.Seq, row.Bytes, storage.MaxTranscriptMessageBytes)
		}
		if bytes+row.Bytes > storage.MaxTranscriptMessageBytes {
			if acceptedStart == 0 {
				return 0, false, fmt.Errorf("latest transcript turn exceeds %d bytes", storage.MaxTranscriptMessageBytes)
			}
			return acceptedStart, true, nil
		}
		bytes += row.Bytes
		if row.Role == "user" {
			acceptedStart = row.Seq
		}
	}
	return startSeq, false, nil
}

func loadTranscriptMessages(ctx context.Context, messages *messagedb.Queries, id string, startSeq int64, request storage.TranscriptPageRequest, page *storage.TranscriptPage) error {
	rows, err := messages.ListMessagesByThreadRange(ctx, messagedb.ListMessagesByThreadRangeParams{
		ThreadID: id, StartSeq: startSeq, BeforeSeq: request.BeforeMessageSeq, ChatOnly: request.ChatOnly,
	})
	if err != nil {
		return err
	}
	page.Messages = make([]storage.Message, 0, len(rows))
	for _, row := range rows {
		record, decodeErr := messageFromDB(row)
		if decodeErr != nil {
			return decodeErr
		}
		page.Messages = append(page.Messages, record)
	}
	return nil
}

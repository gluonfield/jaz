package sqlite

import (
	"context"
	"database/sql"
	stdjson "encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/gluonfield/jaz/backend/internal/goal"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/botdb"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/eventdb"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/threaddb"
)

func (s *Store) LoadSessionEvents(id string) ([]sessionevents.Event, error) {
	return s.loadSessionEvents(id)
}

func (s *Store) LoadSessionEventsAfter(id string, afterSeq int64) ([]sessionevents.Event, error) {
	if afterSeq <= 0 {
		return s.LoadSessionEvents(id)
	}
	return s.loadSessionEventsAfter(id, afterSeq)
}

func (s *Store) LoadSessionOverviewEvents(id string) ([]sessionevents.Event, error) {
	rows, err := eventdb.New(s.db).ListOverviewEvents(context.Background(), id)
	if err != nil {
		return nil, err
	}
	events := make([]sessionevents.Event, 0, len(rows))
	for _, row := range rows {
		event, err := eventFromDBFields(row.ThreadID, row.Seq, row.ProjectionKey, row.ProjectionOp, row.Type, row.Content, row.Acp, row.Plan, row.Permission, row.CreatedAtMs)
		if err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	return sessionevents.CompactTranscript(events), nil
}

func (s *Store) LoadLatestACPTurn(ctx context.Context, id string) ([]sessionevents.Event, error) {
	rows, err := eventdb.New(s.db).ListLatestACPTurn(ctx, id)
	if err != nil {
		return nil, err
	}
	events := make([]sessionevents.Event, 0, len(rows))
	for _, row := range rows {
		event, decodeErr := eventFromDBFields(row.ThreadID, row.Seq, row.ProjectionKey, row.ProjectionOp, row.Type, row.Content, row.Acp, row.Plan, row.Permission, row.CreatedAtMs)
		if decodeErr != nil {
			return nil, decodeErr
		}
		events = append(events, event)
	}
	return sessionevents.CompactTranscript(events), nil
}

// LoadArtifacts returns the newest artifacts the threads presented, up to
// limit.
func (s *Store) LoadArtifacts(ctx context.Context, threadIDs []string, limit int) ([]sessionevents.Event, error) {
	if len(threadIDs) == 0 {
		return nil, nil
	}
	rows, err := eventdb.New(s.db).ListThreadsArtifacts(ctx, eventdb.ListThreadsArtifactsParams{ThreadIds: threadIDs, Limit: int64(limit)})
	if err != nil {
		return nil, err
	}
	events := make([]sessionevents.Event, 0, len(rows))
	for _, row := range rows {
		event, err := eventFromDBFields(row.ThreadID, row.Seq, row.ProjectionKey, row.ProjectionOp, row.Type, row.Content, row.Acp, row.Plan, row.Permission, row.CreatedAtMs)
		if err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	return events, nil
}

// LoadLatestSessionEvent returns the thread's newest event of eventType.
func (s *Store) LoadLatestSessionEvent(id, eventType string) (sessionevents.Event, bool, error) {
	row, err := eventdb.New(s.db).LatestSessionEventOfType(context.Background(), eventdb.LatestSessionEventOfTypeParams{ThreadID: id, Type: eventType})
	if errors.Is(err, sql.ErrNoRows) {
		return sessionevents.Event{}, false, nil
	}
	if err != nil {
		return sessionevents.Event{}, false, err
	}
	event, err := eventFromDBFields(row.ThreadID, row.Seq, row.ProjectionKey, row.ProjectionOp, row.Type, row.Content, row.Acp, row.Plan, row.Permission, row.CreatedAtMs)
	return event, err == nil, err
}

// LoadLatestBotMessage returns the newest message botID posted in the thread.
func (s *Store) LoadLatestBotMessage(threadID, botID string) (sessionevents.Event, bool, error) {
	row, err := eventdb.New(s.db).LatestBotRoomMessage(context.Background(), eventdb.LatestBotRoomMessageParams{ThreadID: threadID, BotID: botID})
	if errors.Is(err, sql.ErrNoRows) {
		return sessionevents.Event{}, false, nil
	}
	if err != nil {
		return sessionevents.Event{}, false, err
	}
	event, err := eventFromDBFields(row.ThreadID, row.Seq, row.ProjectionKey, row.ProjectionOp, row.Type, row.Content, row.Acp, row.Plan, row.Permission, row.CreatedAtMs)
	return event, err == nil, err
}

func (s *Store) AppendSessionEvents(id string, events ...sessionevents.Event) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	return s.appendSessionEventBatch(id, nil, nil, events...)
}

// DeliverMessage appends a bot's message to a thread and closes as done the
// commitments it delivers, together or not at all; it returns the stored
// event.
func (s *Store) DeliverMessage(event sessionevents.Event, closes []int64) (sessionevents.Event, error) {
	events := []sessionevents.Event{event}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	err := s.appendSessionEventBatch(event.SessionID, closes, nil, events...)
	return events[0], err
}

func (s *Store) AskCommitment(commitment storage.Commitment, event sessionevents.Event) (sessionevents.Event, error) {
	message := event.Type == sessionevents.TypeRoomMessage && event.RoomMessage != nil && event.RoomMessage.Speaker == "bot" && event.RoomMessage.Text != ""
	form := event.Type == "permission_request" && event.Permission != nil && event.Permission.SessionID == commitment.BotID && event.Permission.QuestionOpen()
	if event.SessionID != commitment.BotID || !(message || form) {
		return sessionevents.Event{}, errors.New("a task question must be delivered in its bot's chat")
	}
	commitment.Status = storage.CommitmentWaitingForUser
	events := []sessionevents.Event{event}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if form {
		ids, err := botdb.New(s.db).CommitmentWorkerIDs(context.Background(), commitment.ID)
		if err != nil {
			return sessionevents.Event{}, err
		}
		if err := event.Permission.BindWorker(ids); err != nil {
			return sessionevents.Event{}, err
		}
	}
	err := s.appendSessionEventBatch(event.SessionID, nil, &commitment, events...)
	return events[0], err
}

func (s *Store) UpdateSessionGoal(id string, previous, next *goal.State) (sessionevents.Event, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	session, err := s.loadSession(id)
	if err != nil {
		return sessionevents.Event{}, err
	}
	event, err := storage.GoalMutationEvent(session, previous, next)
	if err != nil {
		return sessionevents.Event{}, err
	}
	events := []sessionevents.Event{event}
	err = s.appendSessionEventBatch(session.ID, nil, nil, events...)
	return events[0], err
}

func (s *Store) appendSessionEventBatch(id string, closes []int64, change *storage.Commitment, events ...sessionevents.Event) error {
	if len(events) == 0 {
		return nil
	}
	now := time.Now().UTC()
	goalProjection, err := storage.GoalProjectionFromEvents(events...)
	if err != nil {
		return err
	}
	goalRaw := ""
	if goalProjection.Seen {
		goalRaw, err = storage.MarshalGoalState(goalProjection.State)
		if err != nil {
			return err
		}
	}
	expanded, last := sessionevents.SplitTextEvents(events, storage.MaxTextEventBytes)
	compactionPending, appendErr := s.appendSessionEvents(context.Background(), id, now, goalProjection.Seen, goalRaw, expanded, closes, change)
	if appendErr != nil {
		return appendErr
	}
	for i := range events {
		stored := expanded[last[i]]
		events[i].Seq = stored.Seq
		events[i].At = stored.At
		events[i].SessionID = stored.SessionID
		events[i].ProjectionKey = stored.ProjectionKey
		events[i].ProjectionOp = stored.ProjectionOp
		if stored.Type == sessionevents.TypeProviderSubagent {
			events[i].ProviderSubagent = stored.ProviderSubagent
			events[i].Content = stored.Content
		}
	}
	if compactionPending {
		s.notifySessionEventCompaction()
	}
	if goalProjection.Seen {
		if session, loadErr := s.LoadSession(id); loadErr == nil {
			s.mirrorSession(session)
		}
	}
	return nil
}

func (s *Store) appendSessionEvents(ctx context.Context, id string, now time.Time, goalSeen bool, goalRaw string, events []sessionevents.Event, closes []int64, change *storage.Commitment) (bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	pending, err := appendSessionEventsIn(ctx, tx, id, now, goalSeen, goalRaw, events, closes, change)
	if err != nil {
		return false, err
	}
	return pending, tx.Commit()
}

func appendSessionEventsIn(ctx context.Context, tx *sql.Tx, id string, now time.Time, goalSeen bool, goalRaw string, events []sessionevents.Event, closes []int64, change *storage.Commitment) (bool, error) {
	eventq := eventdb.New(tx)
	threadq := threaddb.New(tx)
	var compactionPending int64
	historyChanged := false
	nextSeq, err := eventq.NextSessionEventSeq(ctx, id)
	if err != nil {
		return false, err
	}
	// Mutate in place so callers see the assigned Seq/At after the append.
	for i := range events {
		if events[i].SessionID == "" {
			events[i].SessionID = id
		}
		if events[i].At.IsZero() {
			events[i].At = now
		}
		if events[i].Seq == 0 {
			events[i].Seq = nextSeq
		} else if events[i].Seq < nextSeq {
			// An explicit sequence can replace a row without moving the history head.
			historyChanged = true
		}
		nextSeq = max(nextSeq, events[i].Seq+1)
		events[i] = sessionevents.EnsureStatelessProjection(events[i])
		if sessionevents.NeedsStorageCompaction(events[i]) {
			compactionPending = 1
		}
		coalesceKey := sessionevents.StorageCoalesceKey(events[i])
		if coalesceKey != "" {
			if sessionevents.NeedsProviderSubagentSnapshot(events[i]) {
				previous, loadErr := eventq.GetSessionEventByCoalesceKey(ctx, eventdb.GetSessionEventByCoalesceKeyParams{
					ThreadID:    events[i].SessionID,
					CoalesceKey: coalesceKey,
				})
				if loadErr == nil {
					stored, decodeErr := eventFromDBFields(previous.ThreadID, previous.Seq, previous.ProjectionKey, previous.ProjectionOp, previous.Type, previous.Content, previous.Acp, previous.Plan, previous.Permission, previous.CreatedAtMs)
					if decodeErr != nil {
						return false, decodeErr
					}
					events[i] = sessionevents.CompleteProviderSubagentSnapshot(stored, events[i])
				} else if !errors.Is(loadErr, sql.ErrNoRows) {
					return false, loadErr
				}
			}
			deleted, err := eventq.DeleteSessionEventByCoalesceKey(ctx, eventdb.DeleteSessionEventByCoalesceKeyParams{
				ThreadID:    events[i].SessionID,
				CoalesceKey: coalesceKey,
			})
			if err != nil {
				return false, err
			}
			historyChanged = historyChanged || deleted > 0
		}
		if err := insertSessionEvent(ctx, eventq, events[i], coalesceKey); err != nil {
			return false, err
		}
	}
	if slices.ContainsFunc(events, sessionevents.Event.Delivers) {
		if err := threadq.MarkTurnShown(ctx, id); err != nil {
			return false, err
		}
	}
	if err := closeDelivered(ctx, tx, closes, now); err != nil {
		return false, err
	}
	if change != nil && change.Status != storage.CommitmentWaitingForUser {
		if err := transitionCommitment(ctx, tx, *change); err != nil {
			return false, err
		}
	} else if change != nil {
		if _, err := updateCommitment(ctx, tx, *change, events[len(events)-1].Seq); err != nil {
			return false, err
		}
	}
	if goalSeen {
		err = threadq.UpdateGoal(ctx, threaddb.UpdateGoalParams{Goal: goalRaw, UpdatedAtMs: timeToMs(now), ID: id})
	} else {
		err = threadq.TouchThread(ctx, threaddb.TouchThreadParams{UpdatedAtMs: timeToMs(now), ID: id})
	}
	if err != nil {
		return false, err
	}
	if err := eventq.AdvanceSessionEventRevision(ctx, eventdb.AdvanceSessionEventRevisionParams{
		CompactionPending: compactionPending,
		ThreadID:          id,
	}); err != nil {
		return false, err
	}
	if historyChanged {
		if err := threadq.AdvanceTranscriptRevision(ctx, id); err != nil {
			return false, err
		}
	}
	return compactionPending != 0, nil
}

func (s *Store) loadSessionEvents(id string) ([]sessionevents.Event, error) {
	rows, err := eventdb.New(s.db).ListSessionEvents(context.Background(), id)
	if err != nil {
		return nil, err
	}
	events := make([]sessionevents.Event, 0, len(rows))
	for _, row := range rows {
		event, err := eventFromDB(row)
		if err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	return events, nil
}

func (s *Store) loadSessionEventsAfterTime(id string, afterMs int64) ([]sessionevents.Event, error) {
	rows, err := eventdb.New(s.db).ListSessionEventsAfterTime(context.Background(), eventdb.ListSessionEventsAfterTimeParams{
		ThreadID: id,
		AfterMs:  afterMs,
	})
	if err != nil {
		return nil, err
	}
	events := make([]sessionevents.Event, 0, len(rows))
	for _, row := range rows {
		event, err := eventFromDBFields(row.ThreadID, row.Seq, row.ProjectionKey, row.ProjectionOp, row.Type, row.Content, row.Acp, row.Plan, row.Permission, row.CreatedAtMs)
		if err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	return events, nil
}

func (s *Store) loadSessionEventsAfter(id string, afterSeq int64) ([]sessionevents.Event, error) {
	rows, err := eventdb.New(s.db).ListSessionEventsAfter(context.Background(), eventdb.ListSessionEventsAfterParams{
		ThreadID: id,
		AfterSeq: afterSeq,
	})
	if err != nil {
		return nil, err
	}
	events := make([]sessionevents.Event, 0, len(rows))
	for _, row := range rows {
		event, err := eventAfterFromDB(row)
		if err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	return events, nil
}

func marshalSessionEventRecord(event sessionevents.Event, coalesceKey string) (eventdb.UpsertSessionEventParams, error) {
	rawACP, err := marshalOptionalJSON(event.ACP)
	if err != nil {
		return eventdb.UpsertSessionEventParams{}, err
	}
	rawPermission, err := marshalOptionalJSON(event.Permission)
	if err != nil {
		return eventdb.UpsertSessionEventParams{}, err
	}
	rawPlan, err := marshalOptionalJSON(event.Plan)
	if err != nil {
		return eventdb.UpsertSessionEventParams{}, err
	}
	if size := sessionEventFieldSize(sessionevents.StoredPayload(event), rawACP, rawPlan, rawPermission); size > storage.MaxSessionEventBytes {
		return eventdb.UpsertSessionEventParams{}, fmt.Errorf("session event is %d bytes; limit is %d", size, storage.MaxSessionEventBytes)
	}
	return eventdb.UpsertSessionEventParams{
		ThreadID:      event.SessionID,
		Seq:           event.Seq,
		CoalesceKey:   coalesceKey,
		ProjectionKey: event.ProjectionKey,
		ProjectionOp:  string(event.ProjectionOp),
		Type:          event.Type,
		Content:       sessionevents.StoredPayload(event),
		Acp:           rawACP,
		Plan:          rawPlan,
		Permission:    rawPermission,
		CreatedAtMs:   timeToMs(event.At),
	}, nil
}

func insertSessionEvent(ctx context.Context, q *eventdb.Queries, event sessionevents.Event, coalesceKey string) error {
	params, err := marshalSessionEventRecord(event, coalesceKey)
	if err != nil {
		return err
	}
	return q.UpsertSessionEvent(ctx, params)
}

func updateSessionEvent(ctx context.Context, q *eventdb.Queries, event sessionevents.Event, coalesceKey string) error {
	params, err := marshalSessionEventRecord(event, coalesceKey)
	if err != nil {
		return err
	}
	updated, err := q.UpdateSessionEvent(ctx, eventdb.UpdateSessionEventParams{
		CoalesceKey:   params.CoalesceKey,
		ProjectionKey: params.ProjectionKey,
		ProjectionOp:  params.ProjectionOp,
		Type:          params.Type,
		Content:       params.Content,
		Acp:           params.Acp,
		Plan:          params.Plan,
		Permission:    params.Permission,
		CreatedAtMs:   params.CreatedAtMs,
		ThreadID:      params.ThreadID,
		Seq:           params.Seq,
	})
	if err != nil {
		return err
	}
	if updated == 0 {
		return fmt.Errorf("compacted session event %s/%d disappeared before update", params.ThreadID, params.Seq)
	}
	return nil
}

func eventFromDB(row eventdb.ListSessionEventsRow) (sessionevents.Event, error) {
	return eventFromDBFields(row.ThreadID, row.Seq, row.ProjectionKey, row.ProjectionOp, row.Type, row.Content, row.Acp, row.Plan, row.Permission, row.CreatedAtMs)
}

func eventAfterFromDB(row eventdb.ListSessionEventsAfterRow) (sessionevents.Event, error) {
	return eventFromDBFields(row.ThreadID, row.Seq, row.ProjectionKey, row.ProjectionOp, row.Type, row.Content, row.Acp, row.Plan, row.Permission, row.CreatedAtMs)
}

func eventFromDBFields(threadID string, seq int64, projectionKey, projectionOp, typ string, content string, acpRaw sql.NullString, planRaw sql.NullString, permissionRaw sql.NullString, createdAtMs int64) (sessionevents.Event, error) {
	event := sessionevents.Event{
		SessionID:     threadID,
		Seq:           seq,
		ProjectionKey: projectionKey,
		ProjectionOp:  sessionevents.ProjectionOp(projectionOp),
		Type:          typ,
		Content:       content,
		At:            msToTime(createdAtMs),
	}
	if acpRaw.Valid && acpRaw.String != "" && acpRaw.String != "null" {
		var acp sessionevents.ACPEvent
		if err := stdjson.Unmarshal([]byte(acpRaw.String), &acp); err != nil {
			return sessionevents.Event{}, err
		}
		event.ACP = &acp
	}
	if planRaw.Valid && planRaw.String != "" && planRaw.String != "null" {
		var plan sessionevents.PlanEvent
		if err := stdjson.Unmarshal([]byte(planRaw.String), &plan); err != nil {
			return sessionevents.Event{}, err
		}
		event.Plan = &plan
	}
	if permissionRaw.Valid && permissionRaw.String != "" && permissionRaw.String != "null" {
		var permission sessionevents.ACPPermission
		if err := stdjson.Unmarshal([]byte(permissionRaw.String), &permission); err != nil {
			return sessionevents.Event{}, err
		}
		event.Permission = &permission
	}
	sessionevents.NormalizeStoredPayload(&event)
	return event, nil
}

func marshalOptionalJSON(value any) (sql.NullString, error) {
	if value == nil {
		return sql.NullString{}, nil
	}
	data, err := stdjson.Marshal(value)
	if err != nil {
		return sql.NullString{}, err
	}
	// Typed nils marshal to "null", which round-trips into a bogus empty struct.
	if string(data) == "null" {
		return sql.NullString{}, nil
	}
	return sql.NullString{String: string(data), Valid: true}, nil
}

// LoadBotActivity returns the bot activity events in a thread from since on,
// oldest first.
func (s *Store) LoadBotActivity(id string, since time.Time) ([]sessionevents.Event, error) {
	rows, err := eventdb.New(s.db).ListBotActivityEvents(context.Background(), eventdb.ListBotActivityEventsParams{ThreadID: id, SinceMs: timeToMs(since)})
	if err != nil {
		return nil, err
	}
	events := make([]sessionevents.Event, 0, len(rows))
	for _, row := range rows {
		event, err := eventFromDBFields(row.ThreadID, row.Seq, row.ProjectionKey, row.ProjectionOp, row.Type, row.Content, row.Acp, row.Plan, row.Permission, row.CreatedAtMs)
		if err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	return events, nil
}

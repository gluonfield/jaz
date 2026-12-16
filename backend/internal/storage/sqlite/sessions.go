package sqlite

import (
	"cmp"
	"context"

	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/botdb"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/threaddb"
)

func (s *Store) CreateSession(input storage.CreateSession) (storage.Session, error) {
	s.writeMu.Lock()
	session, err := s.newSessionLocked(input)
	if err == nil {
		err = s.insertNewSessionLocked(session, input.Commitment, nil)
	}
	s.writeMu.Unlock()
	if err != nil {
		return storage.Session{}, err
	}
	s.mirrorSession(session)
	return session, nil
}

func (s *Store) newSessionLocked(input storage.CreateSession) (storage.Session, error) {
	now := time.Now().UTC()
	session := storage.Session{
		ID:              s.NewSessionID(),
		Slug:            input.Slug,
		Title:           input.Title,
		TitleLocked:     input.TitleLocked,
		ParentID:        input.ParentID,
		SpaceID:         input.SpaceID,
		Status:          storage.StatusIdle,
		Runtime:         firstNonEmpty(input.Runtime, storage.RuntimeACP),
		RuntimeRef:      input.RuntimeRef,
		ModelProvider:   input.ModelProvider,
		Model:           input.Model,
		ReasoningEffort: input.ReasoningEffort,
		SourceType:      input.SourceType,
		Archived:        input.SourceType == storage.SourceSwarmWorker,
		SourceID:        input.SourceID,
		WorkspaceID:     firstNonEmpty(input.WorkspaceID, storage.LocalWorkspaceID),
		CreatedAt:       now,
		UpdatedAt:       now,
		LastAttentionAt: now,
	}
	if session.Slug == "" {
		session.Slug = defaultSlug(session)
	}
	var err error
	session.Slug, err = s.uniqueSlugLocked(session.Slug, "")
	return session, err
}

// insertNewSessionLocked saves a new thread together with its link to the
// open commitment of its bot it serves, if any, which then waits on it.
func (s *Store) insertNewSessionLocked(session storage.Session, commitment int64, key *threaddb.InsertThreadCreationKeyParams) error {
	ctx := context.Background()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := insertSessionWithQueue(tx, session); err != nil {
		return err
	}
	if session.SpaceID != "" {
		if err := threaddb.New(tx).SetThreadSpace(ctx, threaddb.SetThreadSpaceParams{
			ID: session.ID, SpaceID: nullDBString(session.SpaceID),
		}); err != nil {
			return err
		}
	}
	if session.SourceType == storage.SourceBotWorker {
		if err := taskAdmission(ctx, botdb.New(tx), session.ID); err != nil {
			return err
		}
	}
	if commitment != 0 {
		if err := linkCommitmentThread(ctx, botdb.New(tx), session.SourceID, session.ID, commitment); err != nil {
			return err
		}
	}
	if key != nil && key.RequestKey != "" {
		if err := threaddb.New(tx).InsertThreadCreationKey(ctx, *key); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) EnsureSession(id string) error {
	if id == "" {
		return fmt.Errorf("session id is empty")
	}
	return nil
}

func (s *Store) LoadSession(ref string) (storage.Session, error) {
	return s.loadSession(ref)
}

func (s *Store) SaveSession(session storage.Session) error {
	s.writeMu.Lock()
	err := s.saveSessionLocked(session, true)
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	if current, err := s.LoadSession(session.ID); err == nil {
		s.mirrorSession(current)
	}
	if session.Status != storage.StatusRunning {
		s.notifySessionEventCompaction()
	}
	return nil
}

func (s *Store) HasAgentTranscript(id string) (bool, error) {
	hasTranscript, err := threaddb.New(s.db).HasAgentTranscript(context.Background(), threaddb.HasAgentTranscriptParams{
		ID: id, OutsideTypes: sessionevents.OutsideAgentTranscript,
	})
	return hasTranscript != 0, err
}

func (s *Store) ReplaceRuntimeSessionID(id, oldID, newID string) (bool, error) {
	s.writeMu.Lock()
	updated, err := threaddb.New(s.db).ReplaceRuntimeSessionID(context.Background(), threaddb.ReplaceRuntimeSessionIDParams{
		NewSessionID: nullDBString(newID),
		UpdatedAtMs:  timeToMs(time.Now().UTC()),
		ID:           id,
		OldSessionID: sql.NullString{String: oldID, Valid: true},
	})
	s.writeMu.Unlock()
	if err != nil || updated == 0 {
		return false, err
	}
	if current, err := s.LoadSession(id); err == nil {
		s.mirrorSession(current)
	}
	return true, nil
}

// SetArchived archives or restores a session together with its children.
func (s *Store) SetArchived(id string, archived bool) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	ctx := context.Background()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := setArchived(ctx, threaddb.New(tx), id, archived); err != nil {
		return err
	}
	return tx.Commit()
}

func setArchived(ctx context.Context, q *threaddb.Queries, id string, archived bool) error {
	if archived {
		if main, err := q.IsMainBot(ctx, id); err != nil || main {
			return cmp.Or(err, storage.ErrMainBot)
		}
	}
	ids, err := q.ListSessionSubtree(ctx, id)
	if err != nil {
		return err
	}
	updated, err := q.SetArchived(ctx, threaddb.SetArchivedParams{Archived: boolInt(archived), Ids: ids})
	if err == nil && !archived && len(ids) > 0 && !slices.Contains(updated, id) {
		return storage.ErrArchivedWorker
	}
	return err
}

func (s *Store) SetPinned(id string, pinned bool) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	return threaddb.New(s.db).SetPinned(context.Background(), threaddb.SetPinnedParams{
		Pinned: boolInt(pinned),
		ID:     id,
	})
}

func (s *Store) SetThreadSpace(id, spaceID string) error {
	s.writeMu.Lock()
	err := threaddb.New(s.db).SetThreadSpace(context.Background(), threaddb.SetThreadSpaceParams{
		SpaceID: nullDBString(spaceID),
		ID:      id,
	})
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	if current, err := s.LoadSession(id); err == nil {
		s.mirrorSession(current)
	}
	return nil
}

func (s *Store) UpdateSessionTitle(id, title string) error {
	s.writeMu.Lock()
	err := threaddb.New(s.db).UpdateSessionTitle(context.Background(), threaddb.UpdateSessionTitleParams{
		Title: nullDBString(title),
		ID:    id,
	})
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	if current, err := s.LoadSession(id); err == nil {
		s.mirrorSession(current)
	}
	return nil
}

func (s *Store) UpdateSessionTitleFromRuntime(id, title string) (storage.Session, bool, error) {
	s.writeMu.Lock()
	updated, err := threaddb.New(s.db).UpdateSessionTitleFromRuntime(context.Background(), threaddb.UpdateSessionTitleFromRuntimeParams{
		Title: nullDBString(title),
		ID:    id,
	})
	if err != nil {
		s.writeMu.Unlock()
		return storage.Session{}, false, err
	}
	session, err := s.loadSession(id)
	s.writeMu.Unlock()
	if err != nil {
		return storage.Session{}, false, err
	}
	if updated > 0 {
		s.mirrorSession(session)
	}
	return session, updated > 0, nil
}

func (s *Store) UpdateGeneratedSessionTitle(id, title string) (storage.Session, bool, error) {
	s.writeMu.Lock()
	updated, err := threaddb.New(s.db).UpdateGeneratedSessionTitle(context.Background(), threaddb.UpdateGeneratedSessionTitleParams{
		Title:       nullDBString(title),
		ID:          id,
		UpdatedAtMs: timeToMs(time.Now().UTC()),
	})
	if err != nil {
		s.writeMu.Unlock()
		return storage.Session{}, false, err
	}
	session, err := s.loadSession(id)
	s.writeMu.Unlock()
	if err != nil {
		return storage.Session{}, false, err
	}
	if updated > 0 {
		s.mirrorSession(session)
	}
	return session, updated > 0, nil
}

func (s *Store) UpdateSessionTitleFromAgent(id, title string) (storage.Session, bool, error) {
	s.writeMu.Lock()
	updated, err := threaddb.New(s.db).UpdateSessionTitleFromAgent(context.Background(), threaddb.UpdateSessionTitleFromAgentParams{
		Title: nullDBString(title),
		ID:    id,
	})
	if err != nil {
		s.writeMu.Unlock()
		return storage.Session{}, false, err
	}
	session, err := s.loadSession(id)
	s.writeMu.Unlock()
	if err != nil {
		return storage.Session{}, false, err
	}
	if updated > 0 {
		s.mirrorSession(session)
	}
	return session, updated > 0, nil
}

func (s *Store) UpdateSessionStatus(id, status, errorMessage string, attentionAt time.Time) error {
	now := time.Now().UTC()
	params := threaddb.UpdateSessionStatusParams{
		Status:            status,
		Error:             nullDBString(errorMessage),
		UpdatedAtMs:       timeToMs(now),
		LastAttentionAtMs: timeToMs(attentionAt),
		ID:                id,
	}
	if !attentionAt.IsZero() {
		params.TouchAttention = 1
	}
	s.writeMu.Lock()
	err := threaddb.New(s.db).UpdateSessionStatus(context.Background(), params)
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	if current, err := s.LoadSession(id); err == nil {
		s.mirrorSession(current)
	}
	if status != storage.StatusRunning {
		s.notifySessionEventCompaction()
	}
	return nil
}

func (s *Store) CompleteSession(id string, completedAt time.Time) error {
	s.writeMu.Lock()
	err := threaddb.New(s.db).CompleteSession(context.Background(), threaddb.CompleteSessionParams{
		CompletedAtMs: timeToMs(completedAt),
		ID:            id,
	})
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	if current, err := s.LoadSession(id); err == nil {
		s.mirrorSession(current)
	}
	s.notifySessionEventCompaction()
	return nil
}

func (s *Store) ListSessions(filter storage.SessionFilter) ([]storage.Session, error) {
	return listSessions(context.Background(), s.db, filter)
}

func listSessions(ctx context.Context, db *sql.DB, filter storage.SessionFilter) ([]storage.Session, error) {
	q := threaddb.New(db)
	params := sessionListParams(filter)
	var (
		rows []threaddb.ListSessionsRow
		err  error
	)
	if filter.ParentOnly && filter.ParentID != "" {
		children, childErr := q.ListChildSessions(ctx, threaddb.ListChildSessionsParams{
			FilterParentID:         params.FilterParentID,
			FilterArchived:         params.FilterArchived,
			FilterWorkspaceID:      params.FilterWorkspaceID,
			FilterRuntime:          params.FilterRuntime,
			FilterSourceType:       params.FilterSourceType,
			FilterSourceID:         params.FilterSourceID,
			FilterIncludeSourced:   params.FilterIncludeSourced,
			FilterUpdatedSinceMs:   params.FilterUpdatedSinceMs,
			FilterLimit:            params.FilterLimit,
			FilterQuery:            params.FilterQuery,
			FilterAfterID:          params.FilterAfterID,
			FilterAfterAttentionMs: params.FilterAfterAttentionMs,
		})
		err = childErr
		rows = make([]threaddb.ListSessionsRow, 0, len(children))
		for _, row := range children {
			rows = append(rows, threaddb.ListSessionsRow(row))
		}
	} else {
		rows, err = q.ListSessions(ctx, params)
	}
	if err != nil {
		return nil, err
	}
	sessions := make([]storage.Session, 0, len(rows))
	for _, row := range rows {
		session, err := sessionFromDB(row.Thread)
		if err != nil {
			return nil, err
		}
		session.Transcript = &storage.TranscriptCheckpoint{Revision: row.Thread.TranscriptRevision, Head: row.TranscriptHead}
		sessions = append(sessions, session)
	}
	return sessions, nil
}

func (s *Store) LoadTranscriptSessions(ctx context.Context, parentID string, ids []string) (storage.TranscriptSessions, error) {
	wanted := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		wanted[id] = struct{}{}
	}
	queryIDs := append([]string(nil), ids...)
	rows, err := threaddb.New(s.db).LoadTranscriptSessions(ctx, threaddb.LoadTranscriptSessionsParams{
		ParentID: nullDBString(parentID), Ids: queryIDs,
	})
	if err != nil {
		return storage.TranscriptSessions{}, err
	}
	related := storage.TranscriptSessions{}
	for _, row := range rows {
		session := storage.TranscriptSession{
			ID: row.ID, Slug: row.Slug, Title: row.Title.String, ParentID: row.ParentID.String,
			Status: row.Status, ACPAgent: row.AcpAgent.String,
			ACPSession: row.AcpSessionID.String, Cwd: row.Cwd.String, Error: row.Error.String,
			ModelProvider: row.ModelProvider.String, Model: row.Model.String,
			ReasoningEffort: row.ReasoningEffort.String,
			CreatedAt:       msToTime(row.CreatedAtMs), UpdatedAt: msToTime(row.UpdatedAtMs),
		}
		if row.DirectChild != 0 {
			related.Children = append(related.Children, session)
		}
		if _, ok := wanted[session.ID]; ok {
			related.References = append(related.References, session)
		}
	}
	return related, nil
}

func sessionListParams(filter storage.SessionFilter) threaddb.ListSessionsParams {
	updatedSinceMs := int64(0)
	if !filter.UpdatedSince.IsZero() {
		updatedSinceMs = timeToMs(filter.UpdatedSince)
	}
	params := threaddb.ListSessionsParams{
		FilterQuery:            filter.Query,
		FilterWorkspaceID:      filter.WorkspaceID,
		FilterAfterAttentionMs: math.MaxInt64,
		FilterArchived:         boolInt(filter.Archived),
		FilterIncludeChildren:  boolInt(filter.IncludeChildren),
		FilterRootOnly:         boolInt(filter.RootOnly),
		FilterParentOnly:       boolInt(filter.ParentOnly),
		FilterParentID:         sql.NullString{String: filter.ParentID, Valid: true},
		FilterRuntime:          filter.Runtime,
		FilterSourceType:       filter.SourceType,
		FilterSourceID:         filter.SourceID,
		FilterIncludeSourced:   boolInt(filter.IncludeSourced),
		FilterUpdatedSinceMs:   updatedSinceMs,
		FilterLimit:            int64(filter.Limit),
	}
	if filter.After != nil {
		params.FilterAfterID = filter.After.ID
		params.FilterAfterAttentionMs = filter.After.AttentionAt.UnixMilli()
	}
	return params
}

func (s *Store) LastRootSession() (storage.Session, error) {
	sessions, err := s.ListSessions(storage.SessionFilter{RootOnly: true, Limit: 1})
	if err != nil {
		return storage.Session{}, err
	}
	if len(sessions) == 0 {
		return storage.Session{}, fmt.Errorf("no root sessions found")
	}
	return sessions[0], nil
}

func (s *Store) loadSession(ref string) (storage.Session, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return storage.Session{}, fmt.Errorf("session id or slug is required")
	}
	row, err := threaddb.New(s.db).GetSessionWithTranscript(context.Background(), ref)
	if err == sql.ErrNoRows {
		return storage.Session{}, fmt.Errorf("%w: %s", storage.ErrSessionNotFound, ref)
	}
	if err != nil {
		return storage.Session{}, err
	}
	session, err := sessionFromDB(row.Thread)
	if err != nil {
		return storage.Session{}, err
	}
	session.Transcript = &storage.TranscriptCheckpoint{Revision: row.Thread.TranscriptRevision, Head: row.TranscriptHead}
	return session, nil
}

func (s *Store) saveSessionLocked(session storage.Session, touchUpdated bool) error {
	if session.ID == "" {
		return fmt.Errorf("session id is empty")
	}
	if session.Runtime == "" {
		session.Runtime = storage.RuntimeACP
	}
	if session.Status == "" {
		session.Status = storage.StatusIdle
	}
	if session.Status != storage.StatusError {
		session.Error = ""
	}
	if session.CreatedAt.IsZero() {
		session.CreatedAt = time.Now().UTC()
	}
	if session.LastAttentionAt.IsZero() {
		storage.MarkSessionAttention(&session, storage.SessionAttentionAt(session))
	}
	if touchUpdated || session.UpdatedAt.IsZero() {
		session.UpdatedAt = time.Now().UTC()
	}
	slug, err := s.uniqueSlugLocked(session.Slug, session.ID)
	if err != nil {
		return err
	}
	session.Slug = slug
	if !slices.ContainsFunc(session.QueuedMessages, func(m storage.QueuedMessage) bool { return m.Record != nil }) {
		return insertSession(s.db, session)
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := insertSessionWithQueue(tx, session); err != nil {
		return err
	}
	return tx.Commit()
}

func insertSessionWithQueue(tx *sql.Tx, session storage.Session) error {
	if err := insertSession(tx, session); err != nil {
		return err
	}
	return recordPendingSends(context.Background(), tx, session.ID, session.QueuedMessages)
}

func insertSession(db threaddb.DBTX, session storage.Session) error {
	session = storage.CanonicalSessionQueue(session)
	if session.Status != storage.StatusRunning && session.Status != storage.StatusInterrupted {
		session.Turn = nil
	}
	if session.LastAttentionAt.IsZero() {
		storage.MarkSessionAttention(&session, storage.SessionAttentionAt(session))
	}
	runtimeRef := runtimeRefColumns(session)
	queuedMessages, err := storage.MarshalQueuedMessages(session.QueuedMessages)
	if err != nil {
		return err
	}
	additionalDirectories, err := runtimeDirectoriesColumn(runtimeRef.AdditionalDirectories)
	if err != nil {
		return err
	}
	pendingSteerMessage, err := storage.MarshalQueuedMessage(session.PendingSteer)
	if err != nil {
		return err
	}
	goalState, err := storage.MarshalGoalState(session.Goal)
	if err != nil {
		return err
	}
	return threaddb.New(db).UpsertSession(context.Background(), threaddb.UpsertSessionParams{
		ID:                       session.ID,
		Slug:                     session.Slug,
		Title:                    nullDBString(session.Title),
		ManualTitle:              boolInt(session.ManualTitle),
		TitleLocked:              boolInt(session.TitleLocked),
		ParentID:                 nullDBString(session.ParentID),
		Status:                   session.Status,
		Runtime:                  session.Runtime,
		AcpAgent:                 nullDBString(runtimeRef.Agent),
		AcpSessionID:             nullDBString(runtimeRef.SessionID),
		Cwd:                      nullDBString(runtimeRef.Cwd),
		ArtifactSurface:          nullDBString(runtimeRef.ArtifactSurface),
		McpServerPolicy:          nullDBString(runtimeRef.MCPServerPolicy),
		CloudCredentialProfileID: nullDBString(runtimeRef.CloudCredentialProfileID),
		DeferredMcpTools:         mcpDiscoveryColumn(runtimeRef.DeferredMCPTools),
		ProjectPath:              nullDBString(runtimeRef.ProjectPath),
		AdditionalDirectories:    additionalDirectories,
		Error:                    nullDBString(session.Error),
		ModelProvider:            nullDBString(session.ModelProvider),
		Model:                    nullDBString(session.Model),
		ReasoningEffort:          nullDBString(session.ReasoningEffort),
		InputTokens:              session.Usage.InputTokens,
		CachedInputTokens:        session.Usage.CachedInputTokens,
		CachedWriteTokens:        session.Usage.CachedWriteTokens,
		OutputTokens:             session.Usage.OutputTokens,
		ReasoningOutputTokens:    session.Usage.ReasoningOutputTokens,
		TotalTokens:              session.Usage.TotalTokens,
		ContextTokens:            session.Usage.ContextTokens,
		ContextWindowTokens:      session.Usage.ContextWindowTokens,
		QueuedMessages:           queuedMessages,
		SourceType:               nullDBString(session.SourceType),
		SourceID:                 nullDBString(session.SourceID),
		Archived:                 boolInt(session.Archived),
		Pinned:                   boolInt(session.Pinned),
		CreatedAtMs:              timeToMs(session.CreatedAt),
		UpdatedAtMs:              timeToMs(session.UpdatedAt),
		LastAttentionAtMs:        timeToMs(session.LastAttentionAt),
		Unread:                   boolInt(session.Unread),
		PendingSteerMessage:      pendingSteerMessage,
		Goal:                     goalState,
		Turn:                     sessionTurnJSON(session.Turn),
		WorkspaceID:              firstNonEmpty(session.WorkspaceID, storage.LocalWorkspaceID),
	})
}

func sessionFromDB(row threaddb.Thread) (storage.Session, error) {
	turn, err := parseSessionTurn(row.Turn)
	if err != nil {
		return storage.Session{}, fmt.Errorf("session turn: %w", err)
	}
	queuedMessages, err := storage.UnmarshalQueuedMessages(row.QueuedMessages)
	if err != nil {
		return storage.Session{}, err
	}
	pendingSteerMessage, err := storage.UnmarshalQueuedMessage(row.PendingSteerMessage)
	if err != nil {
		return storage.Session{}, err
	}
	goalState, err := storage.UnmarshalGoalState(row.Goal)
	if err != nil {
		return storage.Session{}, err
	}
	session := storage.Session{
		ID:              row.ID,
		Slug:            row.Slug,
		Title:           row.Title.String,
		ManualTitle:     row.ManualTitle != 0,
		TitleLocked:     row.TitleLocked != 0,
		ParentID:        row.ParentID.String,
		Status:          row.Status,
		Turn:            turn,
		Error:           row.Error.String,
		Runtime:         row.Runtime,
		ModelProvider:   row.ModelProvider.String,
		Model:           row.Model.String,
		ReasoningEffort: row.ReasoningEffort.String,
		Goal:            goalState,
		Usage: storage.Usage{
			InputTokens:           row.InputTokens,
			CachedInputTokens:     row.CachedInputTokens,
			CachedWriteTokens:     row.CachedWriteTokens,
			OutputTokens:          row.OutputTokens,
			ReasoningOutputTokens: row.ReasoningOutputTokens,
			TotalTokens:           row.TotalTokens,
			ContextTokens:         row.ContextTokens,
			ContextWindowTokens:   row.ContextWindowTokens,
		},
		QueuedMessages:         queuedMessages,
		PendingSteer:           pendingSteerMessage,
		SourceType:             row.SourceType.String,
		SourceID:               row.SourceID.String,
		WorkspaceID:            firstNonEmpty(row.WorkspaceID, storage.LocalWorkspaceID),
		SpaceID:                row.SpaceID.String,
		Archived:               row.Archived != 0,
		Pinned:                 row.Pinned != 0,
		CreatedAt:              msToTime(row.CreatedAtMs),
		UpdatedAt:              msToTime(row.UpdatedAtMs),
		LastAttentionAt:        msToTime(row.LastAttentionAtMs),
		CompletedAt:            msToTime(row.LastCompletedAtMs),
		CompletedTurnStartedAt: msToTime(row.CompletedTurnStartedAtMs),
		PromptDigest:           row.PromptDigest,
		Unread:                 row.Unread != 0,
	}
	if session.LastAttentionAt.IsZero() {
		storage.MarkSessionAttention(&session, storage.SessionAttentionAt(session))
	}
	if session.Runtime == "" {
		session.Runtime = storage.RuntimeACP
	}
	if session.Status == "" {
		session.Status = storage.StatusIdle
	}
	if row.AcpAgent.Valid || row.AcpSessionID.Valid || row.Cwd.Valid || row.ArtifactSurface.Valid || row.McpServerPolicy.Valid || row.DeferredMcpTools != 0 || row.ProjectPath.Valid || row.AdditionalDirectories.Valid {
		var additional []storage.RuntimeDirectory
		if row.AdditionalDirectories.Valid {
			if err := json.Unmarshal([]byte(row.AdditionalDirectories.String), &additional); err != nil {
				return storage.Session{}, fmt.Errorf("session additional directories: %w", err)
			}
		}
		session.RuntimeRef = &storage.RuntimeRef{
			Type:                     session.Runtime,
			Agent:                    row.AcpAgent.String,
			SessionID:                row.AcpSessionID.String,
			Cwd:                      row.Cwd.String,
			ProjectPath:              row.ProjectPath.String,
			ArtifactSurface:          row.ArtifactSurface.String,
			MCPServerPolicy:          row.McpServerPolicy.String,
			CloudCredentialProfileID: row.CloudCredentialProfileID.String,
			DeferredMCPTools:         mcpDiscoveryOverride(row.DeferredMcpTools),
			AdditionalDirectories:    additional,
		}
	}
	return session, nil
}

func (s *Store) TouchSessionAttention(id string) error {
	now := time.Now().UTC()
	s.writeMu.Lock()
	err := threaddb.New(s.db).TouchSessionAttention(context.Background(), threaddb.TouchSessionAttentionParams{
		UpdatedAtMs:       timeToMs(now),
		LastAttentionAtMs: timeToMs(now),
		ID:                id,
	})
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	if current, err := s.LoadSession(id); err == nil {
		s.mirrorSession(current)
	}
	return nil
}

// SetBackgroundWork records whether a thread's agent holds a live background
// task.
func (s *Store) SetBackgroundWork(id string, live bool) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	return threaddb.New(s.db).SetBackgroundWork(context.Background(), threaddb.SetBackgroundWorkParams{Live: boolInt(live), ID: id})
}

// ClearBackgroundWork forgets the background tasks of agents a previous server
// launched, none of which outlives it.
func (s *Store) ClearBackgroundWork() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	return threaddb.New(s.db).ClearBackgroundWork(context.Background())
}

// Scoped to the thread, not cascaded to children like SetArchived/SetPinned.
func (s *Store) SetThreadUnread(id string, unread bool) error {
	s.writeMu.Lock()
	err := threaddb.New(s.db).SetThreadUnread(context.Background(), threaddb.SetThreadUnreadParams{
		Unread: boolInt(unread),
		ID:     id,
	})
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	if current, err := s.LoadSession(id); err == nil {
		s.mirrorSession(current)
	}
	return nil
}

var slugUnsafe = regexp.MustCompile(`[^a-z0-9]+`)

func defaultSlug(session storage.Session) string {
	if session.Title != "" {
		return session.Title
	}
	return "chat-" + time.Now().UTC().Format("2006-01-02-150405")
}

func normalizeSlug(value string) string {
	slug := strings.ToLower(strings.TrimSpace(value))
	slug = slugUnsafe.ReplaceAllString(slug, "-")
	slug = strings.Trim(slug, "-")
	if slug == "" {
		return "session"
	}
	if len(slug) > 64 {
		slug = strings.Trim(slug[:64], "-")
	}
	return slug
}

func (s *Store) uniqueSlugLocked(value, currentID string) (string, error) {
	base := normalizeSlug(value)
	slug := base
	for i := 2; ; i++ {
		if _, reserved := s.creationSlugs[slug]; !reserved {
			found, err := threaddb.New(s.db).GetThreadIDBySlug(context.Background(), slug)
			if err == sql.ErrNoRows || found == currentID {
				return slug, nil
			}
			if err != nil {
				return "", err
			}
		}
		slug = fmt.Sprintf("%s-%d", base, i)
	}
}

type runtimeRefColumnsRow struct {
	CloudCredentialProfileID string
	Agent                    string
	SessionID                string
	Cwd                      string
	ArtifactSurface          string
	MCPServerPolicy          string
	DeferredMCPTools         *bool
	ProjectPath              string
	AdditionalDirectories    []storage.RuntimeDirectory
}

func runtimeRefColumns(session storage.Session) runtimeRefColumnsRow {
	if session.RuntimeRef == nil {
		return runtimeRefColumnsRow{}
	}
	return runtimeRefColumnsRow{
		Agent:                    session.RuntimeRef.Agent,
		SessionID:                session.RuntimeRef.SessionID,
		Cwd:                      session.RuntimeRef.Cwd,
		ArtifactSurface:          session.RuntimeRef.ArtifactSurface,
		MCPServerPolicy:          session.RuntimeRef.MCPServerPolicy,
		CloudCredentialProfileID: session.RuntimeRef.CloudCredentialProfileID,
		DeferredMCPTools:         session.RuntimeRef.DeferredMCPTools,
		ProjectPath:              session.RuntimeRef.ProjectPath,
		AdditionalDirectories:    session.RuntimeRef.AdditionalDirectories,
	}
}

func runtimeDirectoriesColumn(dirs []storage.RuntimeDirectory) (sql.NullString, error) {
	if len(dirs) == 0 {
		return sql.NullString{}, nil
	}
	data, err := json.Marshal(dirs)
	return sql.NullString{String: string(data), Valid: true}, err
}

func mcpDiscoveryColumn(override *bool) int64 {
	if override == nil {
		return 0
	}
	if *override {
		return 1
	}
	return -1
}

func mcpDiscoveryOverride(column int64) *bool {
	if column == 0 {
		return nil
	}
	return new(column > 0)
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

func (s *Store) UpdateSessionModel(id, model, effort string) error {
	s.writeMu.Lock()
	updated, err := threaddb.New(s.db).UpdateSessionModel(context.Background(), threaddb.UpdateSessionModelParams{
		ID: id, Model: nullDBString(model), ReasoningEffort: nullDBString(effort), UpdatedAtMs: timeToMs(time.Now().UTC()),
	})
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	if updated == 0 {
		return storage.ErrSessionNotFound
	}
	if current, err := s.LoadSession(id); err == nil {
		s.mirrorSession(current)
	}
	return nil
}

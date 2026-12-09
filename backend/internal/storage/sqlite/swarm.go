package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
	queries "github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/swarm"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/threaddb"
	"github.com/gluonfield/jaz/protocol/swarm"
)

func (s *Store) SwarmRoot(ctx context.Context, thread string) (string, error) {
	return swarmRoot(ctx, queries.New(s.db), thread)
}

func (s *Store) StageSwarmModel(ctx context.Context, thread string, selection storage.AgentSelection) error {
	body, err := json.Marshal(selection)
	if err != nil {
		return err
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	n, err := queries.New(s.db).StageModel(ctx, queries.StageModelParams{ThreadID: thread, Selection: string(body)})
	if err == nil && n == 0 {
		return errors.New("self model change requires an active swarm turn")
	}
	return err
}

func swarmRoot(ctx context.Context, q *queries.Queries, thread string) (string, error) {
	root, err := q.RootForMember(ctx, thread)
	if errors.Is(err, sql.ErrNoRows) {
		err = storage.ErrSwarmNotFound
	}
	return root, err
}

func (s *Store) SwarmRoots(ctx context.Context) ([]string, error) {
	return queries.New(s.db).ListRoots(ctx)
}

func (s *Store) SwarmBoard(ctx context.Context, thread string) (storage.SwarmBoard, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return storage.SwarmBoard{}, err
	}
	defer tx.Rollback()
	q := queries.New(tx)
	root, err := swarmRoot(ctx, q, thread)
	if err != nil {
		return storage.SwarmBoard{}, err
	}
	return loadSwarm(ctx, q, root)
}

func loadSwarm(ctx context.Context, q *queries.Queries, root string) (storage.SwarmBoard, error) {
	row, err := q.GetBoard(ctx, root)
	if err != nil {
		return storage.SwarmBoard{}, err
	}
	board := storage.SwarmBoard{
		Board: swarm.Board{
			Swarm:      swarm.Swarm{ThreadID: row.ThreadID, Title: row.Title, HeadSeq: row.HeadSeq},
			ProgressAt: msToTime(row.ProgressAt), Alerted: row.Alerted,
		},
		ManagedCheckouts: make(map[string]bool),
	}
	rows, err := q.ListMembers(ctx, root)
	if err != nil {
		return storage.SwarmBoard{}, err
	}
	board.Members = make([]swarm.SwarmMember, 0, len(rows))
	for _, row := range rows {
		board.Members = append(board.Members, swarm.SwarmMember{
			ThreadID: row.ThreadID, Name: row.Name, ParentID: row.ParentID,
			Agent: row.Agent, Model: row.Model, State: swarm.MemberState(row.State),
			Cursor: swarm.Cursor{
				LastReadSeq: row.LastReadSeq, LastNudgedSeq: row.LastNudgedSeq,
				PendingSeq: row.PendingSeq, WaitSince: msToTime(row.WaitSince),
			},
		})
		if row.ManagedCheckout {
			board.ManagedCheckouts[row.ThreadID] = true
		}
	}
	plan, err := q.GetPlan(ctx, root)
	if errors.Is(err, sql.ErrNoRows) {
		return board, nil
	}
	if err == nil {
		err = json.Unmarshal(plan, &board.Plan)
	}
	return board, err
}

func (s *Store) SwarmPage(ctx context.Context, root string, cursor, limit int64, recent bool) ([]swarm.SwarmMessage, error) {
	q := queries.New(s.db)
	var rows [][]byte
	var err error
	if recent {
		rows, err = q.RecentMessages(ctx, queries.RecentMessagesParams{SwarmID: root, ThroughSeq: cursor, PageLimit: limit})
		slices.Reverse(rows)
	} else {
		rows, err = q.ReadMessages(ctx, queries.ReadMessagesParams{SwarmID: root, AfterSeq: cursor, PageLimit: limit})
	}
	if err != nil {
		return nil, err
	}
	messages := make([]swarm.SwarmMessage, len(rows))
	for i, row := range rows {
		if err := json.Unmarshal(row, &messages[i]); err != nil {
			return nil, err
		}
	}
	return messages, nil
}

func (s *Store) SwarmScreenshot(ctx context.Context, thread string, seq, index int64) (storage.SwarmScreenshot, error) {
	root, err := s.SwarmRoot(ctx, thread)
	if err != nil {
		return storage.SwarmScreenshot{}, err
	}
	row, err := queries.New(s.db).GetScreenshot(ctx, queries.GetScreenshotParams{SwarmID: root, Seq: seq, ItemIndex: index})
	if errors.Is(err, sql.ErrNoRows) {
		err = storage.ErrSwarmNotFound
	}
	return storage.SwarmScreenshot{Seq: seq, Index: index, ContentType: row.ContentType, Data: row.Data}, err
}

func (s *Store) UpdateSwarm(ctx context.Context, root string, authorizedTurn time.Time, update func(*storage.SwarmBoard) (storage.SwarmUpdate, error)) ([]swarm.SwarmMember, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	q := queries.New(tx)
	if !authorizedTurn.IsZero() {
		raw, err := threaddb.New(tx).GetRunningTurn(ctx, root)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, storage.ErrSwarmOptIn
		}
		if err != nil {
			return nil, err
		}
		turn, err := parseSessionTurn(raw)
		if err != nil {
			return nil, err
		}
		if !turn.CanStartSwarm() || !turn.StartedAt.Equal(authorizedTurn) {
			return nil, storage.ErrSwarmOptIn
		}
	}
	board, err := loadSwarm(ctx, q, root)
	if errors.Is(err, sql.ErrNoRows) {
		if authorizedTurn.IsZero() {
			return nil, storage.ErrSwarmNotFound
		}
		board.ThreadID = root
		board.ManagedCheckouts = make(map[string]bool)
	} else if err != nil {
		return nil, err
	}
	before := make(map[string]swarm.SwarmMember, len(board.Members))
	for _, member := range board.Members {
		before[member.ThreadID] = member
	}
	oldMeta := swarmMeta(board)
	oldPlan := board.Plan
	changes, err := update(&board)
	if err != nil {
		return nil, err
	}
	meta := swarmMeta(board)
	changed := oldMeta != meta || len(before) == 0
	if changed {
		if err := q.SaveBoard(ctx, meta); err != nil {
			return nil, err
		}
	}
	for _, member := range board.Members {
		old, exists := before[member.ThreadID]
		if !exists && member.ThreadID != root {
			rows, err := q.ActivateWorker(ctx, queries.ActivateWorkerParams{SwarmID: nullDBString(root), ThreadID: member.ThreadID})
			if err != nil {
				return nil, err
			}
			if rows == 0 {
				return nil, errors.New("swarm worker was not staged")
			}
		}
		if old.State != member.State {
			changed = true
			rows, err := q.SaveMember(ctx, queries.SaveMemberParams{
				ThreadID: member.ThreadID, SwarmID: root, Name: member.Name, ParentID: member.ParentID,
				State: string(member.State), ManagedCheckout: board.ManagedCheckouts[member.ThreadID],
			})
			if err != nil {
				return nil, err
			}
			if rows == 0 {
				return nil, errors.New("thread already belongs to another swarm")
			}
			if member.State == swarm.Killed {
				if err := q.ArchiveWorker(ctx, member.ThreadID); err != nil {
					return nil, err
				}
			}
		}
		if old.ThreadID == "" || old.Cursor != member.Cursor {
			changed = true
			err := q.SaveCursor(ctx, queries.SaveCursorParams{
				ThreadID: member.ThreadID, LastReadSeq: member.LastReadSeq, LastNudgedSeq: member.LastNudgedSeq,
				PendingSeq: member.PendingSeq, WaitSince: max(0, member.WaitSince.UnixMilli()),
			})
			if err != nil {
				return nil, err
			}
		}
	}
	if oldPlan != board.Plan {
		changed = true
		plan, err := json.Marshal(board.Plan)
		if err != nil {
			return nil, err
		}
		if err := q.SavePlan(ctx, queries.SavePlanParams{SwarmID: root, Body: plan}); err != nil {
			return nil, err
		}
	}
	for _, message := range changes.Messages {
		body, err := json.Marshal(message)
		if err != nil {
			return nil, err
		}
		if err := q.AppendMessage(ctx, queries.AppendMessageParams{SwarmID: root, Seq: message.Seq, Body: body}); err != nil {
			return nil, err
		}
	}
	for _, screenshot := range changes.Screenshots {
		if err := q.SaveScreenshot(ctx, queries.SaveScreenshotParams{
			SwarmID: root, Seq: screenshot.Seq, ItemIndex: screenshot.Index, ContentType: screenshot.ContentType, Data: screenshot.Data,
		}); err != nil {
			return nil, err
		}
	}
	for _, wake := range changes.Wakes {
		message := storage.QueuedMessage{Kind: storage.QueuedMessageKindSwarmWake, Text: wake.Prompt}
		queued, err := s.queueMessage(ctx, tx, wake.ThreadID, message)
		if err != nil {
			return nil, err
		}
		if !queued {
			return nil, storage.ErrSessionNotFound
		}
	}
	if !changed && len(changes.Wakes)+len(changes.Messages)+len(changes.Screenshots) == 0 {
		return nil, nil
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return board.Members, nil
}

func swarmMeta(board storage.SwarmBoard) queries.SaveBoardParams {
	return queries.SaveBoardParams{
		ThreadID: board.ThreadID, Title: board.Title, HeadSeq: board.HeadSeq,
		ProgressAt: max(0, board.ProgressAt.UnixMilli()), Alerted: board.Alerted,
	}
}

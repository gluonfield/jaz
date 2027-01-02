package sqlite

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"

	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/botdb"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/botcommitment"
)

func (s *Store) BotThreadFacts(ctx context.Context, workspaceID, botID string) (botcommitment.ThreadFacts, error) {
	var facts botcommitment.ThreadFacts
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return facts, err
	}
	defer tx.Rollback()
	q := botdb.New(tx)
	workers, err := q.ListBotThreads(ctx, botdb.ListBotThreadsParams{BotID: nullDBString(botID), WorkspaceID: workspaceID})
	if err != nil {
		return facts, err
	}
	for _, w := range workers {
		facts.Workers = append(facts.Workers, botcommitment.Thread{
			ID: w.ID, Title: cmp.Or(w.Title, w.Slug), Description: w.Description, UpdatedAt: msToTime(w.UpdatedAtMs),
			Status: w.Status, Archived: w.Archived != 0, Moving: w.BackgroundWork != 0 || w.Queued > 0,
		})
	}
	links, err := q.ListBotAssignments(ctx, botID)
	if err != nil {
		return facts, err
	}
	for _, a := range links {
		facts.Assignments = append(facts.Assignments, botcommitment.Assignment{
			ID: a.ID, ThreadID: a.ThreadID, Name: a.Name, Status: a.Status,
			QuestionSeq: a.QuestionSeq, OpenedMS: a.OpenedAtMs, ClosedMS: a.Closed,
		})
	}
	rows, err := q.ListBotThreadQuestions(ctx, botdb.ListBotThreadQuestionsParams{BotID: botID, WorkspaceID: workspaceID})
	if err != nil {
		return facts, err
	}
	facts.Questions = make(map[string][]protocol.Event)
	for _, r := range rows {
		event, err := eventFromDBFields(r.ThreadID, r.Seq, "", "", r.Type, r.Content, sql.NullString{}, sql.NullString{}, r.Permission, r.CreatedAtMs)
		if err != nil {
			return facts, err
		}
		facts.Questions[r.ThreadID] = append(facts.Questions[r.ThreadID], event)
	}
	return facts, tx.Commit()
}

func (s *Store) BotArtifacts(ctx context.Context, id string, before protocol.ArtifactCursor) (protocol.BotArtifactPage, error) {
	rows, err := botdb.New(s.db).ListBotArtifacts(ctx, botdb.ListBotArtifactsParams{
		BotID: id, BeforeMs: before.At.UnixMilli(), BeforeID: before.ID, PageSize: protocol.BotArtifactPageSize + 1,
	})
	if err != nil {
		return protocol.BotArtifactPage{}, err
	}
	items := make([]protocol.BotArtifact, 0, len(rows))
	for _, r := range rows {
		item := protocol.BotArtifact{ID: r.ID, Title: r.Title, SourceKey: r.SourceKey, UpdatedAt: msToTime(r.UpdatedAtMs)}
		if r.Widget != "" {
			if err := json.Unmarshal([]byte(r.Widget), &item.Widget); err != nil {
				return protocol.BotArtifactPage{}, err
			}
		}
		items = append(items, item)
	}
	return protocol.BotArtifacts(items), nil
}

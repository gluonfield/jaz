package threads

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/threadcontext"
)

type ContextRequest = threadcontext.Request
type ContextResponse = threadcontext.Response
type ContextMessage = threadcontext.Message

const IncludeToolsNone = threadcontext.IncludeToolsNone

type ContextStore interface {
	ListSessions(storage.SessionFilter) ([]storage.Session, error)
	LoadSession(string) (storage.Session, error)
	LoadMessageRecords(string) ([]storage.Message, error)
	LoadSessionEvents(string) ([]sessionevents.Event, error)
}

func (s *Service) Context(ctx context.Context, req ContextRequest) (ContextResponse, error) {
	if err := ctx.Err(); err != nil {
		return ContextResponse{}, err
	}
	if s.context == nil {
		return ContextResponse{}, errors.New("thread context store is not configured")
	}
	sessionRef := strings.TrimSpace(req.Session)
	if sessionRef == "" {
		return ContextResponse{}, errors.New("threadId is required")
	}
	session, err := s.context.LoadSession(sessionRef)
	if err != nil {
		return ContextResponse{}, err
	}
	records, err := s.context.LoadMessageRecords(session.ID)
	if err != nil {
		return ContextResponse{}, err
	}
	events, err := s.context.LoadSessionEvents(session.ID)
	if err != nil {
		return ContextResponse{}, err
	}
	bot := session.SourceType == storage.SourceBot
	failures := make(map[string]string)
	for _, item := range session.QueuedMessages {
		if id := deliveryID(item); id != "" && item.StartError != "" {
			failures[id] = item.StartError
		}
	}
	visible := make([]threadcontext.Record, 0, len(records))
	for _, r := range records {
		if r.Role != "user" && r.Role != "assistant" || bot && (r.Role != "user" || !r.FromUser) {
			continue
		}
		m := threadcontext.Record{Message: ContextMessage{Seq: r.Seq, Role: r.Role, CreatedAt: r.CreatedAt, Text: transcriptText(r)}}
		for _, block := range r.Blocks {
			switch block.Type {
			case storage.BlockTypeClientRequest:
				m.DeliveryError = failures[block.RequestID]
			case storage.BlockTypeTool:
				m.Tools = append(m.Tools, threadcontext.Tool{Name: block.Name})
				m.SearchDetail += "\n" + compressedToolDetail(block)
			}
		}
		if m.Text != "" || len(m.Tools) > 0 {
			visible = append(visible, m)
		}
	}
	// SQLite messages and events have independent sequences. Assign their combined
	// cursor before applying filters so hiding tools never renumbers answers.
	history := protocol.CompactTranscript(storage.DisplayEvents(events))
	if extra := threadcontext.FromEvents(session.ID, history, bot); len(extra) != 0 {
		visible = append(visible, extra...)
		slices.SortStableFunc(visible, func(a, b threadcontext.Record) int { return a.CreatedAt.Compare(b.CreatedAt) })
		for i := range visible {
			visible[i].Seq = int64(i + 1)
		}
	}
	var agent string
	if session.RuntimeRef != nil {
		agent = session.RuntimeRef.Agent
	}
	return req.Read(threadcontext.Session{
		ID: session.ID, Slug: session.Slug, Title: session.Title, ParentID: session.ParentID, Status: session.Status,
		Runtime: session.Runtime, Agent: cmp.Or(agent, session.ModelProvider), UpdatedAt: session.UpdatedAt,
	}, visible)
}

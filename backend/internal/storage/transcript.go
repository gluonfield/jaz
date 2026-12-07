package storage

import (
	"context"
	"errors"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/protocol"
)

var ErrTranscriptChanged = errors.New("session history changed; reload from the latest page")

const (
	MaxTranscriptPageBytes    = 24 << 20
	MaxTranscriptMessageBytes = 8 << 20
	MaxTranscriptEventBytes   = MaxTranscriptPageBytes - MaxTranscriptMessageBytes
	MaxSessionEventBytes      = 16 << 20
	MaxTextEventBytes         = 256 << 10
)

type TranscriptPage struct {
	Unchanged bool
	protocol.HistoryCursor
	ProjectionSeed        protocol.Annotator
	Messages              []Message
	Events                []sessionevents.Event
	BeforeMessageSeq      int64
	BeforeEventSeq        int64
	LatestEventSeq        int64
	HistoryTargetEventSeq int64
}

type TranscriptCheckpoint struct {
	Revision int64 `json:"transcript_revision"`
	Head     int64 `json:"latest_event_seq"`
}

type TranscriptPageRequest struct {
	// AfterSeq is a canonical history cursor on both messages endpoints.
	AfterSeq         *int64
	BeforeSeq        int64
	Limit            int
	BeforeMessageSeq int64
	BeforeEventSeq   int64
	HistoryRevision  int64
	Turns            int
	ChatOnly         bool
}

type TranscriptPageReader interface {
	LoadTranscriptSession(context.Context, string) (Session, error)
	LoadTranscriptPage(context.Context, string, TranscriptPageRequest) (TranscriptPage, error)
	LoadTranscriptSessions(context.Context, string, []string) (TranscriptSessions, error)
}

type BotConversation struct {
	Messages []Message
	Events   []sessionevents.Event
}

type TranscriptSessions struct {
	Children   []TranscriptSession
	References []TranscriptSession
}

type TranscriptSession struct {
	ID              string
	Slug            string
	Title           string
	ParentID        string
	Status          string
	ACPAgent        string
	ACPSession      string
	Cwd             string
	Error           string
	ModelProvider   string
	Model           string
	ReasoningEffort string
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

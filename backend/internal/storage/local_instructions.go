package storage

import (
	"context"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
)

type LocalInstruction struct {
	Scope     string
	ScopeID   string
	Kind      string
	BodyMD    string
	Version   string
	UpdatedAt time.Time
	Origin    string
}

type LocalInstructionImport struct {
	Document        LocalInstruction
	ExpectedVersion string
}

type LocalInstructionStore interface {
	GetLocalInstruction(ctx context.Context, scope, scopeID, kind string) (LocalInstruction, bool, error)
	SaveLocalInstruction(ctx context.Context, doc LocalInstruction, expectedVersion string, events ...sessionevents.Event) (LocalInstruction, bool, error)
}

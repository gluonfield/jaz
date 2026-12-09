package storage

import (
	"context"
	"errors"
	"time"

	"github.com/gluonfield/jaz/protocol/swarm"
)

var ErrSwarmNotFound = errors.New("swarm not found")
var ErrSwarmOptIn = errors.New("starting a swarm requires the user to send /swarm or explicitly authorize it")
var ErrArchivedWorker = errors.New("swarm worker is archived")

func (t *Turn) CanStartSwarm() bool {
	return t != nil && !t.PlanRequested && t.SwarmAuthorized
}

func (s Session) IsArchivedWorker() bool {
	return s.Archived && s.SourceType == SourceSwarmWorker
}

type SwarmBoard struct {
	swarm.Board
	ManagedCheckouts map[string]bool
}

type SwarmUpdate struct {
	Messages    []swarm.SwarmMessage
	Screenshots []SwarmScreenshot
	Wakes       []SwarmWake
}

type SwarmWake struct {
	ThreadID string
	Prompt   string
}

type SwarmScreenshot struct {
	Seq         int64
	Index       int64
	ContentType string
	Data        []byte
}

type SwarmStore interface {
	SwarmRoot(context.Context, string) (string, error)
	SwarmRoots(context.Context) ([]string, error)
	SwarmBoard(context.Context, string) (SwarmBoard, error)
	SwarmPage(context.Context, string, int64, int64, bool) ([]swarm.SwarmMessage, error)
	SwarmScreenshot(context.Context, string, int64, int64) (SwarmScreenshot, error)
	UpdateSwarm(context.Context, string, time.Time, func(*SwarmBoard) (SwarmUpdate, error)) ([]swarm.SwarmMember, error)
}

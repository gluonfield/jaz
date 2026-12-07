package sessionevents

import "github.com/gluonfield/jaz/protocol"

type (
	ProjectionOp = protocol.ProjectionOp
	Projector    = protocol.Projector
	Annotator    = protocol.Annotator
)

const (
	ProjectionAppend  = protocol.ProjectionAppend
	ProjectionReplace = protocol.ProjectionReplace
)

var (
	NewProjector                     = protocol.NewProjector
	EnsureStatelessProjection        = protocol.EnsureStatelessProjection
	NeedsProjection                  = protocol.NeedsProjection
	MergeProviderSubagentEvent       = protocol.MergeProviderSubagentEvent
	CompleteProviderSubagentSnapshot = protocol.CompleteProviderSubagentSnapshot
	NeedsProviderSubagentSnapshot    = protocol.NeedsProviderSubagentSnapshot
	LatestACPTurn                    = protocol.LatestACPTurn
	ProviderSubagentProjectionKey    = protocol.ProviderSubagentProjectionKey
	StorageCoalesceKey               = protocol.StorageCoalesceKey
)

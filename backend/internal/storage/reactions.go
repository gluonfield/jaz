package storage

import (
	"errors"

	"github.com/gluonfield/jaz/protocol"
)

var ErrMessageNotFound = errors.New("message not found")

type Reaction = protocol.Reaction

type ReactionAction string

const (
	ReactionToggle ReactionAction = "toggle"
	ReactionAdd    ReactionAction = "add"
	ReactionRemove ReactionAction = "remove"
)

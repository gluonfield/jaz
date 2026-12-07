package storage

import (
	"errors"

	"github.com/gluonfield/jaz/backend/internal/messagepayload"
)

var ErrMessageNotFound = errors.New("message not found")

type Reaction = messagepayload.Reaction

type ReactionAction string

const (
	ReactionToggle ReactionAction = "toggle"
	ReactionAdd    ReactionAction = "add"
	ReactionRemove ReactionAction = "remove"
)

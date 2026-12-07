package sessions

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

const (
	maxReactionEmojiBytes = 64
	maxReactionKeyBytes   = 512
)

type ReactionStore interface {
	ChangeMessageReaction(ctx context.Context, threadID, messageID, emoji string, action storage.ReactionAction) ([]storage.Reaction, error)
}

type ReactionsHandler struct {
	store  ReactionStore
	events *sessionevents.Bus
}

func NewReactionsHandler(store ReactionStore, events *sessionevents.Bus) *ReactionsHandler {
	return &ReactionsHandler{store: store, events: events}
}

// Change gives or takes back one emoji on a message of the thread, and tells
// everyone watching the thread what the message's reactions now are.
func (h *ReactionsHandler) Change(w http.ResponseWriter, r *http.Request, session storage.Session) {
	var request struct {
		Emoji  string                 `json:"emoji"`
		Action storage.ReactionAction `json:"action"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&request); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	switch request.Action {
	case "":
		request.Action = storage.ReactionToggle
	case storage.ReactionToggle, storage.ReactionAdd, storage.ReactionRemove:
	default:
		httpapi.WriteError(w, http.StatusBadRequest, fmt.Errorf("unknown reaction action %q", request.Action))
		return
	}
	emoji := strings.TrimSpace(request.Emoji)
	messageID := r.PathValue("message")
	if emoji == "" || len(emoji) > maxReactionEmojiBytes || len(messageID) > maxReactionKeyBytes {
		httpapi.WriteError(w, http.StatusBadRequest, errors.New("a reaction needs one emoji and a message"))
		return
	}
	reactions, err := h.store.ChangeMessageReaction(r.Context(), session.ID, messageID, emoji, request.Action)
	if errors.Is(err, storage.ErrMessageNotFound) {
		httpapi.WriteError(w, http.StatusNotFound, err)
		return
	}
	if err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, err)
		return
	}
	update := sessionevents.MessageReactions{MessageID: messageID, Reactions: reactions}
	h.events.Publish(sessionevents.Event{SessionID: session.ID, Type: sessionevents.TypeMessageReactionsUpdated, MessageReactions: &update})
	httpapi.WriteJSON(w, http.StatusOK, update)
}

package sessions

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/wins/jaz/backend/internal/httpapi"
	"github.com/wins/jaz/backend/internal/sessionevents"
	"github.com/wins/jaz/backend/internal/storage"
)

const (
	maxReactionEmojiBytes = 64
	maxReactionKeyBytes   = 512
)

type ReactionStore interface {
	LoadTranscriptSession(context.Context, string) (storage.Session, error)
	ChangeMessageReaction(ctx context.Context, threadID, messageID, emoji string, action storage.ReactionAction) ([]storage.Reaction, error)
}

type CloudProxy interface {
	ActiveWorkspaceID() string
	ProxyActiveWorkspace(http.ResponseWriter, *http.Request) bool
}

type ReactionsHandler struct {
	store  ReactionStore
	events *sessionevents.Bus
	cloud  CloudProxy
}

func NewReactionsHandler(store ReactionStore, events *sessionevents.Bus) *ReactionsHandler {
	return &ReactionsHandler{store: store, events: events}
}

func (h *ReactionsHandler) WithCloud(cloud CloudProxy) *ReactionsHandler {
	copied := *h
	copied.cloud = cloud
	return &copied
}

func (h *ReactionsHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	session, err := h.store.LoadTranscriptSession(r.Context(), r.PathValue("id"))
	if err == nil && h.cloud != nil && storage.NormalizeWorkspaceID(session.WorkspaceID) != storage.NormalizeWorkspaceID(h.cloud.ActiveWorkspaceID()) {
		err = storage.ErrSessionNotFound
	}
	if errors.Is(err, storage.ErrSessionNotFound) {
		if h.cloud == nil || !h.cloud.ProxyActiveWorkspace(w, r) {
			httpapi.WriteError(w, http.StatusNotFound, err)
		}
		return
	}
	if err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, err)
		return
	}
	var request struct {
		Emoji  string                 `json:"emoji"`
		Action storage.ReactionAction `json:"action"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&request); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	update := sessionevents.MessageReactions{MessageID: r.PathValue("message")}
	emoji := strings.TrimSpace(request.Emoji)
	switch request.Action {
	case "":
		request.Action = storage.ReactionToggle
	case storage.ReactionToggle, storage.ReactionAdd, storage.ReactionRemove:
	default:
		httpapi.WriteError(w, http.StatusBadRequest, fmt.Errorf("unknown reaction action %q", request.Action))
		return
	}
	if emoji == "" || len(emoji) > maxReactionEmojiBytes || len(update.MessageID) > maxReactionKeyBytes {
		httpapi.WriteError(w, http.StatusBadRequest, errors.New("a reaction needs one emoji and a message"))
		return
	}
	update.Reactions, err = h.store.ChangeMessageReaction(r.Context(), session.ID, update.MessageID, emoji, request.Action)
	if errors.Is(err, storage.ErrMessageNotFound) {
		httpapi.WriteError(w, http.StatusNotFound, err)
		return
	}
	if err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, err)
		return
	}
	h.events.Publish(sessionevents.Event{SessionID: session.ID, Type: sessionevents.TypeMessageReactionsUpdated, MessageReactions: &update})
	httpapi.WriteJSON(w, http.StatusOK, update)
}

package sessions

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/threads"
)

func Outbox(w http.ResponseWriter, r *http.Request, store storage.Store, session storage.Session) bool {
	if r.Method == http.MethodGet {
		httpapi.WriteJSON(w, http.StatusOK, threads.Outbox(session.QueuedMessages))
		return false
	}
	var action struct {
		Op              string `json:"op"`
		ClientRequestID string `json:"client_request_id"`
	}
	err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&action)
	if err != nil || action.ClientRequestID == "" || (action.Op != "retry" && action.Op != "discard") {
		httpapi.WriteError(w, http.StatusBadRequest, errors.New("retry or discard and a client_request_id are required"))
		return false
	}
	queue, ok := store.(storage.ThreadTurnQueue)
	if !ok {
		httpapi.WriteError(w, http.StatusServiceUnavailable, errors.New("canonical turn storage is unavailable"))
		return false
	}
	entries, err := threads.ChangeDelivery(queue, session, action.ClientRequestID, action.Op == "retry")
	if errors.Is(err, storage.ErrQueueChanged) {
		httpapi.WriteError(w, http.StatusConflict, errors.New("delivery changed, refresh the thread"))
		return false
	}
	if err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, err)
		return false
	}
	httpapi.WriteJSON(w, http.StatusOK, entries)
	return true
}

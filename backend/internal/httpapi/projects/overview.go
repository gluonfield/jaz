package projects

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/projectoverview"
)

const (
	overviewKeepalive = 15 * time.Second
	overviewSettle    = 250 * time.Millisecond
)

var eventName = strings.NewReplacer("\r", "", "\n", "")

// Overview serves a Local project's live overview in Jaz Cloud's shape.
type Overview struct {
	Service *projectoverview.Service
}

func (h *Overview) Get(w http.ResponseWriter, r *http.Request) {
	overview, err := h.Service.Get(r.Context(), r.PathValue("id"))
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, overview)
}

// Events streams the overview: a snapshot, then what changes, until the
// project is gone.
func (h *Overview) Events(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	changes := h.Service.Watch(ctx, id)
	previous, err := h.Service.Get(ctx, id)
	if err != nil {
		writeError(w, err)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache, no-store")
	controller := http.NewResponseController(w)
	var eventID int64
	send := func(kind string, value any) error {
		data, err := json.Marshal(value)
		if err != nil {
			return err
		}
		eventID++
		if _, err := fmt.Fprintf(w, "id: %d\nevent: %s\ndata: %s\n\n", eventID, eventName.Replace(kind), data); err != nil {
			return err
		}
		return controller.Flush()
	}
	if send("snapshot", previous) != nil || r.URL.Query().Get("once") == "1" {
		return
	}
	keepalive := time.NewTicker(overviewKeepalive)
	defer keepalive.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-keepalive.C:
			if _, err := fmt.Fprint(w, ": keepalive\n\n"); err != nil || controller.Flush() != nil {
				return
			}
		case _, ok := <-changes.Ready():
			if !ok || !settle(ctx) {
				return
			}
			if !changes.Take(previous.Shows()) {
				continue
			}
		}
		current, err := h.Service.Get(ctx, id)
		if errors.Is(err, fs.ErrNotExist) {
			_ = send("closed", map[string]string{"reason": "access_revoked"})
			return
		}
		if err != nil {
			continue
		}
		if projectoverview.Diff(previous, current, send) != nil {
			return
		}
		previous = current
	}
}

// settle lets a burst of changes land before the overview reloads.
func settle(ctx context.Context) bool {
	timer := time.NewTimer(overviewSettle)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

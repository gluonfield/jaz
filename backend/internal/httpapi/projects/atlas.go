package projects

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/projects"
)

func (h *Handler) AtlasEvents(w http.ResponseWriter, r *http.Request) {
	scope := projects.AtlasScope{ProjectID: r.PathValue("id")}
	after := int64(0)
	if raw := r.URL.Query().Get("after_seq"); raw != "" {
		var err error
		after, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || after < 0 {
			httpapi.WriteError(w, http.StatusBadRequest, fmt.Errorf("invalid after_seq"))
			return
		}
	}
	if thread := r.PathValue("thread"); thread != "" {
		var err error
		scope, err = h.projects.ThreadAtlas(thread)
		if err != nil {
			writeError(w, err)
			return
		}
	}
	ctx := r.Context()
	changes := h.projects.WatchAtlas(ctx, scope)
	view, err := h.projects.Atlas(scope, after)
	if err != nil {
		writeError(w, err)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	controller := http.NewResponseController(w)
	keepalive := time.NewTicker(overviewKeepalive)
	defer keepalive.Stop()
	send := func(view projects.AtlasView) error {
		data, err := json.Marshal(view)
		if err != nil {
			return err
		}
		if _, err := fmt.Fprintf(w, "id: %d\nevent: atlas\ndata: %s\n\n", view.Seq, data); err != nil {
			return err
		}
		return controller.Flush()
	}
	if send(view) != nil {
		return
	}
	for {
		select {
		case <-ctx.Done():
			return
		case _, ok := <-changes:
			if !ok {
				return
			}
		case <-keepalive.C:
			// The keepalive also picks up journal entries from other processes.
		}
		current, err := h.projects.Atlas(scope, view.Seq)
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				fmt.Fprint(w, "event: closed\ndata: {}\n\n")
			}
			return
		}
		if current.Seq == view.Seq && slices.Equal(current.Cursors, view.Cursors) {
			if _, err := fmt.Fprint(w, ": keepalive\n\n"); err != nil || controller.Flush() != nil {
				return
			}
		} else if send(current) != nil {
			return
		}
		view = current
	}
}

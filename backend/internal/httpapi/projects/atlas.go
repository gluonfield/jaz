package projects

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
)

func (h *Handler) AtlasEvents(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	after := int64(0)
	if raw := r.URL.Query().Get("after_seq"); raw != "" {
		var err error
		after, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || after < 0 {
			httpapi.WriteError(w, http.StatusBadRequest, fmt.Errorf("invalid after_seq"))
			return
		}
	}
	ctx := r.Context()
	changes := h.projects.WatchAtlas(ctx, id)
	controller := http.NewResponseController(w)
	keepalive := time.NewTicker(overviewKeepalive)
	defer keepalive.Stop()
	first := true
	for {
		view, err := h.projects.Atlas(id, after)
		if err != nil {
			if first {
				writeError(w, err)
			} else {
				fmt.Fprint(w, "event: closed\ndata: {}\n\n")
			}
			return
		}
		if first {
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("Cache-Control", "no-store")
			first = false
		}
		data, err := json.Marshal(view)
		if err != nil {
			return
		}
		if _, err := fmt.Fprintf(w, "id: %d\nevent: atlas\ndata: %s\n\n", view.Seq, data); err != nil || controller.Flush() != nil {
			return
		}
		after = view.Seq
	wait:
		for {
			select {
			case <-ctx.Done():
				return
			case <-keepalive.C:
				if _, err := fmt.Fprint(w, ": keepalive\n\n"); err != nil || controller.Flush() != nil {
					return
				}
			case <-changes:
				break wait
			}
		}
	}
}

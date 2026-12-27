package atlas

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	domain "github.com/gluonfield/jaz/backend/internal/atlas"
	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type Handler struct {
	Service *domain.Service
}

func (h Handler) Events(w http.ResponseWriter, r *http.Request, session storage.Session) {
	after := int64(0)
	query := r.URL.Query()
	if raw := query.Get("after_seq"); raw != "" {
		var err error
		after, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || after < 0 {
			httpapi.WriteError(w, http.StatusBadRequest, fmt.Errorf("invalid after_seq"))
			return
		}
	}
	name := strings.TrimSpace(query.Get("topic"))
	board, err := h.Service.Board(session)
	if err != nil {
		writeError(w, err)
		return
	}
	ctx := r.Context()
	changes := board.Watch(ctx)
	view, err := board.View(name, after)
	if err != nil {
		writeError(w, err)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	controller := http.NewResponseController(w)
	keepalive := time.NewTicker(15 * time.Second)
	defer keepalive.Stop()
	send := func(view domain.View) error {
		data, err := json.Marshal(view)
		if err != nil {
			return err
		}
		if _, err := fmt.Fprintf(w, "id: %d\nevent: %s\ndata: %s\n\n", view.Seq, domain.EventType, data); err != nil {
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
		current, err := board.View(name, view.Seq)
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				fmt.Fprint(w, "event: closed\ndata: {}\n\n")
			}
			return
		}
		if current.Seq == view.Seq && slices.Equal(current.Topics, view.Topics) && slices.Equal(current.Cursors, view.Cursors) {
			if _, err := fmt.Fprint(w, ": keepalive\n\n"); err != nil || controller.Flush() != nil {
				return
			}
		} else if send(current) != nil {
			return
		}
		view = current
	}
}

func writeError(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	if errors.Is(err, fs.ErrNotExist) {
		status = http.StatusNotFound
	}
	httpapi.WriteError(w, status, err)
}

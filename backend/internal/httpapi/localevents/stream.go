package localevents

import (
	"fmt"
	"net/http"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
)

func Stream(bus *sessionevents.Bus, active func() bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		activity := r.URL.Query().Has("activity")
		types := []string{sessionevents.TypeSession, sessionevents.TypeMCPCatalog}
		var events <-chan sessionevents.Event
		if activity {
			events = bus.Watch(r.Context(), "", "acp", "acp_tool", "permission_request", "permission_response", sessionevents.TypeSession, sessionevents.TypeTurnFinished)
		} else {
			events = bus.Subscribe(r.Context(), "", types...)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		controller := http.NewResponseController(w)
		send := func(kind string, value bool) bool {
			_, err := fmt.Fprintf(w, "event: %s\ndata: %t\n\n", kind, value)
			return err == nil && controller.Flush() == nil
		}
		var working bool
		if activity {
			working = active()
			if !send("activity", working) {
				return
			}
		} else if !send("ready", true) {
			return
		}
		heartbeat := time.NewTicker(25 * time.Second)
		defer heartbeat.Stop()
		for {
			select {
			case <-r.Context().Done():
				return
			case event, ok := <-events:
				if !ok {
					return
				}
				if activity {
					next := active()
					if next == working {
						continue
					}
					working = next
					if !send("activity", working) {
						return
					}
				} else if !send(event.Type, true) {
					return
				}
				heartbeat.Reset(25 * time.Second)
			case <-heartbeat.C:
				if _, err := fmt.Fprint(w, ": keepalive\n\n"); err != nil || controller.Flush() != nil {
					return
				}
			}
		}
	}
}

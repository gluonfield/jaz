package localevents_test

import (
	"bufio"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/httpapi/localevents"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
)

func TestLocalEventsInvalidateCatalogAndSnapshotActivityAfterReconnect(t *testing.T) {
	bus := sessionevents.New()
	var working atomic.Bool
	server := httptest.NewServer(localevents.Stream(bus, working.Load))
	defer server.Close()

	connect := func(query string) (*bufio.Reader, func()) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+query, nil)
		if err != nil {
			cancel()
			t.Fatal(err)
		}
		res, err := server.Client().Do(req)
		if err != nil {
			cancel()
			t.Fatal(err)
		}
		return bufio.NewReader(res.Body), func() {
			cancel()
			_ = res.Body.Close()
		}
	}
	expect := func(reader *bufio.Reader, kind, value string) {
		t.Helper()
		for _, want := range []string{"event: " + kind, "data: " + value, ""} {
			line, err := reader.ReadString('\n')
			if err != nil || strings.TrimSuffix(line, "\n") != want {
				t.Fatalf("got %q, %v; want %q", line, err, want)
			}
		}
	}

	list, closeList := connect("")
	defer closeList()
	expect(list, "ready", "true")
	first, closeFirst := connect("?activity=1")
	defer closeFirst()
	expect(first, "activity", "false")

	bus.Publish(sessionevents.Event{Type: sessionevents.TypeMCPCatalog})
	expect(list, sessionevents.TypeMCPCatalog, "true")
	working.Store(true)
	bus.Publish(sessionevents.Event{Type: sessionevents.TypeSession, SessionID: "local-thread"})
	expect(list, sessionevents.TypeSession, "true")
	expect(first, "activity", "true")
	closeFirst()

	reconnected, closeReconnected := connect("?activity=1")
	defer closeReconnected()
	expect(reconnected, "activity", "true")
	working.Store(false)
	bus.Publish(sessionevents.Event{Type: "permission_request", SessionID: "local-thread"})
	expect(reconnected, "activity", "false")
	working.Store(true)
	bus.Publish(sessionevents.Event{Type: "permission_response", SessionID: "local-thread"})
	expect(reconnected, "activity", "true")
	working.Store(false)
	bus.Publish(sessionevents.Event{Type: sessionevents.TypeTurnFinished, SessionID: "local-thread"})
	expect(reconnected, "activity", "false")
}

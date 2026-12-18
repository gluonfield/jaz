package app

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func cloudDesktopWithTicket(t *testing.T, mux http.Handler) (*httptest.Server, string) {
	t.Helper()
	upstream := httptest.NewServer(mux)
	t.Cleanup(upstream.Close)
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	if err := store.SaveCloudAccount(t.Context(), storage.CloudAccount{ID: "cloud", BaseURL: upstream.URL, Token: "cloud-token"}); err != nil {
		t.Fatal(err)
	}
	cloud := cloudsync.New(store, nil)
	if _, err := cloud.SwitchWorkspace(t.Context(), "cloud"); err != nil {
		t.Fatal(err)
	}
	handler := cloudHandler(store, cloud)
	desktop := httptest.NewServer(handler)
	t.Cleanup(desktop.Close)
	auth := httptest.NewRequest(http.MethodGet, "/v1/auth/check", nil)
	auth.Header.Set("Authorization", "Bearer local-key")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, auth)
	var access struct {
		Ticket server.ResourceTicket `json:"resource_ticket"`
	}
	if err := json.NewDecoder(response.Body).Decode(&access); err != nil || access.Ticket.Token == "" {
		t.Fatalf("issue local resource ticket: %d %v", response.Code, err)
	}
	return desktop, "?ticket=" + url.QueryEscape(access.Ticket.Token)
}

func TestCloudThreadEventsProxyStreamsWithALocalResourceTicket(t *testing.T) {
	const path = "/v1/threads/cloud-thread/events"
	send := make(chan struct{})
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		if r.Header.Get("Authorization") != "Bearer cloud-token" ||
			r.Header.Get("Last-Event-ID") != "21" ||
			r.Header.Get("Accept") != "text/event-stream" ||
			query.Get("after_seq") != "21" || query.Get("format") != "session" || query.Has("ticket") {
			t.Error("unexpected upstream auth, cursor or stream format")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, ": connected\n\n")
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
			return
		case <-send:
		}
		_, _ = io.WriteString(w, "id: 22\nevent: acp_message\ndata: {\"seq\":22,\"type\":\"acp_message\",\"content\":\"Live reply\"}\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	})
	desktop, ticket := cloudDesktopWithTicket(t, mux)
	for _, probe := range []struct {
		method, path, workspace string
		status                  int
	}{
		{http.MethodGet, path + "?ticket=invalid", "", http.StatusUnauthorized},
		{http.MethodGet, "/v1/threads/cloud-thread/messages" + ticket, "", http.StatusUnauthorized},
		{http.MethodPost, path + ticket, "", http.StatusUnauthorized},
		{http.MethodGet, path + ticket, "other-workspace", http.StatusConflict},
	} {
		req := httptest.NewRequest(probe.method, probe.path, nil)
		req.Header.Set(cloudsync.WorkspaceHeader, probe.workspace)
		res := httptest.NewRecorder()
		desktop.Config.Handler.ServeHTTP(res, req)
		if res.Code != probe.status {
			t.Fatalf("%s %s workspace %q returned %d, want %d", probe.method, req.URL.Path, probe.workspace, res.Code, probe.status)
		}
	}

	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	streamURL := desktop.URL + path + ticket + "&format=session&after_seq=21"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, streamURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Last-Event-ID", "21")
	stream, err := desktop.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Body.Close()
	if !stream.Uncompressed || stream.StatusCode != http.StatusOK || stream.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatalf("stream response = %d %s, gzip = %t", stream.StatusCode, stream.Header.Get("Content-Type"), stream.Uncompressed)
	}
	close(send)
	got := readFrame(t, bufio.NewReader(stream.Body))
	if got.event != "acp_message" || got.data != `{"seq":22,"type":"acp_message","content":"Live reply"}` {
		t.Fatalf("unexpected live frame: %+v", got)
	}
}

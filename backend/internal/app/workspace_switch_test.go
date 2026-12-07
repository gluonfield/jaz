package app

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func TestSwitchToLocalWhileCloudIsBlackholed(t *testing.T) {
	const refresh = "/v1/auth/refresh"
	const events = "/v1/threads/cloud-thread/events"
	started := make(chan string, 5)
	cancelled := make(chan string, 5)
	release := make(chan struct{})
	releaseUpstream := sync.OnceFunc(func() { close(release) })
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/auth/me":
			w.WriteHeader(http.StatusUnauthorized)
			return
		case events:
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: ready\n\n")
			w.(http.Flusher).Flush()
		}
		started <- r.URL.Path
		select {
		case <-r.Context().Done():
			cancelled <- r.URL.Path
		case <-release:
			if r.URL.Path == refresh {
				_, _ = io.WriteString(w, `{"token":"rotated","refresh_token":"next"}`)
			}
		}
	}))
	defer upstream.Close()
	defer releaseUpstream()

	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if err := store.SaveCloudAccount(t.Context(), storage.CloudAccount{
		ID: "cloud", BaseURL: upstream.URL, Token: "expired", RefreshToken: "refresh",
	}); err != nil {
		t.Fatal(err)
	}
	cloud := cloudsync.New(store, nil)
	desktop := httptest.NewServer(cloudHandler(store, cloud))
	defer desktop.Close()
	call := func(ctx context.Context, method, path, body string) (*http.Response, error) {
		req, err := http.NewRequestWithContext(ctx, method, desktop.URL+path, strings.NewReader(body))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer local-key")
		return desktop.Client().Do(req)
	}
	assertResponse := func(ctx context.Context, method, path, body string, status int, contains string) {
		t.Helper()
		resp, err := call(ctx, method, path, body)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		data, err := io.ReadAll(resp.Body)
		if err != nil || resp.StatusCode != status || !strings.Contains(string(data), contains) {
			t.Fatalf("%s %s = %d %s (%v), want %d containing %q", method, path, resp.StatusCode, data, err, status, contains)
		}
	}
	assertResponse(t.Context(), http.MethodPost, "/v1/spaces", `{"name":"Local project"}`, http.StatusCreated, "Local project")
	assertResponse(t.Context(), http.MethodPost, "/v1/cloud/switch", `{"workspace_id":"cloud"}`, http.StatusOK, `"active_workspace_id":"cloud"`)

	hanging, stopHanging := context.WithCancel(t.Context())
	defer stopHanging()
	requests := map[string]string{
		"/v1/cloud/sync":   http.MethodPost,
		"/v1/spaces":       http.MethodGet,
		"/v1/memory/pages": http.MethodGet,
		events:             http.MethodGet,
	}
	finished := make(chan string, len(requests))
	for path, method := range requests {
		go func() {
			resp, err := call(hanging, method, path, "")
			if err == nil {
				_, _ = io.Copy(io.Discard, resp.Body)
				_ = resp.Body.Close()
			}
			finished <- path
		}()
	}
	wait, cancelWait := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancelWait()
	waitForPaths := func(ctx context.Context, ch <-chan string, count int) map[string]bool {
		t.Helper()
		seen := make(map[string]bool, count)
		for range count {
			select {
			case path := <-ch:
				seen[path] = true
			case <-ctx.Done():
				t.Fatalf("received %v, want %d paths: %v", seen, count, ctx.Err())
			}
		}
		return seen
	}
	if seen := waitForPaths(wait, started, len(requests)); !seen[refresh] || !seen[events] {
		t.Fatalf("Cloud refresh and SSE were not in flight: %v", seen)
	}

	local, cancelLocal := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancelLocal()
	assertResponse(local, http.MethodPost, "/v1/cloud/switch", `{"workspace_id":"local"}`, http.StatusOK, `"active_workspace_id":"local"`)
	assertResponse(local, http.MethodGet, "/v1/spaces", "", http.StatusOK, "Local project")

	late, err := http.NewRequestWithContext(local, http.MethodPost, desktop.URL+"/v1/spaces", strings.NewReader(`{"name":"Stale Cloud write"}`))
	if err != nil {
		t.Fatal(err)
	}
	late.Header.Set("Authorization", "Bearer local-key")
	late.Header.Set(cloudsync.WorkspaceHeader, "cloud")
	rejected, err := desktop.Client().Do(late)
	if err != nil {
		t.Fatal(err)
	}
	_ = rejected.Body.Close()
	if rejected.StatusCode != http.StatusConflict {
		t.Fatalf("stale Cloud write to Local returned %d", rejected.StatusCode)
	}

	waitForPaths(local, finished, len(requests))
	if seen := waitForPaths(local, cancelled, len(requests)-1); seen[refresh] {
		t.Fatal("in-flight credential rotation was cancelled")
	}
	status := cloudsync.New(store, nil).Status(t.Context())
	if status.ActiveWorkspaceID != "local" || len(status.Workspaces) != 1 {
		t.Fatalf("persisted workspace selection: %+v", status)
	}

	rotated := make(chan struct{}, 1)
	cloud.AddOnAccountChanged(func(context.Context) { rotated <- struct{}{} })
	releaseUpstream()
	select {
	case <-rotated:
	case <-local.Done():
		t.Fatal("detached refresh did not finish")
	}
	accounts, err := store.ListCloudAccounts(local)
	if err != nil || len(accounts) != 1 || accounts[0].Token != "rotated" {
		t.Fatalf("detached refresh did not persist its rotation: %v", err)
	}
}

package cloudsync_test

import (
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func TestCloudHistoryMirrorServesWhileCloudIsBlocked(t *testing.T) {
	const baseline = `{"session":{"id":"thread","backend":"cloud"},"messages":[{"seq":1,"content":"before"}],"replay_cursor":4,"history_revision":1}`
	const delta = `{"session":{"id":"thread","backend":"cloud"},"messages":[{"seq":5,"content":"after"}],"replay_cursor":6,"history_revision":1}`
	const revisedBaseline = `{"session":{"id":"thread","backend":"cloud"},"messages":[{"seq":1,"content":"revised"}],"replay_cursor":6,"history_revision":2}`
	var requests atomic.Int32
	var forbidden, revised atomic.Bool
	deltaStarted := make(chan struct{})
	releaseDelta := make(chan struct{})
	release := sync.OnceFunc(func() { close(releaseDelta) })
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.URL.Query().Has("prefer_mirror") {
			t.Error("Desktop cache parameter reached Cloud")
		}
		if forbidden.Load() {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if revised.Load() {
			if r.URL.Query().Get("history_revision") == "1" {
				w.WriteHeader(http.StatusConflict)
				return
			}
			_, _ = w.Write([]byte(revisedBaseline))
			return
		}
		switch r.URL.Query().Get("after_seq") {
		case "4":
			close(deltaStarted)
			select {
			case <-releaseDelta:
				_, _ = w.Write([]byte(delta))
			case <-r.Context().Done():
			}
		case "6":
			w.WriteHeader(http.StatusNotModified)
		default:
			_, _ = w.Write([]byte(baseline))
		}
	}))
	defer upstream.Close()
	defer release()

	ctx := t.Context()
	store, err := sqlite.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	account := storage.CloudAccount{ID: "workspace", BaseURL: upstream.URL, Token: "token"}
	if err := store.ApplyCloudWorkspaceChange(ctx, storage.CloudWorkspaceChange{ActiveID: account.ID, SignIn: &account}); err != nil {
		t.Fatal(err)
	}
	start := func() *http.ServeMux {
		mux := http.NewServeMux()
		mux.HandleFunc("GET /v1/threads/{id}/messages", sessions.NewMessagesHandler(nil).WithCloud(cloudsync.New(store, nil)).CanonicalHistory)
		return mux
	}
	mux := start()
	request := func(query, workspace string) *httptest.ResponseRecorder {
		r := httptest.NewRequestWithContext(ctx, http.MethodGet, "/v1/threads/thread/messages?limit=200"+query, nil)
		r.Header.Set(cloudsync.WorkspaceHeader, workspace)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	mirror := "&prefer_mirror=1"
	mirrorBody := func(body string) string { return `{"checkpoint":false,"pages":[` + body + `]}` }
	if first := request(mirror, account.ID); first.Code != http.StatusOK || first.Body.String() != baseline {
		t.Fatalf("first Cloud read: %d %s", first.Code, first.Body)
	}
	mux = start()
	catchup := make(chan *httptest.ResponseRecorder, 1)
	go func() { catchup <- request("&after_seq=4&history_revision=1", account.ID) }()
	select {
	case <-deltaStarted:
	case <-time.After(time.Second):
		t.Fatal("Cloud delta did not start")
	}
	snapshot := make(chan *httptest.ResponseRecorder, 1)
	started := time.Now()
	go func() { snapshot <- request(mirror, account.ID) }()
	select {
	case cached := <-snapshot:
		if cached.Code != http.StatusOK || cached.Body.String() != mirrorBody(baseline) || requests.Load() != 2 {
			t.Fatalf("cached read: %d %s, %d Cloud requests", cached.Code, cached.Body, requests.Load())
		}
		t.Logf("SQLite snapshot served in %.2f ms while Cloud was blocked", time.Since(started).Seconds()*1000)
	case <-time.After(time.Second):
		t.Fatal("SQLite read waited for the Cloud delta")
	}
	release()
	if updated := <-catchup; updated.Code != http.StatusOK || updated.Body.String() != delta {
		t.Fatalf("Cloud delta: %d %s", updated.Code, updated.Body)
	}
	if current := request("&after_seq=6&history_revision=1", account.ID); current.Code != http.StatusNotModified || current.Body.Len() != 0 {
		t.Fatalf("unchanged delta: %d %s", current.Code, current.Body)
	}
	if cached := request(mirror, account.ID); cached.Body.String() != mirrorBody(baseline+","+delta) {
		t.Fatalf("mirror did not persist catch-up: %s", cached.Body)
	}
	if rejected := request(mirror, "other"); rejected.Code != http.StatusConflict {
		t.Fatalf("cross-workspace mirror request returned %d %s", rejected.Code, rejected.Body)
	}
	revised.Store(true)
	if fresh := request("", account.ID); fresh.Body.String() != revisedBaseline {
		t.Fatalf("revision read: %d %s", fresh.Code, fresh.Body)
	}
	if stale := request("&after_seq=6&history_revision=1", account.ID); stale.Code != http.StatusConflict {
		t.Fatalf("stale delta status: %d", stale.Code)
	}
	if cached := request(mirror, account.ID); cached.Body.String() != mirrorBody(revisedBaseline) {
		t.Fatalf("stale delta displaced current revision: %s", cached.Body)
	}
	forbidden.Store(true)
	if rejected := request("&after_seq=6&history_revision=1", account.ID); rejected.Code != http.StatusForbidden {
		t.Fatalf("revoked history revalidation returned %d", rejected.Code)
	}
	if rejected := request(mirror, account.ID); rejected.Code != http.StatusForbidden {
		t.Fatalf("revoked history remained mirrored: %d %s", rejected.Code, rejected.Body)
	}
}

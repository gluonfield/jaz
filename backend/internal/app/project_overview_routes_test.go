package app

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/projectoverview"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

type noApps struct{}

func (noApps) ListApps(context.Context, storage.AppListFilter) ([]storage.App, error) {
	return nil, nil
}

type noRoutineRuns struct{}

func (noRoutineRuns) StartLoopRun(context.Context, loops.Execution) {}

// frame is one server-sent event.
type frame struct{ event, data string }

func readFrame(t *testing.T, r *bufio.Reader) frame {
	t.Helper()
	var f frame
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			t.Fatalf("stream ended after %+v: %v", f, err)
		}
		line = strings.TrimSuffix(line, "\n")
		switch {
		case line == "" && f.event != "":
			return f
		case strings.HasPrefix(line, "event: "):
			f.event = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			f.data = strings.TrimPrefix(line, "data: ")
		}
	}
}

func overviewServer(t *testing.T, store *sqlitestore.Store, cloud *cloudsync.Service, service *projects.Service, bus *sessionevents.Bus) *httptest.Server {
	t.Helper()
	overview := &projectoverview.Service{
		Projects: service,
		Store:    store,
		Routines: loops.NewService(store, noRoutineRuns{}, log.New(io.Discard)),
		Apps:     noApps{},
		Events:   bus,
	}
	routes := append(projectRoutes(service, nil, cloud, nil), ProjectOverviewRoutes(overview)...)
	srv := httptest.NewServer((&server.Server{Store: store, Cloud: cloud, Routes: routes, AuthKey: "key"}).Handler())
	t.Cleanup(srv.Close)
	return srv
}

func open(t *testing.T, ctx context.Context, method, url, body string) *http.Response {
	t.Helper()
	req, err := http.NewRequestWithContext(ctx, method, url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer key")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func TestLocalProjectOverviewStreamsItsChanges(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	bus := sessionevents.New()
	service := projects.New(runtimefiles.New(root), store, bus)
	srv := overviewServer(t, store, cloudsync.New(store, nil), service, bus)
	project, err := service.Create(t.Context(), projects.Project{Name: "Pumps"})
	if err != nil {
		t.Fatal(err)
	}
	base := srv.URL + "/v1/spaces/" + project.ID

	resp := open(t, t.Context(), "GET", base+"/overview", "")
	var overview projectoverview.Overview
	if err := json.NewDecoder(resp.Body).Decode(&overview); err != nil || resp.StatusCode != 200 || overview.Project.ID != project.ID || overview.Threads == nil {
		t.Fatalf("overview = %d %+v, %v", resp.StatusCode, overview, err)
	}
	resp.Body.Close()
	once := open(t, t.Context(), "GET", base+"/overview/events?once=1", "")
	if f := readFrame(t, bufio.NewReader(once.Body)); f.event != "snapshot" || !strings.Contains(f.data, `"name":"Pumps"`) {
		t.Fatalf("once = %+v", f)
	}
	once.Body.Close()

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	stream := open(t, ctx, "GET", base+"/overview/events", "")
	defer stream.Body.Close()
	if stream.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatalf("content type = %q", stream.Header.Get("Content-Type"))
	}
	events := bufio.NewReader(stream.Body)
	if f := readFrame(t, events); f.event != "snapshot" {
		t.Fatalf("first frame = %+v", f)
	}
	open(t, t.Context(), "PATCH", base, `{"paused":true}`).Body.Close()
	if f := readFrame(t, events); f.event != "project" || !strings.Contains(f.data, `"paused":true`) {
		t.Fatalf("pause sent %+v", f)
	}
	if _, err := service.UpdateCanvas(project.ID, projects.CanvasUpdate{HTML: "<p>Two quotes in</p>"}); err != nil {
		t.Fatal(err)
	}
	var revised bool
	for !revised {
		f := readFrame(t, events)
		revised = f.event == "status_canvas" && strings.Contains(f.data, "Two quotes in")
		if f.event != "status_canvas" && f.event != "project" {
			t.Fatalf("canvas update sent %+v", f)
		}
	}
	open(t, t.Context(), "DELETE", base, "").Body.Close()
	if f := readFrame(t, events); f.event != "closed" || f.data != `{"reason":"access_revoked"}` {
		t.Fatalf("delete sent %+v", f)
	}
	if rest, _ := io.ReadAll(events); len(rest) != 0 {
		t.Fatalf("stream kept going: %q", rest)
	}
}

func TestCloudProjectOverviewComesFromCloud(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/jaz-server":
			_, _ = io.WriteString(w, `{"ok":true,"mode":"cloud","auth":"oidc"}`)
		case "/v1/auth/me":
			_, _ = io.WriteString(w, `{"user_id":"owner","org_id":"demo","role":"member"}`)
		case "/v1/future-resource":
			if r.Header.Get("Authorization") != "Bearer test-token" || r.URL.Query().Has("ticket") ||
				r.Header.Get("If-None-Match") != `"stale"` {
				t.Errorf("unexpected authentication or revalidation upstream")
			}
			w.Header().Set("ETag", `"current"`)
			w.WriteHeader(http.StatusAccepted)
			_, _ = io.Copy(w, r.Body)
		case "/v1/spaces/cloud-project/overview":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"project":{"id":"cloud-project","name":"Turbines"}}`)
		case "/v1/spaces/cloud-project/overview/events":
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "id: 1\nevent: snapshot\ndata: {\"project\":{\"id\":\"cloud-project\"}}\n\n")
		default:
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, "{}")
		}
	}))
	defer upstream.Close()
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	cloud := cloudsync.New(store, nil)
	if _, err := cloud.Connect(t.Context(), cloudsync.ConnectRequest{URL: upstream.URL, Token: "test-token"}); err != nil {
		t.Fatal(err)
	}
	bus := sessionevents.New()
	srv := overviewServer(t, store, cloud, projects.New(runtimefiles.New(root), store, bus), bus)
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPatch, srv.URL+"/v1/future-resource?ticket=local", strings.NewReader("new resource"))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("If-None-Match", `"stale"`)
	req.Header.Set("Accept", "text/event-stream")
	rejected, err := http.DefaultClient.Do(req.Clone(t.Context()))
	if err != nil {
		t.Fatal(err)
	}
	rejected.Body.Close()
	if rejected.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated proxy status = %d", rejected.StatusCode)
	}
	req.Body, err = req.GetBody()
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer key")
	forwarded, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(forwarded.Body)
	forwarded.Body.Close()
	if err != nil || string(data) != "new resource" || forwarded.StatusCode != http.StatusAccepted || forwarded.Header.Get("ETag") != `"current"` {
		t.Fatalf("pass-through response = %d %q, %v", forwarded.StatusCode, data, err)
	}
	base := srv.URL + "/v1/spaces/cloud-project/overview"

	resp := open(t, t.Context(), "GET", base, "")
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(body), "Turbines") {
		t.Fatalf("cloud overview = %d %s", resp.StatusCode, body)
	}
	stream := open(t, t.Context(), "GET", base+"/events", "")
	defer stream.Body.Close()
	if f := readFrame(t, bufio.NewReader(stream.Body)); f.event != "snapshot" || !strings.Contains(f.data, "cloud-project") {
		t.Fatalf("cloud stream = %d %+v", stream.StatusCode, f)
	}
}

package cloud_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/transcript"
)

func TestCloudArtifactTranscriptHistoryAndSSE(t *testing.T) {
	const threadID, key = "thread_artifact", "widget:report"
	const cloudPath = "/v1/threads/" + threadID
	at := time.Unix(1700000000, 0).UTC()
	initial := sessionevents.PresentationEvent{
		Kind: sessionevents.PresentationArtifact, Presented: true,
		Artifact: &sessionevents.ArtifactEvent{Title: "Report draft", WidgetCode: "<p>Draft</p>"},
	}
	code := strings.Repeat("<p>Report</p>", 200_000)
	final := initial
	final.Artifact = &sessionevents.ArtifactEvent{Title: "Final report", WidgetCode: code}
	app := json.RawMessage(`{"app_id":"report-app","title":"Published report","kind":"artifact"}`)
	artifact := func(seq int64, projectionKey string, presentation *sessionevents.PresentationEvent) sessionevents.Event {
		return sessionevents.Event{
			Seq: seq, SessionID: threadID, Type: sessionevents.TypeArtifact, At: at,
			ProjectionKey: projectionKey, ProjectionOp: sessionevents.ProjectionReplace, Artifact: presentation,
		}
	}
	savedApp := sessionevents.Event{
		Seq: 5, SessionID: threadID, Type: "acp_tool", At: at,
		ACP: &sessionevents.ACPEvent{ID: threadID, ToolCalls: []sessionevents.ACPToolCall{{ID: "save", ToolName: "create_artifact", Status: "completed", RawOutput: app}}},
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/jaz-server":
			fmt.Fprint(w, `{"ok":true,"mode":"cloud","auth":"oidc"}`)
		case "/v1/auth/me":
			fmt.Fprint(w, `{"user_id":"user","org_id":"org","role":"admin"}`)
		case cloudPath:
			fmt.Fprintf(w, `{"id":%q,"run_id":%q,"status":"idle"}`, threadID, threadID)
		case cloudPath + "/messages":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"events": []sessionevents.Event{
				artifact(1, "source:1", &final), artifact(2, key, &final), artifact(3, "source:3", &final), savedApp,
			}})
		case cloudPath + "/events":
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("X-Jaz-Swarm", "true")
			if r.URL.Query().Get("format") == "session" {
				for _, ev := range []sessionevents.Event{artifact(2, key, &final), savedApp} {
					if ev.Seq == savedApp.Seq {
						fmt.Fprint(w, ": live\n\n")
					}
					data, _ := json.Marshal(ev)
					fmt.Fprintf(w, "id: %d\nevent: %s\ndata: %s\n\n", ev.Seq, ev.Type, data)
				}
				return
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	cloud := cloudsync.New(store, nil)
	if _, err := cloud.Connect(t.Context(), cloudsync.ConnectRequest{URL: upstream.URL, Token: "test-token"}); err != nil {
		t.Fatal(err)
	}
	messages := sessionsapi.NewMessagesHandler(transcript.NewService(store, nil)).WithCloud(cloud)
	handler := (&server.Server{Store: store, Cloud: cloud, Routes: server.Routes{
		{Pattern: "GET /v1/threads/{id}/messages", Handler: messages},
	}}).Handler()
	get := func(path string) string {
		t.Helper()
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, path, nil))
		if res.Code != http.StatusOK {
			t.Fatalf("GET %s = %d", path, res.Code)
		}
		if res.Header().Get("Content-Type") == "text/event-stream" && res.Header().Get("X-Jaz-Swarm") != "true" {
			t.Fatal("proxy dropped swarm availability from the thread stream")
		}
		return res.Body.String()
	}
	history := func(path string) []sessionevents.Event {
		t.Helper()
		body := get(path)
		var result struct{ Events []sessionevents.Event }
		if err := json.Unmarshal([]byte(body), &result); err != nil {
			t.Fatalf("decode history %s (%d bytes): %v", path, len(body), err)
		}
		return result.Events
	}
	stream := func(path string) []sessionevents.Event {
		t.Helper()
		var result []sessionevents.Event
		body := get(path)
		if !strings.Contains(body, "\n\n: live\n\nid: ") {
			t.Fatal("cloud proxy lost the boundary between replay and live delivery")
		}
		for _, line := range strings.Split(body, "\n") {
			if data, ok := strings.CutPrefix(line, "data: "); ok {
				var ev sessionevents.Event
				if err := json.Unmarshal([]byte(data), &ev); err != nil {
					t.Fatal(err)
				}
				result = append(result, ev)
			}
		}
		return result
	}
	checkArtifact := func(ev sessionevents.Event, seq int64, want sessionevents.PresentationEvent) {
		t.Helper()
		if ev.Seq != seq || ev.Artifact == nil || ev.Artifact.Artifact == nil || !ev.Artifact.Presented ||
			ev.ProjectionKey != key || ev.ProjectionOp != sessionevents.ProjectionReplace ||
			ev.Artifact.Artifact.Title != want.Artifact.Title || ev.Artifact.Artifact.WidgetCode != want.Artifact.WidgetCode {
			t.Fatalf("artifact seq %d missing or changed (got event seq %d, key %q)", seq, ev.Seq, ev.ProjectionKey)
		}
	}
	readTool := func(ev sessionevents.Event) sessionevents.ACPToolCall {
		t.Helper()
		if ev.ACP == nil || len(ev.ACP.ToolCalls) != 1 || ev.ACP.ToolCalls[0].ToolName != "create_artifact" {
			t.Fatalf("missing create_artifact result at seq %d", ev.Seq)
		}
		return ev.ACP.ToolCalls[0]
	}
	paged := history(cloudPath + "/messages?limit=200")
	if len(paged) != 4 || string(readTool(paged[3]).RawOutput) != string(app) {
		t.Fatal("canonical history dropped the app after a large artifact page")
	}
	checkArtifact(paged[1], 2, final)
	live := stream(cloudPath + "/events?format=session&after_seq=1")
	if len(live) != 2 || string(readTool(live[1]).RawOutput) != string(app) {
		t.Fatal("canonical stream dropped the artifact or app")
	}
	checkArtifact(live[0], 2, final)
}

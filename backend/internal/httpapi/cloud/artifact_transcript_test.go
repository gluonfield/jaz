package cloud_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/transcript"
)

func TestCloudArtifactTranscriptHistoryAndSSE(t *testing.T) {
	const threadID, key = "thread_artifact", "widget:report"
	const cloudPath = "/v1/threads/" + threadID
	const localPath = "/v1/sessions/" + threadID
	at := time.Unix(1700000000, 0).UTC()
	initial := sessionevents.PresentationEvent{
		Kind: sessionevents.PresentationArtifact, Presented: true,
		Artifact: &sessionevents.ArtifactEvent{Title: "Report draft", WidgetCode: "<p>Draft</p>"},
	}
	code := strings.Repeat("<p>Report</p>", 200_000)
	final := initial
	final.Artifact = &sessionevents.ArtifactEvent{Title: "Final report", WidgetCode: code}
	hidden := initial
	hidden.Presented = false
	placeMap := sessionevents.PresentationEvent{
		Kind: sessionevents.PresentationMap, Presented: true,
		Map: &sessionevents.PlaceMap{Title: "Locations", Places: []sessionevents.Place{{Name: "Workshop", Latitude: 51.5, Longitude: 0.1}}},
	}
	app := json.RawMessage(`{"app_id":"report-app","title":"Published report","kind":"artifact"}`)
	draft := json.RawMessage(`{"draft_id":"report-draft","bundle_sha256":"hash","title":"Approval","sequence":9007199254740993}`)
	wrapped := func(value sessionevents.PresentationEvent) map[string]any {
		return map[string]any{"artifact": value, "replace_key": key}
	}
	rawEvent := func(seq int64, typ, projectionKey string, payload any) storage.CloudThreadEvent {
		t.Helper()
		body, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		return storage.CloudThreadEvent{ThreadID: threadID, Seq: seq, Type: typ, ProjectionKey: projectionKey, PayloadJSON: body, CreatedAt: at}
	}
	raw := []storage.CloudThreadEvent{
		rawEvent(1, sessionevents.TypeArtifact, "unused", wrapped(initial)),
		rawEvent(2, sessionevents.TypeArtifact, key, final),
		rawEvent(3, sessionevents.TypeArtifact, "", wrapped(hidden)),
		rawEvent(4, sessionevents.TypeArtifact, "map:workshop", placeMap),
		rawEvent(5, "tool_result", "", map[string]any{"call_id": "save", "tool": "publish_app", "output": string(app)}),
		rawEvent(6, "tool_result", "", map[string]any{"call_id": "held", "tool": "publish_app", "output": draft}),
		rawEvent(7, "tool_result", "", map[string]any{"call_id": "failed", "tool": "publish_app", "status": "failed", "output": string(app), "error": "save failed"}),
	}

	artifact := func(seq int64, projectionKey string, presentation *sessionevents.PresentationEvent) sessionevents.Event {
		return sessionevents.Event{
			Seq: seq, SessionID: threadID, Type: sessionevents.TypeArtifact, At: at,
			ProjectionKey: projectionKey, ProjectionOp: sessionevents.ProjectionReplace, Artifact: presentation,
		}
	}
	savedApp := sessionevents.Event{
		Seq: 5, SessionID: threadID, Type: "acp_tool", At: at,
		ACP: &sessionevents.ACPEvent{ID: threadID, ToolCalls: []sessionevents.ACPToolCall{{ID: "save", ToolName: "publish_app", Status: "completed", RawOutput: app}}},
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
			if r.URL.Query().Get("format") == "session" {
				for _, ev := range []sessionevents.Event{artifact(2, key, &final), savedApp} {
					data, _ := json.Marshal(ev)
					fmt.Fprintf(w, "id: %d\nevent: %s\ndata: %s\n\n", ev.Seq, ev.Type, data)
				}
				return
			}
			after, _ := strconv.ParseInt(r.URL.Query().Get("after_seq"), 10, 64)
			for _, ev := range raw {
				if ev.Seq <= after || (after == 0 && r.URL.Query().Get("once") == "1" && ev.Seq > 1) {
					continue
				}
				data, _ := json.Marshal(ev)
				fmt.Fprintf(w, "id: %d\nevent: %s\ndata: %s\n\n", ev.Seq, ev.Type, data)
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
		{Pattern: "GET /v1/sessions/{session}/messages", Handler: messages},
		{Pattern: "GET /v1/threads/{id}/messages", Handler: http.HandlerFunc(messages.CanonicalHistory)},
	}}).Handler()
	get := func(path string) string {
		t.Helper()
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, path, nil))
		if res.Code != http.StatusOK {
			t.Fatalf("GET %s = %d", path, res.Code)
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
		for _, line := range strings.Split(get(path), "\n") {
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
		if ev.ACP == nil || len(ev.ACP.ToolCalls) != 1 || ev.ACP.ToolCalls[0].ToolName != "publish_app" {
			t.Fatalf("missing publish_app result at seq %d", ev.Seq)
		}
		return ev.ACP.ToolCalls[0]
	}
	checkProjected := func(events []sessionevents.Event) {
		t.Helper()
		if len(events) != 6 {
			t.Fatalf("expected replacement, hidden frame, map and three tool results, got %d events", len(events))
		}
		checkArtifact(events[0], 2, final)
		if events[1].Seq != 3 || events[1].Artifact != nil || events[1].ProjectionKey != "" {
			t.Fatal("unpresented artifact exposed content or replaced the visible artifact")
		}
		if ev := events[2]; ev.Artifact == nil || ev.Artifact.Map == nil || ev.Artifact.Map.Title != "Locations" ||
			ev.ProjectionKey != "map:workshop" || ev.ProjectionOp != sessionevents.ProjectionReplace {
			t.Fatal("bare map lost its replacement identity")
		}
		for index, field := range []string{"app_id", "draft_id", "error"} {
			call := readTool(events[index+3])
			var out map[string]any
			if err := json.Unmarshal(call.RawOutput, &out); err != nil || out[field] == nil {
				t.Fatalf("publish_app output at seq %d = %s", events[index+3].Seq, call.RawOutput)
			}
			if field == "error" && (call.Status != "failed" || out["app_id"] != nil) {
				t.Fatal("failed publication masqueraded as a saved app")
			}
			if field == "draft_id" && string(call.RawOutput) != string(draft) {
				t.Fatalf("structured output changed on the wire: %s", call.RawOutput)
			}
		}
	}

	before := history(localPath + "/messages")
	if len(before) != 1 {
		t.Fatalf("initial legacy history contains %d events", len(before))
	}
	checkArtifact(before[0], 1, initial)
	checkProjected(stream(localPath + "/events?after_seq=1"))
	checkProjected(history(localPath + "/messages"))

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

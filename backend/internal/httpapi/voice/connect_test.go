package voice

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wins/jaz/backend/internal/bots"
	inststore "github.com/wins/jaz/backend/internal/instructions"
	"github.com/wins/jaz/backend/internal/sessionevents"
	"github.com/wins/jaz/backend/internal/storage"
	sqlitestore "github.com/wins/jaz/backend/internal/storage/sqlite"
	"github.com/wins/jaz/backend/internal/voice/live"
)

type voiceTransport func(*http.Request) (*http.Response, error)

func (f voiceTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestConnectBootstrapsSelectedBot(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	type textPart struct{ Type, Text string }
	type item struct {
		Type, Role string
		Content    []textPart
	}
	type sessionConfig struct {
		Instructions string `json:"instructions"`
		Input        []item `json:"input"`
		InitialItems []item `json:"initial_items"`
	}
	var config sessionConfig
	var wireBody string
	original := http.DefaultTransport
	t.Cleanup(func() {
		http.DefaultTransport = original
	})
	http.DefaultTransport = voiceTransport(func(r *http.Request) (*http.Response, error) {
		data, err := io.ReadAll(r.Body)
		if err != nil {
			t.Fatal(err)
		}
		var body struct {
			Session sessionConfig `json:"session"`
		}
		if err := json.Unmarshal(data, &body); err != nil {
			t.Fatal(err)
		}
		config = body.Session
		wireBody = string(data)
		answer := "v=0\r\nanswer"
		if r.URL.Host == "api.openai.com" {
			answer = `{"transport":{"sdp":"v=0\r\nanswer"}}`
		}
		return &http.Response{StatusCode: http.StatusCreated, Body: io.NopCloser(strings.NewReader(answer))}, nil
	})

	docs := inststore.NewLocalFSStore(root, inststore.WithBotHomeResolver(bots.HomeResolver(store)))
	service := live.NewService(store, func(string) (live.Credential, error) {
		return live.Credential{Token: "fixture"}, nil
	}, docs)
	spoken := live.NewTranscript(store, sessionevents.New())
	handler := NewHandler(service, spoken)

	for _, provider := range []string{live.ProviderOAuth, live.ProviderAPI} {
		t.Run(provider, func(t *testing.T) {
			if _, err := service.SaveSettings(live.Settings{Agent: "openai", Provider: provider}); err != nil {
				t.Fatal(err)
			}
			for _, name := range []string{"Prime", "Second Bot", "ordinary"} {
				t.Run(name, func(t *testing.T) {
					input := storage.CreateSession{Title: name, Slug: name, SourceType: storage.SourceBot}
					if name == "ordinary" {
						input.SourceType = ""
						input.Title = "Prime"
					} else {
						input.RuntimeRef = &storage.RuntimeRef{Cwd: t.TempDir(), Agent: "antigravity"}
					}
					session, err := store.CreateSession(input)
					if err != nil {
						t.Fatal(err)
					}
					if input.SourceType == storage.SourceBot {
						if err := store.SaveBot(storage.BotRecord{ThreadID: session.ID, Kind: bots.KindBot, Prompt: "Private agent instructions."}); err != nil {
							t.Fatal(err)
						}
						writeFixture(t, input.RuntimeRef.Cwd, "BOTS.md", name+" coordinates the observatory.")
						writeFixture(t, input.RuntimeRef.Cwd, "MEMORY.md", name+" raw memory dump still said ChatGPT.")
						seedBotVoiceHistory(t, store, spoken, session.ID, name)
					}
					connect := func(want string) {
						t.Helper()
						chatContext := "Current chat context (background only; earlier actions may already be complete):\nThread: " + name
						body, err := json.Marshal(map[string]string{"session_id": session.ID, "sdp": "v=0\r\noffer", "context": chatContext})
						if err != nil {
							t.Fatal(err)
						}
						response := httptest.NewRecorder()
						handler.Connect(response, httptest.NewRequest(http.MethodPost, "/v1/voice/connect", bytes.NewReader(body)))
						if response.Code != http.StatusCreated {
							t.Fatalf("connect = %d: %s", response.Code, response.Body.String())
						}
						if header := response.Header().Get("Server-Timing"); !strings.Contains(header, "voice_context;dur=") || !strings.Contains(header, "voice_upstream;dur=") {
							t.Errorf("connect did not report startup durations: %q", header)
						}
						wantVoice := "cove"
						if provider == live.ProviderAPI {
							wantVoice = "marin"
						}
						if response.Header().Get("X-Jaz-Voice-Provider") != provider || response.Header().Get("X-Jaz-Voice-Name") != wantVoice {
							t.Errorf("voice headers = (%q, %q), want (%q, %q)", response.Header().Get("X-Jaz-Voice-Provider"), response.Header().Get("X-Jaz-Voice-Name"), provider, wantVoice)
						}
						instructions := config.Instructions
						items := config.Input
						unexpected := config.InitialItems
						if provider == live.ProviderOAuth {
							items, unexpected = unexpected, items
						}
						if unexpected != nil {
							t.Fatal("request mixed the public Live and Codex startup schemas")
						}
						for _, required := range []string{
							"## Identity",
							"Your name is " + want + ".",
							`"I'm ` + want + `."`,
							"Never identify yourself as ChatGPT, Codex, or OpenAI.",
							"## Call Boundary",
							"Jaz desktop app",
							"Jaz side browser",
							"Do not answer from these instructions: say you're checking, delegate the question",
						} {
							if !strings.Contains(instructions, required) {
								t.Errorf("voice instructions missing %q", required)
							}
						}
						for _, private := range []string{"Private agent instructions.", "Private ACP text.", "Private internal turn.", "raw memory dump"} {
							if strings.Contains(wireBody, private) {
								t.Errorf("private or raw memory text reached the voice provider: %q", private)
							}
						}
						if name == "ordinary" {
							if !strings.Contains(instructions, chatContext) || items != nil {
								t.Fatal("ordinary voice did not retain its client context")
							}
							return
						}
						if len(items) != 1 || items[0].Type != "message" || items[0].Role != "developer" || len(items[0].Content) != 1 || items[0].Content[0].Type != "input_text" {
							t.Fatalf("expected exactly 1 developer startup item and zero live turns, got: %#v", items)
						}
						briefing := items[0].Content[0].Text
						if len(briefing) > 2500 {
							t.Errorf("startup_context length = %d, want <= 2500", len(briefing))
						}
						if !strings.HasPrefix(briefing, "<startup_context>") || !strings.HasSuffix(briefing, "</startup_context>") {
							t.Errorf("startup_context missing wrapper tags: %q", briefing)
						}
						for _, expected := range []string{
							"You are " + want + ", on a live voice call in Jaz.",
							"## Call Boundary",
							"## Bot Role",
							"Selected chat agent: antigravity.",
							name + " coordinates the observatory.",
							"## Active Tasks",
							name + " must check the mirrors.",
							"## Recent Conversation Background",
							name + " typed question.",
							name + " public reply.",
							name + " spoken question.",
							name + " spoken reply.",
							name + " follow-up with no transcript.",
						} {
							if !strings.Contains(briefing, expected) {
								t.Errorf("startup_context missing %q:\n%s", expected, briefing)
							}
						}
						if strings.Count(briefing, name+" spoken question.") != 1 {
							t.Errorf("voice_context duplicate was not collapsed in startup_context:\n%s", briefing)
						}
						if strings.Contains(briefing, "spoken partial") {
							t.Errorf("superseded voice partial leaked into startup_context:\n%s", briefing)
						}
						if strings.Contains(wireBody, "Current chat context") || strings.Contains(instructions, "typed question.") ||
							(name == "Second Bot" && strings.Contains(wireBody, "Prime coordinates")) {
							t.Error("unrelated context reached the provider")
						}
					}
					if name == "ordinary" {
						connect("Jaz")
						return
					}
					connect(name)
					if err := store.UpdateSessionTitle(session.ID, "Renamed "+name); err != nil {
						t.Fatal(err)
					}
					connect("Renamed " + name)
				})
			}
		})
	}
}

func TestPrewarmReturnsVoiceHeaders(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	service := live.NewService(store, func(string) (live.Credential, error) {
		return live.Credential{Token: "fixture", AccountID: "acct"}, nil
	}, nil)
	handler := NewHandler(service, nil)
	response := httptest.NewRecorder()
	handler.Prewarm(response, httptest.NewRequest(http.MethodPost, "/v1/voice/prewarm", nil))
	if response.Code != http.StatusNoContent {
		t.Fatalf("prewarm = %d: %s", response.Code, response.Body.String())
	}
	if response.Header().Get("X-Jaz-Voice-Provider") != live.ProviderOAuth || response.Header().Get("X-Jaz-Voice-Name") != "cove" {
		t.Fatalf("prewarm headers = %v", response.Header())
	}
}

func TestConnectRejectsMissingThreadBeforeResolvingCredentials(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	service := live.NewService(store, func(string) (live.Credential, error) {
		t.Fatal("missing thread reached provider credentials")
		return live.Credential{}, nil
	}, nil)
	handler := NewHandler(service, nil)
	response := httptest.NewRecorder()
	handler.Connect(response, httptest.NewRequest(http.MethodPost, "/v1/voice/connect", strings.NewReader(`{"sdp":"v=0\r\noffer","session_id":"missing"}`)))
	if response.Code != http.StatusNotFound {
		t.Fatalf("missing thread = %d: %s", response.Code, response.Body.String())
	}
}

func seedBotVoiceHistory(t *testing.T, store *sqlitestore.Store, spoken *live.Transcript, id, name string) {
	t.Helper()
	at := time.Now().Add(-time.Minute)
	if _, err := store.OpenCommitment(storage.Commitment{BotID: id, Request: name + " must check the mirrors."}); err != nil {
		t.Fatal(err)
	}
	if err := store.AppendMessageRecords(id,
		storage.Message{Role: "user", FromUser: true, Content: name + " typed question.", CreatedAt: at},
		storage.Message{Role: "user", Content: "Private internal turn.", CreatedAt: at},
		storage.Message{Role: "user", FromUser: true, Content: name + " spoken question.", CreatedAt: at.Add(2 * time.Second), Blocks: []storage.Block{{Type: storage.BlockTypeVoiceContext, ID: "previous"}}},
		storage.Message{Role: "user", FromUser: true, Content: name + " follow-up with no transcript.", CreatedAt: at.Add(4 * time.Second), Blocks: []storage.Block{{Type: storage.BlockTypeVoiceContext, ID: "previous"}}},
	); err != nil {
		t.Fatal(err)
	}
	var tools []sessionevents.ACPToolCall
	for i := range 7 {
		label := fmt.Sprintf("Old tool %d", i)
		tools = append(tools, sessionevents.ACPToolCall{ID: label, Title: label + strings.Repeat(" detail", 36), Status: "completed"})
	}
	tools = append(tools, sessionevents.ACPToolCall{ID: "fixture", Title: "Check the observatory schedule", Status: "completed"})
	if err := store.AppendSessionEvents(id,
		sessionevents.Event{Type: sessionevents.TypeRoomMessage, At: at.Add(time.Second),
			RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "bot", BotID: id, Text: name + " public reply."}},
		sessionevents.Event{Type: "acp_message", Content: "Private ACP text.", ACP: &sessionevents.ACPEvent{ID: id}},
		sessionevents.Event{Type: "acp", ACP: &sessionevents.ACPEvent{ID: id, ToolCalls: tools}},
	); err != nil {
		t.Fatal(err)
	}
	// Simulate partial delta followed by final replacement on the same utterance ID.
	if err := spoken.Append(id, []sessionevents.VoiceMessage{
		{ID: "query", CallID: "previous", Role: "user", Text: name + " spoken partial", At: at.Add(2 * time.Second)},
	}); err != nil {
		t.Fatal(err)
	}
	if err := spoken.Append(id, []sessionevents.VoiceMessage{
		{ID: "query", CallID: "previous", Role: "user", Text: name + " spoken question.", At: at.Add(2 * time.Second)},
		{ID: "answer", CallID: "previous", Role: "assistant", Text: name + " spoken reply.", At: at.Add(3 * time.Second)},
	}); err != nil {
		t.Fatal(err)
	}
	var activity []sessionevents.Event
	for range 260 {
		activity = append(activity, sessionevents.Event{
			Type:        sessionevents.TypeBotActivity,
			BotActivity: &sessionevents.BotActivityEvent{Kind: "message_received", Label: "Worker"},
		})
	}
	if err := store.AppendSessionEvents(id, activity...); err != nil {
		t.Fatal(err)
	}
}

func writeFixture(t *testing.T, root, name, text string) {
	t.Helper()
	path := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

package voice

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jazmem/pkg/jazmem"
	"github.com/wins/jaz/backend/internal/bots"
	inststore "github.com/wins/jaz/backend/internal/instructions"
	"github.com/wins/jaz/backend/internal/memoryservice"
	"github.com/wins/jaz/backend/internal/sessionevents"
	"github.com/wins/jaz/backend/internal/settings"
	"github.com/wins/jaz/backend/internal/storage"
	sqlitestore "github.com/wins/jaz/backend/internal/storage/sqlite"
	"github.com/wins/jaz/backend/internal/voice/live"
)

type voiceTransport func(*http.Request) (*http.Response, error)

func (f voiceTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestConnectUsesCurrentBotIdentity(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	memory, err := jazmem.Open(jazmem.Config{Root: filepath.Join(root, "memory"), DBPath: filepath.Join(root, "memory.sqlite")})
	if err != nil {
		t.Fatal(err)
	}
	defer memory.Close()
	docs := inststore.NewLocalFSStore(root, inststore.WithBotHomeResolver(bots.HomeResolver(store)))
	service := live.NewService(store, func(string) (live.Credential, error) {
		return live.Credential{Token: "fixture"}, nil
	}, docs, memoryservice.New(memory, store, nil, ""))
	spoken := live.NewTranscript(store, sessionevents.New())
	handler := NewHandler(service, spoken)
	for file, content := range map[string]string{
		"LONG_TERM.md":  "A durable detail shared across Jaz.",
		"SHORT_TERM.md": "A current project in Jaz memory.",
		"daily/" + time.Now().Format("2006-01-02") + ".md": "A fresh daily update.",
	} {
		writeFixture(t, memory.Root(), file, content)
	}
	var instructions string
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
			Session struct {
				Instructions string `json:"instructions"`
			} `json:"session"`
		}
		if err := json.Unmarshal(data, &body); err != nil {
			t.Fatal(err)
		}
		instructions = body.Session.Instructions
		answer := "v=0\r\nanswer"
		if r.URL.Host == "api.openai.com" {
			answer = `{"transport":{"sdp":"v=0\r\nanswer"}}`
		}
		return &http.Response{StatusCode: http.StatusCreated, Body: io.NopCloser(strings.NewReader(answer))}, nil
	})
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
						writeFixture(t, input.RuntimeRef.Cwd, "MEMORY.md", name+" remembers the telescope.")
						seedBotVoiceHistory(t, store, spoken, session.ID, name)
					}
					connect := func(want string, memoryEnabled bool) {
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
						if !strings.HasPrefix(instructions, "You are "+want+",") || !strings.Contains(instructions, `"I'm `+want+`."`) {
							t.Errorf("voice instructions do not identify as %q", want)
						}
						for _, kept := range []string{"Jaz desktop app", "Jaz side browser", "Do not answer from these instructions: say you're checking, delegate the question"} {
							if !strings.Contains(instructions, kept) {
								t.Errorf("lost voice context or policy: %q", kept)
							}
						}
						for _, private := range []string{"Private agent instructions.", "Private ACP text.", "Private internal turn."} {
							if strings.Contains(instructions, private) {
								t.Errorf("private text reached the voice provider: %q", private)
							}
						}
						if name == "ordinary" {
							if !strings.Contains(instructions, chatContext) || strings.Contains(instructions, "## Bot memory") {
								t.Fatal("ordinary voice did not retain its client context")
							}
							return
						}
						for _, expected := range []string{
							"Selected chat agent: antigravity.",
							name + " coordinates the observatory.",
							name + " remembers the telescope.",
							name + " must check the mirrors.",
							"user: " + name + " typed question.",
							"assistant: " + name + " public reply.",
							"user: " + name + " spoken question.",
							"user: " + name + " follow-up with no transcript.",
							"assistant: " + name + " spoken reply.",
							"Check the observatory schedule: completed",
						} {
							if !strings.Contains(instructions, expected) {
								t.Errorf("provider instructions missing %q", expected)
							}
						}
						if strings.Count(instructions, "user: "+name+" spoken question.") != 1 {
							t.Error("the spoken question appeared more than once")
						}
						for _, horizon := range []string{"A durable detail", "A current project", "A fresh daily update"} {
							if strings.Contains(instructions, horizon) != memoryEnabled {
								t.Errorf("memory gate did not apply to %q", horizon)
							}
						}
						if strings.Contains(instructions, chatContext) ||
							(name == "Second Bot" && strings.Contains(instructions, "Prime remembers")) {
							t.Error("unrelated context reached the provider")
						}
					}
					if name == "ordinary" {
						connect("Jaz", true)
						return
					}
					connect(name, true)
					if err := store.UpdateSessionTitle(session.ID, "Renamed "+name); err != nil {
						t.Fatal(err)
					}
					if _, err := settings.SaveMemorySettings(store, settings.MemorySettings{Enabled: false}); err != nil {
						t.Fatal(err)
					}
					connect("Renamed "+name, false)
					if _, err := settings.SaveMemorySettings(store, settings.MemorySettings{Enabled: true}); err != nil {
						t.Fatal(err)
					}
				})
			}
		})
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
	}, nil, nil)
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
	if err := store.AppendSessionEvents(id,
		sessionevents.Event{Type: sessionevents.TypeRoomMessage, At: at.Add(time.Second),
			RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "bot", BotID: id, Text: name + " public reply."}},
		sessionevents.Event{Type: "acp_message", Content: "Private ACP text.", ACP: &sessionevents.ACPEvent{ID: id}},
		sessionevents.Event{Type: "acp", ACP: &sessionevents.ACPEvent{ID: id, ToolCalls: []sessionevents.ACPToolCall{
			{ID: "fixture", Title: "Check the observatory schedule", Status: "completed"},
		}}},
	); err != nil {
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

package acp

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/modelcatalog"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/skills"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol/prompt"
)

type codexTransport func(*http.Request) (*http.Response, error)

func (f codexTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestJazCodexPrefixAndResume(t *testing.T) {
	root := t.TempDir()
	home := runtimefiles.New(root).ACPCodexHome
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	login := func(token string) {
		writeJazFile(t, filepath.Join(home, "auth.json"), fmt.Sprintf(`{"auth_mode":"chatgpt","tokens":{"access_token":%q,"account_id":"account","refresh_token":"owned-by-cli"}}`, token))
	}
	login("first")
	writeJazFile(t, filepath.Join(home, "models_cache.json"), `{"models":[{"slug":"gpt-6.3-astra","display_name":"Test","visibility":"list","context_window":32768,"supported_reasoning_levels":[{"effort":"high"},{"effort":"persistent"}]}]}`)
	writeJazFile(t, filepath.Join(root, "skills", "review", "SKILL.md"), "---\nname: review\ndescription: Review code\n---\nprivate instructions")
	writeJazFile(t, filepath.Join(root, "plugins", "sample", "skills", "plan", "SKILL.md"), "---\nname: plan\ndescription: Plan work\n---\nprivate plugin")
	agents := BuiltinAgents()
	m := NewManager(store, Config{
		Root: root, Workspace: t.TempDir(), ModelCatalog: modelcatalog.NewService(nil),
		Agents:       AgentCatalog{AgentJaz: agents[AgentJaz], AgentCodex: agents[AgentCodex]},
		SystemPrompt: testPrompt("stable policy"),
		TurnContext: func(ctx context.Context, cwd, _ string) (prompt.Sections, error) {
			index, err := skills.PromptForContext(ctx, cwd, func(cwd string) (skills.Catalog, error) {
				return skills.LoadForWorkspace(root, cwd)
			})
			return prompt.Sections{{Kind: prompt.Skills, Text: index}, {Kind: prompt.Instructions, Text: "current instructions"}}, err
		},
	}, nil)
	defer m.Close()
	opts, err := m.AgentOptions(t.Context(), AgentOptionsRequest{Agent: AgentJaz, Name: "OpenAI"})
	if err != nil || len(opts.Agents) != 1 || len(opts.Agents[0].Models) != 1 || opts.Agents[0].Models[0].ContextLength != 32768 {
		t.Fatalf("options: %+v %v", opts, err)
	}
	if err := m.CheckSpawn(SpawnRequest{ACPAgent: AgentJaz, Model: "unlisted"}); err == nil {
		t.Fatal("accepted unlisted model")
	}
	for _, effort := range []string{"low", "persistent"} {
		if err := m.CheckSpawn(SpawnRequest{ACPAgent: AgentJaz, Model: "gpt-6.3-astra", ReasoningEffort: effort}); err == nil {
			t.Fatalf("accepted unsupported reasoning effort %s", effort)
		}
	}
	if err := m.CheckSpawn(SpawnRequest{ACPAgent: AgentJaz, CloudCredentialProfileID: "acp:codex"}); err == nil {
		t.Fatal("accepted Cloud profile")
	}
	type request struct {
		Instructions, Tools, Input json.RawMessage
		CacheKey                   json.RawMessage `json:"prompt_cache_key"`
		Model                      string
		Reasoning                  struct{ Effort string }
		token                      string
	}
	requests := make(chan request, 3)
	transport := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = transport })
	http.DefaultTransport = codexTransport(func(r *http.Request) (*http.Response, error) {
		if !strings.HasSuffix(r.URL.Path, "/responses") || r.Header.Get("chatgpt-account-id") != "account" {
			t.Error("unexpected request outside the Codex account responses endpoint")
			return nil, fmt.Errorf("unexpected provider request")
		}
		var req request
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			return nil, err
		}
		req.token = r.Header.Get("Authorization")
		select {
		case requests <- req:
		default:
			return nil, fmt.Errorf("unexpected extra Codex request")
		}
		if req.token == "Bearer revoked" {
			return &http.Response{StatusCode: 401, Body: io.NopCloser(strings.NewReader(`{"error":"revoked"}`))}, nil
		}
		stream := `data: {"type":"response.output_text.delta","delta":"answer"}

data: {"type":"response.completed","response":{"id":"r","status":"completed","usage":{"input_tokens":10,"output_tokens":2},"output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"answer"}]}]}}

`
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(stream)), Header: http.Header{"Content-Type": {"text/event-stream"}}}, nil
	})
	spawned, err := m.Spawn(t.Context(), SpawnRequest{ACPAgent: AgentJaz, Model: "gpt-6.3-astra", ReasoningEffort: "high"})
	if err != nil {
		t.Fatal(err)
	}
	send := func(msg string) request {
		t.Helper()
		if _, err := m.Send(t.Context(), SendRequest{Session: spawned.SessionID, Message: msg, FromUser: true}); err != nil {
			t.Fatal(err)
		}
		done, err := m.Wait(t.Context(), WaitRequest{Session: spawned.SessionID, Timeout: 5 * time.Second})
		if err != nil || done.State != StateIdle || done.Assistant != "answer" {
			t.Fatalf("state %s, reply %q: %s %v", done.State, done.Assistant, done.Error, err)
		}
		if len(requests) != 1 {
			t.Fatalf("got %d provider calls, want one", len(requests))
		}
		return <-requests
	}
	m.teardown(spawned.SessionID)
	first := send("question one")
	if first.Model != "gpt-6.3-astra" || first.Reasoning.Effort != "high" || first.token != "Bearer first" || string(first.Instructions) != `"stable policy"` || !bytes.Contains(first.Tools, []byte("skills_read")) {
		t.Fatal("incorrect provider request")
	}
	for _, want := range []string{"skill://local/review", "skill://sample/plan", "skill://builtin/anatomy", "current instructions", "question one"} {
		if bytes.Count(first.Input, []byte(want)) != 1 {
			t.Errorf("missing or duplicate %q", want)
		}
	}
	for _, unexpected := range []string{filepath.Join(root, "skills"), "private instructions", "private plugin", "owned-by-cli"} {
		if bytes.Contains(first.Input, []byte(unexpected)) {
			t.Errorf("leaked %q", unexpected)
		}
	}
	login("second")
	writeJazFile(t, filepath.Join(root, "skills", "delta", "SKILL.md"), "---\nname: delta\ndescription: New skill\n---\nbody")
	m.teardown(spawned.SessionID)
	next := send("question two")
	if next.token != "Bearer second" || !bytes.Contains(next.Input, []byte("question one")) || !bytes.Contains(next.Input, []byte("question two")) || !bytes.Contains(next.Input, []byte("skill://local/delta")) {
		t.Fatal("lost history, credential or skill update")
	}
	if !bytes.Equal(first.Instructions, next.Instructions) || !bytes.Equal(first.Tools, next.Tools) || len(first.CacheKey) == 0 || !bytes.Equal(first.CacheKey, next.CacheKey) {
		t.Fatal("cache prefix changed on resume")
	}
	login("revoked")
	if _, err := m.Send(t.Context(), SendRequest{Session: spawned.SessionID, Message: "third", FromUser: true}); err != nil {
		t.Fatal(err)
	}
	done, err := m.Wait(t.Context(), WaitRequest{Session: spawned.SessionID, Timeout: 5 * time.Second})
	if err != nil || done.State != StateFailed || len(requests) == 0 {
		t.Fatalf("expected rejected credentials, got %s: %v", done.State, err)
	}
	for len(requests) > 0 {
		if (<-requests).token != "Bearer revoked" {
			t.Fatal("retried with a different credential")
		}
	}
	token, _, ok := codexAccountAccess(home)
	if !ok || token != "revoked" {
		t.Fatal("the harness changed the CLI login")
	}
}

func writeJazFile(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestJazExpiredLoginsCannotStartOrBecomeDefaults(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	t.Setenv("XAI_API_KEY", "")
	writeJazFile(t, filepath.Join(runtimefiles.New(root).ACPClaudeConfig, ".credentials.json"),
		`{"claudeAiOauth":{"accessToken":"expired","expiresAt":1}}`)
	writeJazFile(t, filepath.Join(root, ".grok", "auth.json"),
		`{"account":{"key":"expired","auth_mode":"oidc","oidc_issuer":"https://auth.x.ai","expires_at":"2001-01-01T00:00:00Z"}}`)
	agents := BuiltinAgents()
	gemini := agents[AgentAntigravity]
	gemini.Env = map[string]string{"GEMINI_API_KEY": "configured"}
	m := NewManager(nil, Config{Root: root, Agents: AgentCatalog{
		AgentJaz: agents[AgentJaz], AgentClaude: agents[AgentClaude], AgentAntigravity: gemini, AgentGrok: agents[AgentGrok],
	}}, nil)
	defer m.Close()
	catalog, err := m.DiscoverModels(t.Context(), AgentJaz)
	if err != nil {
		t.Fatal(err)
	}
	groups := map[string]AgentModel{}
	for _, item := range catalog.Models {
		groups[item.Group] = item
	}
	model, ok := findCapabilityModel(catalog.Models, catalog.DefaultModel)
	if !ok || model.Group != "Antigravity / Gemini" || model.Unavailable != "" {
		t.Fatalf("unexpected default %q", catalog.DefaultModel)
	}
	for _, group := range []string{"Claude", "Grok"} {
		expired := groups[group]
		if expired.Unavailable == "" {
			t.Fatalf("missing sign-in requirement for %s", group)
		}
		if err := m.CheckSpawn(SpawnRequest{ACPAgent: AgentJaz, Model: expired.Value}); err == nil || !strings.Contains(err.Error(), expired.Unavailable) {
			t.Fatalf("%s rejected inconsistently: %v", group, err)
		}
	}
}

func TestJazDoesNotUseAntigravityLoginForDirectGemini(t *testing.T) {
	t.Setenv("JAZ_ACP_GEMINI_API_KEY", "")
	agents := BuiltinAgents()
	agy := antigravityConfig(t, "", "", antigravityListing)
	m := NewManager(nil, Config{Root: t.TempDir(), Agents: AgentCatalog{
		AgentJaz: agents[AgentJaz], AgentAntigravity: agy,
	}, ModelCatalog: modelcatalog.NewService(nil)}, nil)
	defer m.Close()
	native, err := m.AgentOptions(t.Context(), AgentOptionsRequest{Agent: AgentAntigravity})
	if err != nil || len(native.Agents) != 1 || len(native.Agents[0].Models) == 0 || native.Agents[0].ModelsError != "" {
		t.Fatalf("native account unavailable: %+v %v", native, err)
	}
	direct, err := m.AgentOptions(t.Context(), AgentOptionsRequest{Agent: AgentJaz})
	if err != nil || len(direct.Agents) != 1 || len(direct.Agents[0].Models) != 0 || direct.Agents[0].DefaultModel != "" {
		t.Fatalf("native account advertised as direct Gemini: %+v %v", direct, err)
	}
}

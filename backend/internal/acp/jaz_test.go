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

	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/modelcatalog"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/skills"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol/prompt"
)

type codexTransport func(*http.Request) (*http.Response, error)

func (f codexTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func newJazCodexManager(t *testing.T, cfg Config) (*Manager, *sqlitestore.Store) {
	t.Helper()
	home := runtimefiles.New(cfg.Root).ACPCodexHome
	store, err := sqlitestore.New(cfg.Root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	writeJazFile(t, filepath.Join(home, "models_cache.json"), `{"models":[{"slug":"gpt-6.3-astra","display_name":"Test","visibility":"list","context_window":32768,"supported_reasoning_levels":[{"effort":"high"},{"effort":"persistent"}]}]}`)
	jazLogin(t, home, "first")
	agents := BuiltinAgents()
	cfg.Agents = AgentCatalog{AgentJaz: agents[AgentJaz], AgentCodex: agents[AgentCodex]}
	cfg.Workspace = t.TempDir()
	cfg.ModelCatalog = modelcatalog.NewService(nil)
	cfg.SystemPrompt = testPrompt("stable policy")
	m := NewManager(store, cfg, nil)
	t.Cleanup(m.Close)
	return m, store
}

func jazLogin(t *testing.T, home, token string) {
	writeJazFile(t, filepath.Join(home, "auth.json"), fmt.Sprintf(`{"auth_mode":"chatgpt","tokens":{"access_token":%q,"account_id":"account","refresh_token":"owned-by-cli"}}`, token))
}

type jazCodexRequest struct {
	Instructions, Tools, Input json.RawMessage
	CacheKey                   string `json:"prompt_cache_key"`
	Model                      string
	Reasoning                  struct{ Effort string }
	token                      string
}

func captureJazCodex(t *testing.T, mcp http.RoundTripper, respond func(context.Context, jazCodexRequest) string) <-chan jazCodexRequest {
	t.Helper()
	requests := make(chan jazCodexRequest, 4)
	transport := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = transport })
	http.DefaultTransport = codexTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Hostname() == "localhost" || r.URL.Hostname() == "127.0.0.1" {
			return mcp.RoundTrip(r)
		}
		if !strings.HasSuffix(r.URL.Path, "/responses") || r.Header.Get("chatgpt-account-id") != "account" {
			t.Error("unexpected request outside the Codex account responses endpoint")
			return nil, fmt.Errorf("unexpected provider request")
		}
		var req jazCodexRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			return nil, err
		}
		if req.CacheKey == "" || req.CacheKey != r.Header.Get("session_id") {
			t.Error("missing or mismatched Codex cache key and session header")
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
		stream := respond(r.Context(), req)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(stream)), Header: http.Header{"Content-Type": {"text/event-stream"}}}, nil
	})
	return requests
}

func jazTextResponse(text string, input, output int) string {
	return fmt.Sprintf(`data: {"type":"response.output_text.delta","delta":%[1]q}

data: {"type":"response.completed","response":{"id":"reply","status":"completed","usage":{"input_tokens":%[2]d,"output_tokens":%[3]d},"output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":%[1]q}]}]}}

`, text, input, output)
}

func assertJazPrefix(t *testing.T, before, after jazCodexRequest) {
	t.Helper()
	if !bytes.Equal(before.Instructions, after.Instructions) || !bytes.Equal(before.Tools, after.Tools) || before.CacheKey != after.CacheKey {
		t.Fatal("cache prefix changed during tool execution or resume")
	}
	if !bytes.HasPrefix(after.Input, bytes.TrimSuffix(before.Input, []byte("]"))) {
		t.Fatal("existing input items were rewritten")
	}
}

func TestJazCodexPrefixAndResume(t *testing.T) {
	root := t.TempDir()
	home := runtimefiles.New(root).ACPCodexHome
	writeJazFile(t, filepath.Join(root, "skills", "review", "SKILL.md"), "---\nname: review\ndescription: Review code\n---\nprivate instructions")
	writeJazFile(t, filepath.Join(root, "plugins", "sample", "skills", "plan", "SKILL.md"), "---\nname: plan\ndescription: Plan work\n---\nprivate plugin")
	m, store := newJazCodexManager(t, Config{
		Root: root,
		MCPServers: staticMCPServerStore{servers: []mcpconfig.Server{{
			ID: "jaztools", Name: "jaztools", Enabled: true,
			Transport: mcpconfig.TransportStreamableHTTP, URL: "http://localhost/mcp/jaztools",
		}, {
			ID: "jaz_mcp", Name: "jaz_mcp", Enabled: true,
			Transport: mcpconfig.TransportStreamableHTTP, URL: "http://localhost/mcp/proxy",
		}}},
		TurnContext: func(ctx context.Context, cwd, _ string) (prompt.Sections, error) {
			index, err := skills.PromptForContext(ctx, cwd, func(cwd string) (skills.Catalog, error) {
				return skills.LoadForWorkspace(root, cwd)
			})
			return prompt.Sections{{Kind: prompt.Skills, Text: index}, {Kind: prompt.Instructions, Text: "current instructions"}}, err
		},
	})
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
	requests := captureJazCodex(t, codexTransport(jazTestTools), func(_ context.Context, req jazCodexRequest) string {
		if bytes.Contains(req.Input, []byte("question one")) && !bytes.Contains(req.Input, []byte("function_call_output")) {
			return `data: {"type":"response.output_item.added","item":{"id":"ws","type":"web_search_call"}}

data: {"type":"response.output_item.done","item":{"id":"ws","type":"web_search_call","action":{"type":"search","query":"sample"}}}

data: {"type":"response.output_item.done","output_index":1,"item":{"type":"function_call","name":"plugins_search","call_id":"lookup","arguments":"{\"query\":\"sample\"}"}}

data: {"type":"response.output_item.done","output_index":2,"item":{"type":"function_call","name":"ask_user","call_id":"ask","arguments":"{\"questions\":[{\"id\":\"x\",\"question\":\"Which one?\"}]}"}}

data: {"type":"response.output_item.done","output_index":3,"item":{"type":"function_call","name":"call_tool","call_id":"proxy","arguments":"{\"name\":\"jaz_mcp_lookup\",\"arguments\":{}}"}}

data: {"type":"response.completed","response":{"id":"tools","status":"completed","usage":{"input_tokens":8,"input_tokens_details":{"cached_tokens":4},"output_tokens":1}}}

`
		}
		return jazTextResponse("answer", 10, 2)
	})
	spawned, err := m.Spawn(t.Context(), SpawnRequest{ACPAgent: AgentJaz, Model: "gpt-6.3-astra", ReasoningEffort: "high"})
	if err != nil {
		t.Fatal(err)
	}
	send := func(msg string) Job {
		t.Helper()
		if _, err := m.Send(t.Context(), SendRequest{Session: spawned.SessionID, Message: msg, FromUser: true}); err != nil {
			t.Fatal(err)
		}
		done, err := m.Wait(t.Context(), WaitRequest{Session: spawned.SessionID, Timeout: 5 * time.Second})
		if err != nil || done.State != StateIdle || done.Assistant != "answer" {
			t.Fatalf("state %s, reply %q: %s %v", done.State, done.Assistant, done.Error, err)
		}
		return done
	}
	m.teardown(spawned.SessionID)
	done := send("question one")
	if len(requests) != 2 || len(done.ToolCalls) != 4 {
		t.Fatalf("got %d requests, tools %+v", len(requests), done.ToolCalls)
	}
	first, follow := <-requests, <-requests
	if bytes.Contains(first.Tools, []byte("jaz_mcp_lookup")) || !bytes.Contains(first.Tools, []byte("ask_user")) || !bytes.Contains(first.Tools, []byte("plugins_search")) {
		t.Fatal("wrong deferred or built-in tools in provider prefix")
	}
	for _, want := range []string{"connected sample", "choice received", "lookup result"} {
		if !bytes.Contains(follow.Input, []byte(want)) {
			t.Fatalf("missing tool result %q", want)
		}
	}
	for _, tool := range done.ToolCalls {
		if tool.ID == "proxy" && (tool.MCP == nil || tool.MCP.ServerID != "jaz_mcp" || tool.MCP.Tool != "lookup" || tool.Title != "lookup") {
			t.Fatalf("lost deferred tool identity: %+v", tool)
		}
		if tool.Status != "completed" || tool.Title == "" {
			t.Fatalf("incomplete tool activity: %+v", tool)
		}
	}
	events, err := store.UsageEvents(time.Time{}, time.Time{})
	if err != nil || len(events) != 2 || events[0].Usage.CachedInputTokens != 4 || events[1].Usage.InputTokens != 10 {
		t.Fatalf("per-request usage: %+v, %v", events, err)
	}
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
	title, err := m.RunUtilityPrompt(t.Context(), UtilityPromptRequest{
		SessionID: spawned.SessionID, ACPAgent: AgentJaz, ModelProvider: AgentJaz,
		Model: first.Model, ReasoningEffort: "none", Instructions: "write a title", Message: "title only",
	})
	if err != nil || title != "answer" || len(requests) != 1 {
		t.Fatalf("title %q: %v (%d requests)", title, err, len(requests))
	}
	utility := <-requests
	if string(utility.Instructions) != `"write a title"` || len(utility.Tools) != 0 || first.CacheKey == utility.CacheKey ||
		!bytes.Contains(utility.Input, []byte("title only")) || bytes.Contains(utility.Input, []byte("skill://")) {
		t.Fatal("utility request was not isolated from the conversation")
	}
	jazLogin(t, home, "second")
	writeJazFile(t, filepath.Join(root, "skills", "delta", "SKILL.md"), "---\nname: delta\ndescription: New skill\n---\nbody")
	m.teardown(spawned.SessionID)
	send("question two")
	if len(requests) != 1 {
		t.Fatalf("got %d requests on resume", len(requests))
	}
	next := <-requests
	if next.token != "Bearer second" || !bytes.Contains(next.Input, []byte("question one")) || !bytes.Contains(next.Input, []byte("question two")) || !bytes.Contains(next.Input, []byte("skill://local/delta")) {
		t.Fatal("lost history, credential or skill update")
	}
	assertJazPrefix(t, first, follow)
	assertJazPrefix(t, follow, next)
	saved, err := store.LoadSession(spawned.SessionID)
	if err != nil || saved.Usage.InputTokens != 38 || saved.Usage.OutputTokens != 7 || saved.Usage.CachedInputTokens != 4 ||
		saved.Usage.ContextTokens != 12 || saved.Usage.ContextWindowTokens != 32768 {
		t.Fatalf("turn and auxiliary usage: %+v, %v", saved.Usage, err)
	}
	jazLogin(t, home, "revoked")
	if _, err := m.Send(t.Context(), SendRequest{Session: spawned.SessionID, Message: "third", FromUser: true}); err != nil {
		t.Fatal(err)
	}
	done, err = m.Wait(t.Context(), WaitRequest{Session: spawned.SessionID, Timeout: 5 * time.Second})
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

func jazTestTools(r *http.Request) (*http.Response, error) {
	var rpc struct {
		ID     int
		Method string
		Params struct {
			Name      string
			Arguments struct{ Query string }
		}
	}
	if err := json.NewDecoder(r.Body).Decode(&rpc); err != nil {
		return nil, err
	}
	result := "{}"
	switch rpc.Method {
	case "tools/list":
		result = `{"tools":[{"name":"plugins_search","inputSchema":{"type":"object"}},{"name":"ask_user","inputSchema":{"type":"object"}}]}`
		if r.URL.Path == "/mcp/proxy" {
			result = `{"tools":[{"name":"lookup","inputSchema":{"type":"object"}}]}`
		}
	case "tools/call":
		var text string
		switch rpc.Params.Name {
		case "plugins_search":
			text = "connected " + rpc.Params.Arguments.Query
		case "ask_user":
			if deadline, ok := r.Context().Deadline(); ok && time.Until(deadline) <= time.Minute {
				return nil, fmt.Errorf("interactive call has a one-minute deadline")
			}
			text = "choice received"
		case "lookup":
			if _, ok := r.Context().Deadline(); !ok {
				return nil, fmt.Errorf("external tool has no timeout")
			}
			text = "lookup result"
		default:
			return nil, fmt.Errorf("unexpected call: %+v", rpc.Params)
		}
		result = fmt.Sprintf(`{"content":[{"type":"text","text":%q}]}`, text)
	}
	body := fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"result":%s}`, rpc.ID, result)
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{"Content-Type": {"application/json"}}}, nil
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

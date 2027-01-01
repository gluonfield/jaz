package localagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/acp-transport/jsonrpc"
	"github.com/gluonfield/jaz-harness/executor"
	"github.com/gluonfield/jaz-harness/harness"
	"github.com/gluonfield/jaz-harness/mcp"
	"github.com/gluonfield/jaz-harness/provider"
	"github.com/gluonfield/jaz-harness/schema"
	"github.com/gluonfield/jaz-harness/skills"
	"github.com/gluonfield/jaz-harness/store"
	"github.com/gluonfield/jaz-harness/tools"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/prompt"
)

type Config struct {
	StateDir, Workspace, SystemPrompt string
	Model, Effort                     string
	Provider                          func(context.Context, string) (provider.Provider, error)
	Skills                            func() (*skills.Catalog, error)
}

type bridge struct {
	cfg       Config
	peer      *jsonrpc.Peer
	session   *session
	workspace *tools.WorkspaceToolset
	mu        sync.Mutex
	cancel    context.CancelFunc
	servers   []acp.MCPServerHTTP
}

func Open(ctx context.Context, cfg Config) jsonrpc.MessageConn {
	client, conn := jsonrpc.Pipe(64)
	b := &bridge{cfg: cfg}
	b.peer = jsonrpc.NewPeer(conn, b)
	b.workspace = tools.NewWorkspaceToolset(func(context.Context) (executor.Executor, error) {
		return executor.NewLocal(cfg.Workspace)
	})
	go func() {
		defer conn.Close()
		defer b.workspace.Close()
		_ = b.peer.Serve(ctx)
	}()
	return client
}

func (b *bridge) HandleJSONRPC(ctx context.Context, r jsonrpc.Request) (json.RawMessage, *jsonrpc.Error) {
	switch r.Method {
	case acp.AgentMethodInitialize:
		return jsonrpc.EncodeResult(acp.InitializeResponse{
			ProtocolVersion: acp.ProtocolVersion(acp.ProtocolVersionNumber),
			Meta:            map[string]any{protocol.ACPTurnContextMeta: true},
			AgentCapabilities: &acp.AgentCapabilities{
				SessionCapabilities: &acp.SessionCapabilities{Resume: &acp.SessionResumeCapabilities{}},
				MCPCapabilities:     &acp.MCPCapabilities{HTTP: true},
				PromptCapabilities:  &acp.PromptCapabilities{Image: true},
			},
		})
	case acp.AgentMethodSessionNew, acp.AgentMethodSessionResume:
		req, err := jsonrpc.DecodeParams[struct {
			ID      string              `json:"sessionId"`
			Servers []acp.MCPServerHTTP `json:"mcpServers"`
		}](r.Params)
		if err != nil {
			return nil, err
		}
		if (req.ID == "") != (r.Method == acp.AgentMethodSessionNew) {
			return nil, jsonrpc.InvalidParams("invalid Jaz session", nil)
		}
		b.mu.Lock()
		defer b.mu.Unlock()
		if b.session != nil {
			return nil, jsonrpc.InvalidParams("session already open", nil)
		}
		s := &session{MemoryStore: store.NewMemoryStore()}
		if err := s.open(ctx, b.cfg.StateDir, req.ID); err != nil {
			return nil, jsonrpc.InternalError(err.Error(), nil)
		}
		s.notify = func(ctx context.Context, update any) error {
			return b.peer.Notify(ctx, acp.ClientMethodSessionUpdate, map[string]any{"sessionId": s.id, "update": update})
		}
		b.session = s
		b.servers = req.Servers
		return jsonrpc.EncodeResult(acp.NewSessionResponse{SessionID: acp.SessionID(s.id)})
	case acp.AgentMethodSessionPrompt:
		return b.prompt(ctx, r.Params)
	case acp.AgentMethodSessionCancel:
		b.mu.Lock()
		defer b.mu.Unlock()
		if b.cancel != nil {
			b.cancel()
		}
		return jsonrpc.EncodeResult(struct{}{})
	default:
		return nil, jsonrpc.MethodNotFound(r.Method)
	}
}

func (b *bridge) prompt(ctx context.Context, raw json.RawMessage) (json.RawMessage, *jsonrpc.Error) {
	input, err := turnRequest(raw)
	if err != nil {
		return nil, jsonrpc.InvalidParams(err.Error(), nil)
	}
	b.mu.Lock()
	if b.session == nil || b.session.id != input.ThreadID || b.cancel != nil {
		b.mu.Unlock()
		return nil, jsonrpc.InvalidParams("unknown or busy Jaz session", nil)
	}
	ctx, cancel := context.WithCancel(ctx)
	b.cancel = cancel
	b.mu.Unlock()
	defer func() {
		cancel()
		b.mu.Lock()
		b.cancel = nil
		b.mu.Unlock()
	}()
	engine, err := b.engine(ctx)
	if err != nil {
		return nil, jsonrpc.InternalError(err.Error(), nil)
	}
	result, err := engine.RunTurn(ctx, input)
	if saveErr := b.session.save(context.WithoutCancel(ctx), b.cfg.StateDir); saveErr != nil {
		return nil, jsonrpc.InternalError(saveErr.Error(), nil)
	}
	if errors.Is(err, context.Canceled) {
		return jsonrpc.EncodeResult(acp.PromptResponse{StopReason: acp.StopReasonCancelled})
	}
	if err != nil {
		return nil, jsonrpc.InternalError(err.Error(), nil)
	}
	return jsonrpc.EncodeResult(map[string]any{"stopReason": acp.StopReasonEndTurn, "usage": result.Usage})
}

func (b *bridge) engine(ctx context.Context) (*harness.Engine, error) {
	p, err := b.cfg.Provider(ctx, b.cfg.Model)
	if err != nil {
		return nil, err
	}
	catalog, err := b.cfg.Skills()
	if err != nil {
		return nil, err
	}
	cfg := harness.Config{Policy: provider.StablePolicy{Revision: prompt.Revision, Instructions: b.cfg.SystemPrompt},
		EnableNativeCache: true, DefaultHostedTools: true, AutoCompact: true, NativeServerCompaction: true}
	engine := harness.New(cfg, b.session, nil, nil, catalog, nil)
	engine.Providers().Register(p.ID(), p)
	b.workspace.RegisterInto(engine.Tools())
	for _, entry := range b.servers {
		headers := map[string]string{}
		for _, h := range entry.Headers {
			headers[h.Name] = h.Value
		}
		client := mcp.NewHTTPClient(entry.Name, entry.URL, headers, nil)
		if _, _, err := engine.Tools().RegisterMCPServer(ctx, client); err != nil {
			return nil, fmt.Errorf("load tools from %s: %w", entry.Name, err)
		}
	}
	thread, err := b.session.GetThread(ctx, b.session.id)
	if err != nil {
		return nil, err
	}
	thread.Provider = p.ID()
	thread.Model = b.cfg.Model
	thread.ReasoningEffort = b.cfg.Effort
	return engine, b.session.UpdateThread(ctx, thread)
}

func turnRequest(raw json.RawMessage) (harness.TurnRequest, error) {
	var req struct {
		acp.PromptRequest
		Meta map[string]json.RawMessage `json:"_meta"`
	}
	var turn harness.TurnRequest
	if err := json.Unmarshal(raw, &req); err != nil {
		return turn, err
	}
	turn.ThreadID = string(req.SessionID)
	turn.AssistantPhases = true
	if data := req.Meta[protocol.ACPTurnContextMeta]; len(data) > 0 {
		var context protocol.ACPTurnContext
		if err := json.Unmarshal(data, &context); err != nil {
			return turn, err
		}
		turn.Context = []harness.TurnContext{{Text: context.Application}}
	}
	var text []string
	for _, block := range req.Prompt {
		content, err := acp.DecodeContentBlock(block)
		if err != nil {
			return turn, err
		}
		switch v := content.(type) {
		case acp.TextContentBlock:
			text = append(text, v.Text)
		case acp.ImageContentBlock:
			turn.Images = append(turn.Images, schema.ImageSource{Base64: v.Data, MediaType: v.MimeType})
		default:
			return turn, fmt.Errorf("unsupported Jaz content %T", content)
		}
	}
	turn.Prompt = strings.Join(text, "\n\n")
	return turn, nil
}

package acp

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/acp-transport/jsonrpc"
)

type UtilityPromptRequest struct {
	SessionID       string
	ACPAgent        string
	Directory       string
	Instructions    string
	Message         string
	ModelProvider   string
	Model           string
	ReasoningEffort string
	Timeout         time.Duration
}

func (m *Manager) RunUtilityPrompt(ctx context.Context, req UtilityPromptRequest) (string, error) {
	ctx, finish, err := m.beginLaunch(ctx)
	if err != nil {
		return "", err
	}
	defer finish()
	if strings.TrimSpace(req.Message) == "" {
		return "", fmt.Errorf("message is required")
	}
	spawn := SpawnRequest{
		ACPAgent:        req.ACPAgent,
		Directory:       req.Directory,
		ModelProvider:   req.ModelProvider,
		Model:           req.Model,
		StoredModel:     true,
		ReasoningEffort: req.ReasoningEffort,
	}
	if CanonicalAgentName(req.ACPAgent) == AgentJaz && req.ReasoningEffort == "none" {
		// The provider interprets "none" for utility calls. It isn't a selectable chat effort.
		spawn.ReasoningEffort = ""
	}
	spawnReq, cfg, _, err := m.spawnConfig(ctx, spawn)
	if err != nil {
		return "", err
	}
	if req.Timeout <= 0 {
		req.Timeout = 30 * time.Second
	}
	callCtx, cancel := context.WithTimeout(ctx, req.Timeout)
	defer cancel()

	var usage usageAccumulator
	record := func(report usageReport) {
		if req.SessionID != "" {
			report.Auxiliary = true
			m.recordSessionUsage(req.SessionID, &usage, report)
		}
	}
	if spawnReq.ACPAgent == AgentJaz {
		return m.runJazUtilityPrompt(callCtx, cfg.Model, req, record)
	}
	cwd, _, err := m.prepareSessionDir(callCtx, spawnReq, cfg, "utility", "", nil)
	if err != nil {
		return "", err
	}
	collector := &utilityPromptCollector{record: record}
	ac, err := m.connectWithHandler(callCtx, spawnReq.ACPAgent, cfg, cwd, "", "", nil, nil, jsonrpc.HandlerFunc(collector.handleJSONRPC))
	if err != nil {
		return "", err
	}
	defer ac.close()

	acpSession, err := m.newUtilitySession(callCtx, ac, spawnReq.ACPAgent, cfg, cwd)
	if err != nil {
		return "", err
	}
	collector.setSession(string(acpSession.response.SessionID))
	defer m.closeProtocolSession(ac, acpSession.response.SessionID)

	message := req.Message
	if req.Instructions != "" {
		message = req.Instructions + "\n\n" + message
	}
	prompt, err := promptContentBlocks(message, nil, attachmentResourceResolver{})
	if err != nil {
		return "", err
	}
	raw, err := ac.peer.Call(callCtx, acpschema.AgentMethodSessionPrompt, map[string]any{
		"sessionId": acpSession.response.SessionID,
		"prompt":    prompt,
	})
	if err != nil {
		return "", ac.withProcessStderr(err)
	}
	record(usageReportFromRaw(raw))
	var resp struct {
		StopReason string `json:"stopReason"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return "", err
	}
	if resp.StopReason == StopReasonCancelled {
		return "", fmt.Errorf("utility prompt cancelled")
	}
	if text := strings.TrimSpace(collector.text()); text != "" {
		return text, nil
	}
	return "", fmt.Errorf("empty utility prompt response")
}

func (m *Manager) newUtilitySession(ctx context.Context, ac *agentConn, agent string, cfg AgentConfig, cwd string) (acpSessionInfo, error) {
	session, err := m.newACPProtocolSession(ctx, ac, "utility", newSessionRequest{
		Cwd:        cwd,
		MCPServers: []json.RawMessage{},
	})
	if err != nil {
		return acpSessionInfo{}, err
	}
	if _, err := m.configuredModeState(ctx, ac, agent, session, cfg); err != nil {
		return acpSessionInfo{}, err
	}
	return session, nil
}

func (m *Manager) closeProtocolSession(ac *agentConn, sessionID acpschema.SessionID) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, _ = ac.peer.Call(ctx, acpschema.AgentMethodSessionClose, acpschema.CloseSessionRequest{
		SessionID: sessionID,
	})
}

type utilityPromptCollector struct {
	record    func(usageReport)
	mu        sync.Mutex
	sessionID string
	assistant strings.Builder
	title     string
}

func (c *utilityPromptCollector) setSession(sessionID string) {
	c.mu.Lock()
	c.sessionID = sessionID
	c.mu.Unlock()
}

func (c *utilityPromptCollector) text() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if text := strings.TrimSpace(c.assistant.String()); text != "" {
		return text
	}
	return strings.TrimSpace(c.title)
}

func (c *utilityPromptCollector) handleJSONRPC(_ context.Context, req jsonrpc.Request) (json.RawMessage, *jsonrpc.Error) {
	switch req.Method {
	case acpschema.ClientMethodSessionUpdate:
		return c.handleSessionUpdate(req.Params)
	case acpschema.ClientMethodSessionRequestPermission:
		return jsonrpc.EncodeResult(acpschema.RequestPermissionResponseCancelled())
	default:
		return nil, jsonrpc.MethodNotFound(req.Method)
	}
}

func (c *utilityPromptCollector) handleSessionUpdate(params json.RawMessage) (json.RawMessage, *jsonrpc.Error) {
	var note struct {
		SessionID string          `json:"sessionId"`
		Update    json.RawMessage `json:"update"`
	}
	if err := json.Unmarshal(params, &note); err != nil {
		return nil, jsonrpc.InvalidParams("invalid session/update", map[string]any{"error": err.Error()})
	}
	c.mu.Lock()
	sessionID := c.sessionID
	c.mu.Unlock()
	if sessionID != "" && note.SessionID != sessionID {
		return jsonrpc.EncodeResult(map[string]any{})
	}
	if c.record != nil {
		c.record(usageReportFromRaw(note.Update))
	}
	update, err := acpschema.DecodeSessionUpdate(note.Update)
	if err != nil {
		return nil, jsonrpc.InvalidParams("invalid session update payload", map[string]any{"error": err.Error()})
	}
	switch event := update.(type) {
	case acpschema.AgentMessageChunkUpdate:
		c.mu.Lock()
		c.assistant.WriteString(contentText(event.Content))
		c.mu.Unlock()
	case acpschema.SessionInfoSessionUpdate:
		c.mu.Lock()
		c.title = strings.TrimSpace(event.Title)
		c.mu.Unlock()
	}
	return jsonrpc.EncodeResult(map[string]any{})
}

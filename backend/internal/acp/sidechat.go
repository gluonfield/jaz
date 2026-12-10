package acp

import (
	"context"
	"fmt"
	"strings"
	"time"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

const (
	codexMetaKey         = "codex"
	codexSideChatMetaKey = "sideChat"
	sideChatCommand      = "side"
)

type SideChatRequest struct {
	Session     string
	ID          string
	Message     string
	Contexts    []storage.MessageContext
	Attachments []storage.Attachment
}

type sideChatScope struct {
	ID              string
	Command         string
	ParentSessionID string
	ThreadID        string
}

func (m *Manager) SendSideChat(ctx context.Context, req SideChatRequest) error {
	sideChatID := strings.TrimSpace(req.ID)
	message := strings.TrimSpace(req.Message)
	if sideChatID == "" {
		return fmt.Errorf("side chat id is required")
	}
	if !storage.HasMessageContent(req.Message, req.Contexts, req.Attachments) {
		return fmt.Errorf("message is required")
	}
	job, err := m.job(req.Session)
	if err != nil {
		if job, err = m.resume(ctx, req.Session); err != nil {
			return err
		}
	}
	if CanonicalAgentName(job.ACPAgent) != AgentCodex {
		return fmt.Errorf("side chat requires a codex acp session")
	}
	job, err = m.acquireSessionProcess(ctx, job)
	if err != nil {
		return err
	}
	defer job.release()
	peer := m.peer(job.ID)
	if peer == nil {
		return fmt.Errorf("acp peer is not active")
	}
	contexts := storage.NormalizeMessageContexts(req.Contexts)
	if len(contexts) > 0 && !job.separateTurnContext {
		return fmt.Errorf("the Codex adapter does not support side-chat context")
	}
	pending := freezeTurnPrompt(SendRequest{Message: req.Message, Attachments: req.Attachments}, contexts, nil)
	prompt, err := m.journalPrompt(job, pending)
	if err != nil {
		return err
	}
	scope := sideChatScope{ID: sideChatID, Command: sideChatCommand, ParentSessionID: job.ID}
	m.publishSideChatUserMessage(job.eventView(), scope, message, contexts, req.Attachments)

	meta := sideChatMeta(scope)
	for k, v := range prompt.Meta {
		meta[k] = v
	}
	prompt.Meta = meta
	raw, err := peer.Call(ctx, acpschema.AgentMethodSessionPrompt, prompt)
	if err != nil {
		m.publishSideChatMessage(job.eventView(), scope, "error", err.Error(), "error")
		return err
	}
	m.recordRawUsage(job, raw)
	return nil
}

func (m *Manager) applySideChatUpdate(job *jobState, update acpschema.DecodedSessionUpdate) bool {
	switch event := update.(type) {
	case acpschema.AgentMessageChunkUpdate:
		scope, ok := sideChatScopeFromMeta(event.Meta, job.ID)
		if !ok {
			return false
		}
		m.publishSideChatMessage(job.eventView(), scope, "assistant", contentText(event.Content), "running")
		return true
	case acpschema.AgentThoughtChunkUpdate:
		scope, ok := sideChatScopeFromMeta(event.Meta, job.ID)
		if !ok {
			return false
		}
		m.publishSideChatMessage(job.eventView(), scope, "thought", contentText(event.Content), "running")
		return true
	case acpschema.ToolCallSessionUpdate:
		scope, ok := sideChatScopeFromMeta(event.Meta, job.ID)
		if !ok {
			return false
		}
		status := ""
		if event.Status != nil {
			status = string(*event.Status)
		}
		m.publishSideChatMessage(job.eventView(), scope, "tool", firstNonEmpty(event.Title, string(event.ToolCallID)), status)
		return true
	case acpschema.ToolCallUpdateSessionUpdate:
		scope, ok := sideChatScopeFromMeta(event.Meta, job.ID)
		if !ok {
			return false
		}
		status := ""
		if event.Status != nil {
			status = string(*event.Status)
		}
		m.publishSideChatMessage(job.eventView(), scope, "tool", firstNonEmpty(event.Title, string(event.ToolCallID)), status)
		return true
	case acpschema.PlanSessionUpdate:
		_, side := sideChatScopeFromMeta(event.Meta, job.ID)
		return side
	default:
		return false
	}
}

func (m *Manager) publishSideChatMessage(job eventView, scope sideChatScope, role, content, status string) {
	m.publishSideChatEvent(job, scope, role, content, status, nil, nil)
}

func (m *Manager) publishSideChatUserMessage(job eventView, scope sideChatScope, content string, contexts []storage.MessageContext, attachments []storage.Attachment) {
	m.publishSideChatEvent(job, scope, "user", content, "", storage.NormalizeMessageContexts(contexts), attachments)
}

func (m *Manager) publishSideChatEvent(job eventView, scope sideChatScope, role, content, status string, contexts []storage.MessageContext, attachments []storage.Attachment) {
	if strings.TrimSpace(scope.ID) == "" {
		return
	}
	if content == "" && status == "" && len(contexts) == 0 && len(attachments) == 0 {
		return
	}
	m.recordAndPublishDirect(sessionevents.Event{
		SessionID: job.ID,
		Type:      sessionevents.TypeSideChatMessage,
		SideChat: &sessionevents.SideChatEvent{
			ID:              scope.ID,
			Command:         firstNonEmpty(scope.Command, sideChatCommand),
			ParentSessionID: firstNonEmpty(scope.ParentSessionID, job.ID),
			ThreadID:        scope.ThreadID,
			Role:            role,
			Content:         content,
			Status:          status,
			Contexts:        contexts,
			Attachments:     attachments,
		},
		At: time.Now().UTC(),
	})
}

func sideChatMeta(scope sideChatScope) map[string]any {
	return map[string]any{
		codexMetaKey: map[string]any{
			codexSideChatMetaKey: map[string]any{
				"id":              scope.ID,
				"command":         firstNonEmpty(scope.Command, sideChatCommand),
				"parentSessionId": scope.ParentSessionID,
			},
		},
	}
}

func sideChatScopeFromMeta(meta map[string]any, parentFallback string) (sideChatScope, bool) {
	codex, ok := meta[codexMetaKey].(map[string]any)
	if !ok {
		return sideChatScope{}, false
	}
	sideChat, ok := codex[codexSideChatMetaKey].(map[string]any)
	if !ok {
		return sideChatScope{}, false
	}
	id := strings.TrimSpace(stringValue(sideChat["id"]))
	if id == "" {
		return sideChatScope{}, false
	}
	return sideChatScope{
		ID:              id,
		Command:         firstNonEmpty(strings.TrimSpace(stringValue(sideChat["command"])), sideChatCommand),
		ParentSessionID: firstNonEmpty(strings.TrimSpace(stringValue(sideChat["parentSessionId"])), parentFallback),
		ThreadID:        strings.TrimSpace(stringValue(sideChat["threadId"])),
	}, true
}

func stringValue(value any) string {
	if text, ok := value.(string); ok {
		return text
	}
	return ""
}

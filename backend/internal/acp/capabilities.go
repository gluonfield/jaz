package acp

import (
	"encoding/json"
	"fmt"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
	"golang.org/x/mod/semver"
)

// systemPromptAppendMeta is advertised in initialize _meta by Jaz-patched
// adapters that apply session _meta.systemPrompt.
const systemPromptAppendMeta = "jaz.dev/systemPromptAppend"

type steerMethod string

const (
	steerUnsupported    steerMethod = ""
	steerPromptQueueing steerMethod = acpschema.AgentMethodSessionPrompt
	steerNative         steerMethod = "_session/steering"
	steerGrokInterject  steerMethod = "_x.ai/interject"
)

func (j *jobState) setPromptCapabilities(raw json.RawMessage) {
	var resp acpschema.InitializeResponse
	if json.Unmarshal(raw, &resp) != nil {
		resp = acpschema.InitializeResponse{}
	}
	j.steerMethod = supportedSteerMethod(resp)
	j.separateTurnContext = boolMeta(resp.Meta, protocol.ACPTurnContextMeta)
	caps := resp.AgentCapabilities
	j.audioPrompts = caps != nil && caps.PromptCapabilities != nil && caps.PromptCapabilities.Audio
}

func supportedSteerMethod(resp acpschema.InitializeResponse) steerMethod {
	if resp.AgentCapabilities != nil && metaPromptQueueing(resp.AgentCapabilities.Meta) {
		return steerPromptQueueing
	}
	steering, _ := resp.Meta["steering"].(map[string]any)
	if boolMeta(steering, "supported") && boolMeta(steering, "waitForCompletion") {
		return steerNative
	}
	if boolMeta(resp.Meta, "grokShell") {
		return steerGrokInterject
	}
	if implicitAntigravityQueueing(resp) {
		return steerPromptQueueing
	}
	return steerUnsupported
}

func supportsAntigravityPrompt(caps *acpschema.AgentCapabilities) bool {
	if caps == nil {
		return false
	}
	agy, _ := caps.Meta[AgentAntigravity].(map[string]any)
	prompt, _ := agy["systemPrompt"].(map[string]any)
	return boolMeta(prompt, "append")
}

// Antigravity 1.5.0 added steering via a second session/prompt without a capability flag.
func implicitAntigravityQueueing(resp acpschema.InitializeResponse) bool {
	info, caps := resp.AgentInfo, resp.AgentCapabilities
	if info == nil || caps == nil || info.Name != "Antigravity ACP Server" {
		return false
	}
	_, antigravity := caps.Meta[AgentAntigravity].(map[string]any)
	_, queueingDeclared := caps.Meta["promptQueueing"]
	_, steeringDeclared := resp.Meta["steering"]
	return antigravity && !queueingDeclared && !steeringDeclared && semver.Compare("v"+info.Version, "v1.5.0") >= 0
}

func sessionRestoreMethod(raw json.RawMessage) string {
	var resp acpschema.InitializeResponse
	if json.Unmarshal(raw, &resp) != nil || resp.AgentCapabilities == nil {
		return ""
	}
	if sessions := resp.AgentCapabilities.SessionCapabilities; sessions != nil && sessions.Resume != nil {
		return acpschema.AgentMethodSessionResume
	}
	if resp.AgentCapabilities.LoadSession {
		return acpschema.AgentMethodSessionLoad
	}
	return ""
}

// additionalDirectories returns the session's further working directories
// when its agent accepts them, logging those it would drop otherwise.
func (m *Manager) additionalDirectories(raw json.RawMessage, session storage.Session) []string {
	dirs := make([]string, 0, len(session.RuntimeRef.AdditionalDirectories))
	for _, dir := range session.RuntimeRef.AdditionalDirectories {
		dirs = append(dirs, dir.Cwd)
	}
	if len(dirs) == 0 {
		return nil
	}
	var resp acpschema.InitializeResponse
	if json.Unmarshal(raw, &resp) != nil || resp.AgentCapabilities == nil || resp.AgentCapabilities.SessionCapabilities == nil || resp.AgentCapabilities.SessionCapabilities.AdditionalDirectories == nil {
		m.log.Warn("agent does not accept additional directories; the session runs without them", "session", session.ID, "directories", dirs)
		return nil
	}
	return dirs
}

func validateProcessLifecycle(agent string, cfg AgentConfig, raw json.RawMessage) error {
	if cfg.URL != "" || cfg.Local {
		return nil
	}
	agent = CanonicalAgentName(agent)
	if sessionRestoreMethod(raw) == "" {
		return fmt.Errorf("managed ACP agent %q requires session/resume or session/load support", agent)
	}
	if cfg.ManagedAdapter != "" && agentPolicyForAgent(agent).systemPromptAppendMeta && !initializeMetaFlag(raw, systemPromptAppendMeta) {
		return fmt.Errorf("managed ACP agent %q does not advertise %s, so it would drop Jaz's system prompt", agent, systemPromptAppendMeta)
	}
	return nil
}

func initializeMetaFlag(raw json.RawMessage, key string) bool {
	var resp acpschema.InitializeResponse
	return json.Unmarshal(raw, &resp) == nil && boolMeta(resp.Meta, key)
}

func sessionMaterializesOnPrompt(agent string, cfg AgentConfig) bool {
	return (cfg.URL == "" && !cfg.Local) && agentPolicyForAgent(agent).materializesOnPrompt
}

func metaPromptQueueing(meta map[string]any) bool {
	if boolMeta(meta, "promptQueueing") {
		return true
	}
	claudeCode, _ := meta["claudeCode"].(map[string]any)
	return boolMeta(claudeCode, "promptQueueing")
}

func boolMeta(meta map[string]any, key string) bool {
	if v, ok := meta[key].(bool); ok && v {
		return true
	}
	return false
}

package acp

import (
	"encoding/json"
	"strings"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/protocol"
)

// Extract the proxy receipt before bounding the transcript. A large result
// must retain its invocation ID, and an icon must not displace a small result.
func (m *Manager) toolSnapshot(update acpschema.ToolCallUpdate, previous *protocol.MCPInvocation) sessionevents.ACPToolCall {
	identity := previous
	if identity == nil {
		identity = m.mcpInput(update)
	}
	if identity != nil && len(update.RawOutput) != 0 {
		raw, receipt, err := mcpsession.TakeResultMeta[protocol.MCPInvocation](update.RawOutput, protocol.MCPInvocationMetaKey)
		if err == nil && receipt != nil && receipt.InvocationID != "" && receipt.ServerID != "" && receipt.Tool != "" {
			identity = receipt
		}
		update.RawOutput = raw
	}
	snapshot := toolUpdateSnapshot(update)
	snapshot.MCP = identity
	return snapshot
}

func (m *Manager) mcpInput(update acpschema.ToolCallUpdate) *protocol.MCPInvocation {
	var input struct {
		Server    string `json:"server"`
		Tool      string `json:"tool"`
		Name      string `json:"name"`
		Arguments *struct {
			Name string `json:"name"`
		} `json:"arguments"`
	}
	_ = json.Unmarshal(update.RawInput, &input)
	var deferred string
	if qualified, ok := strings.CutPrefix(toolUpdateName(update), "mcp__"); ok {
		input.Server, input.Tool, _ = strings.Cut(qualified, "__")
		deferred = input.Name
	} else if input.Arguments != nil {
		deferred = input.Arguments.Name
	} else if update.Meta["is_mcp_tool_call"] != true {
		return nil
	}
	if input.Server == "" || input.Server == "jaztools" || input.Tool == "" {
		return nil
	}
	if input.Tool == "call_tool" && deferred != "" && (input.Server == "jaz_mcp" || input.Server == "jaz_cloud") {
		input.Tool = deferred
	}
	if input.Server == "jaz_mcp" && m.MCPCatalog != nil {
		if call, ok := m.MCPCatalog.LookupMCPTool(input.Tool); ok {
			return &call
		}
	}
	return &protocol.MCPInvocation{ServerID: input.Server, Tool: input.Tool}
}

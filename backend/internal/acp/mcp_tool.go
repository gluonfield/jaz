package acp

import (
	"bytes"
	"encoding/json"
	"strings"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/jaz/protocol"
)

// The proxy's receipt travels in the result, outside provider text and before
// the transcript's size limits. Codex wraps the MCP result in {result,error}.
func mcpInvocation(update acpschema.ToolCallUpdate, name string) *protocol.MCPInvocation {
	if bytes.Contains(update.RawOutput, []byte(protocol.MCPInvocationMetaKey)) {
		type response struct {
			Meta struct {
				Invocation *protocol.MCPInvocation `json:"jaz/invocation"`
			} `json:"_meta"`
		}
		var out struct {
			response
			Result response `json:"result"`
		}
		if json.Unmarshal(update.RawOutput, &out) == nil {
			call := out.Result.Meta.Invocation
			if call == nil {
				call = out.Meta.Invocation
			}
			if call != nil && call.InvocationID != "" && call.ServerID != "" && call.Tool != "" {
				return call
			}
		}
	}
	var input struct {
		Server    string `json:"server"`
		Tool      string `json:"tool"`
		Name      string `json:"name"`
		Arguments struct {
			Name string `json:"name"`
		} `json:"arguments"`
	}
	_ = json.Unmarshal(update.RawInput, &input)
	if qualified, ok := strings.CutPrefix(name, "mcp__"); ok {
		input.Server, input.Tool, _ = strings.Cut(qualified, "__")
		input.Arguments.Name = input.Name
	}
	if input.Server == "" || input.Server == "jaztools" || input.Tool == "" {
		return nil
	}
	if input.Tool == "call_tool" && input.Arguments.Name != "" && (input.Server == "jaz_mcp" || input.Server == "jaz_cloud") {
		input.Tool = input.Arguments.Name
	}
	return &protocol.MCPInvocation{ServerID: input.Server, Tool: input.Tool}
}

func removeMCPInvocation(result map[string]any) {
	meta, ok := result["_meta"].(map[string]any)
	if !ok || meta[protocol.MCPInvocationMetaKey] == nil {
		return
	}
	delete(meta, protocol.MCPInvocationMetaKey)
	if len(meta) == 0 {
		delete(result, "_meta")
	}
}

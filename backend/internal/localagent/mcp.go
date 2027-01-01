package localagent

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/jaz-harness/mcp"
	"github.com/gluonfield/jaz-harness/schema"
	"github.com/gluonfield/jaz-harness/tools"
	"github.com/gluonfield/jaz/protocol"
)

func registerMCP(ctx context.Context, registry *tools.Registry, entry acp.MCPServerHTTP) error {
	headers := map[string]string{}
	for _, h := range entry.Headers {
		headers[h.Name] = h.Value
	}
	var httpClient *http.Client
	if entry.Name == "jaztools" {
		// Interactive calls wait for an answer or turn cancellation. Bound only discovery.
		httpClient = http.DefaultClient
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, time.Minute)
		defer cancel()
	}
	client := mcp.NewHTTPClient(entry.Name, entry.URL, headers, httpClient)
	if _, _, err := registry.RegisterMCPServer(ctx, client); err != nil {
		return fmt.Errorf("load tools from %s: %w", entry.Name, err)
	}
	if entry.Name != "jaztools" {
		return nil
	}
	builtins := protocol.BuiltinTools()
	for _, name := range []string{protocol.ToolPluginsSearch, "ask_user", protocol.ToolMemorySearch, protocol.ToolMemoryPage} {
		target := entry.Name + "_" + name
		if !registry.Has(target) {
			continue
		}
		spec := builtins[name]
		registry.RegisterRich(schema.ToolDef{
			Name: name, Description: spec.Description, InputSchema: spec.InputSchema, AlwaysLoad: true,
		}, func(ctx context.Context, args json.RawMessage) (tools.Result, error) {
			return registry.ExecuteResult(ctx, target, args)
		})
	}
	return nil
}

func toolInput(name string, args any) (string, any) {
	if name != protocol.ToolCallTool {
		return name, args
	}
	call, _ := args.(map[string]any)
	target, _ := call["name"].(string)
	if target == "" {
		return name, args
	}
	if tool, ok := strings.CutPrefix(target, "jaz_mcp_"); ok {
		return tool, map[string]any{"server": "jaz_mcp", "tool": tool, "arguments": call["arguments"]}
	}
	return target, call["arguments"]
}

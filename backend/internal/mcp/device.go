package mcp

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"

	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

func (m *Manager) CallDeviceTool(ctx context.Context, serverID, name string, args json.RawMessage) (*mcpsdk.CallToolResult, error) {
	if err := m.refresh(ctx, func(server mcpconfig.Server) bool { return server.ID == serverID }, false); err != nil {
		return nil, err
	}
	session := m.session(serverID)
	if session == nil || !slices.ContainsFunc(session.tools, func(tool remoteTool) bool { return tool.remoteName == name }) {
		return nil, fmt.Errorf("MCP tool %q is unavailable on server %q", name, serverID)
	}
	return session.callTool(ctx, &mcpsdk.CallToolParams{Name: name, Arguments: args})
}

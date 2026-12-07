package projects

import (
	"context"
	"encoding/json"
	"errors"
	"slices"

	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func addProjectTool[In, Out any](server *mcp.Server, tool *mcp.Tool, t *MCPTools, local func(context.Context, storage.Session, In) (Out, error)) {
	mcp.AddTool(server, tool, projectTool(t, tool.Name, local))
}

func projectTool[In, Out any](t *MCPTools, name string, local func(context.Context, storage.Session, In) (Out, error)) mcp.ToolHandlerFor[In, Out] {
	return func(ctx context.Context, req *mcp.CallToolRequest, in In) (*mcp.CallToolResult, Out, error) {
		session, err := t.Sessions.LoadSession(mcpsession.SessionID(req))
		if err != nil {
			var out Out
			return nil, out, errors.New("project tools are available inside a Jaz chat")
		}
		if cloudSession(session) {
			out, err := callCloudProjectTool[Out](ctx, t.Cloud, session, name, in)
			return nil, out, err
		}
		out, err := local(ctx, session, in)
		return nil, out, err
	}
}

func cloudSession(session storage.Session) bool {
	return storage.NormalizeWorkspaceID(session.WorkspaceID) != storage.LocalWorkspaceID
}

func callCloudProjectTool[T any](ctx context.Context, cloud Cloud, session storage.Session, name string, in any) (T, error) {
	var out T
	if selector, ok := in.(interface{ explicitProject() bool }); ok && selector.explicitProject() {
		raw, err := callCloudMCP(ctx, cloud, session, "tools/list", nil)
		if err != nil {
			return out, err
		}
		var catalog mcp.ListToolsResult
		if err := json.Unmarshal(raw, &catalog); err != nil {
			return out, err
		}
		if !slices.ContainsFunc(catalog.Tools, func(tool *mcp.Tool) bool {
			return tool != nil && tool.Name == listProjectsTool
		}) {
			return out, errors.New("this Jaz Cloud backend does not support explicit project selection")
		}
	}
	raw, err := callCloudMCP(ctx, cloud, session, "tools/call", &mcp.CallToolParams{Name: name, Arguments: in})
	if err != nil {
		return out, err
	}
	var result struct {
		StructuredContent json.RawMessage `json:"structuredContent"`
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return out, err
	}
	err = json.Unmarshal(result.StructuredContent, &out)
	return out, err
}

func callCloudMCP(ctx context.Context, cloud Cloud, session storage.Session, method string, params *mcp.CallToolParams) (json.RawMessage, error) {
	body, err := json.Marshal(struct {
		Version string              `json:"jsonrpc"`
		ID      int                 `json:"id"`
		Method  string              `json:"method"`
		Params  *mcp.CallToolParams `json:"params,omitempty"`
	}{"2.0", 1, method, params})
	if err != nil {
		return nil, err
	}
	raw, _, err := cloud.CallMCP(ctx, session, body, true)
	if err != nil {
		return nil, err
	}
	var reply struct {
		Result json.RawMessage `json:"result"`
		Error  *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return nil, err
	}
	if reply.Error != nil {
		return nil, errors.New(reply.Error.Message)
	}
	return reply.Result, nil
}

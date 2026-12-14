package places

import (
	"context"
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/places"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type Presenter interface {
	PresentMCP(sessionID string, presentation *sessionevents.PresentationEvent) (*mcp.CallToolResult, any, error)
}

type MCPTools struct {
	Presenter Presenter
	Client    *http.Client
}

func (t *MCPTools) AddTo(server *mcp.Server) {
	tool := protocol.BuiltinTools()[protocol.ToolShowMap]
	mcp.AddTool(server, &mcp.Tool{
		Name:        tool.Name,
		InputSchema: tool.InputSchema,
		Title:       "Show places on a map",
		Description: tool.Description,
	}, t.Show)
}

func (t *MCPTools) Show(ctx context.Context, req *mcp.CallToolRequest, input sessionevents.PlaceMap) (*mcp.CallToolResult, any, error) {
	shown, notices, err := places.Resolve(ctx, t.Client, input)
	if err != nil {
		return nil, nil, err
	}
	result, _, err := t.Presenter.PresentMCP(mcpsession.SessionID(req), &sessionevents.PresentationEvent{Kind: sessionevents.PresentationMap, Map: shown})
	if err != nil {
		return nil, nil, err
	}
	for _, notice := range notices {
		result.Content = append(result.Content, &mcp.TextContent{Text: notice})
	}
	return result, nil, nil
}

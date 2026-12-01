package projects

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/wins/jaz/backend/internal/mcpsession"
	"github.com/wins/jaz/backend/internal/storage"
)

const canvasTool = "update_project_status_canvas"

// CanvasOutput is Jaz Cloud's result for a status canvas update.
type CanvasOutput struct {
	OK        bool      `json:"ok"`
	SpaceID   string    `json:"space_id"`
	Title     string    `json:"title"`
	Summary   string    `json:"summary"`
	Revision  int64     `json:"revision"`
	UpdatedAt time.Time `json:"updated_at"`
}

// project returns the chat and the project it works in: its own, its
// parent's, or the one the bot it works for coordinates.
func (t *MCPTools) project(req *mcp.CallToolRequest) (storage.Session, string, error) {
	session, err := t.Sessions.LoadSession(mcpsession.SessionID(req))
	if err != nil {
		return storage.Session{}, "", errors.New("project tools are available inside a Jaz chat")
	}
	id := session.SpaceID
	if id == "" && session.ParentID != "" {
		if parent, err := t.Sessions.LoadSession(session.ParentID); err == nil {
			id = parent.SpaceID
		}
	}
	if id == "" && !cloudSession(session) {
		if id, err = t.Projects.Coordinated(session.Owner()); err != nil {
			return storage.Session{}, "", err
		}
	}
	if id == "" {
		return storage.Session{}, "", errors.New("this chat is not in a project")
	}
	return session, id, nil
}

// updateCanvas writes a Local project's canvas, and has Jaz Cloud write a
// Cloud project's.
func (t *MCPTools) updateCanvas(ctx context.Context, req *mcp.CallToolRequest, in CanvasUpdate) (*mcp.CallToolResult, CanvasOutput, error) {
	session, id, err := t.project(req)
	if err != nil {
		return nil, CanvasOutput{}, err
	}
	if cloudSession(session) {
		out, err := t.cloudCanvas(ctx, session, in)
		return nil, out, err
	}
	canvas, err := t.Projects.UpdateCanvas(id, in)
	if err != nil {
		return nil, CanvasOutput{}, err
	}
	return nil, CanvasOutput{OK: true, SpaceID: id, Title: canvas.Title, Summary: canvas.Summary, Revision: canvas.Revision, UpdatedAt: *canvas.UpdatedAt}, nil
}

func (t *MCPTools) cloudCanvas(ctx context.Context, session storage.Session, in CanvasUpdate) (CanvasOutput, error) {
	body, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params":  map[string]any{"name": canvasTool, "arguments": in},
	})
	if err != nil {
		return CanvasOutput{}, err
	}
	raw, _, err := t.Cloud.CallMCP(ctx, session, body, true)
	if err != nil {
		return CanvasOutput{}, err
	}
	var reply struct {
		Result struct {
			StructuredContent CanvasOutput `json:"structuredContent"`
		} `json:"result"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return CanvasOutput{}, err
	}
	if reply.Error != nil {
		return CanvasOutput{}, errors.New(reply.Error.Message)
	}
	return reply.Result.StructuredContent, nil
}

func cloudSession(session storage.Session) bool {
	return storage.NormalizeWorkspaceID(session.WorkspaceID) != storage.LocalWorkspaceID
}

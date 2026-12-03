package projects

import (
	"context"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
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

// updateCanvas writes a Local project's canvas, and has Jaz Cloud write a
// Cloud project's.
func (t *MCPTools) updateCanvas(ctx context.Context, req *mcp.CallToolRequest, in CanvasUpdate) (*mcp.CallToolResult, CanvasOutput, error) {
	session, err := t.session(req)
	if err != nil {
		return nil, CanvasOutput{}, err
	}
	if cloudSession(session) {
		out, err := callCloudProjectTool[CanvasOutput](ctx, t.Cloud, session, canvasTool, in)
		return nil, out, err
	}
	id, err := t.project(session, "")
	if err != nil {
		return nil, CanvasOutput{}, err
	}
	canvas, err := t.Projects.UpdateCanvas(id, in)
	if err != nil {
		return nil, CanvasOutput{}, err
	}
	return nil, CanvasOutput{OK: true, SpaceID: id, Title: canvas.Title, Summary: canvas.Summary, Revision: canvas.Revision, UpdatedAt: *canvas.UpdatedAt}, nil
}

func cloudSession(session storage.Session) bool {
	return storage.NormalizeWorkspaceID(session.WorkspaceID) != storage.LocalWorkspaceID
}

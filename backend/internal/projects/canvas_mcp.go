package projects

import (
	"context"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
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

func (t *MCPTools) updateCanvas(_ context.Context, session storage.Session, in CanvasUpdate) (CanvasOutput, error) {
	id, err := t.project(session, "")
	if err != nil {
		return CanvasOutput{}, err
	}
	canvas, err := t.Projects.UpdateCanvas(id, in)
	if err != nil {
		return CanvasOutput{}, err
	}
	return CanvasOutput{OK: true, SpaceID: id, Title: canvas.Title, Summary: canvas.Summary, Revision: canvas.Revision, UpdatedAt: *canvas.UpdatedAt}, nil
}

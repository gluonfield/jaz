package projects

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
)

// The status canvas keeps Jaz Cloud's limits.
const (
	maxCanvasHTMLBytes    = 200 << 10
	maxCanvasTitleRunes   = 160
	maxCanvasSummaryRunes = 500
	canvasFile            = "status_canvas.json"
)

// ErrStaleCanvas refuses an update whose expected revision is not the
// canvas's current one.
var ErrStaleCanvas = errors.New("version conflict")

// StatusCanvas is the HTML a project's coordinator writes for its live
// overview.
type StatusCanvas struct {
	Title     string     `json:"title,omitempty"`
	Summary   string     `json:"summary,omitempty"`
	HTML      string     `json:"html"`
	Revision  int64      `json:"revision"`
	UpdatedBy string     `json:"updated_by,omitempty"`
	UpdatedAt *time.Time `json:"updated_at,omitempty"`
}

// CanvasUpdate replaces a status canvas. ExpectedRevision, when set, must be
// the canvas's current revision.
type CanvasUpdate struct {
	HTML             string `json:"html"`
	Title            string `json:"title,omitempty"`
	Summary          string `json:"summary,omitempty"`
	ExpectedRevision *int64 `json:"expected_revision,omitempty"`
}

// Canvas returns the project's status canvas, or nil before one is written.
func (s *Service) Canvas(id string) (*StatusCanvas, error) {
	if _, err := s.read(id); err != nil {
		return nil, err
	}
	return s.canvas(id)
}

func (s *Service) canvas(id string) (*StatusCanvas, error) {
	data, err := os.ReadFile(filepath.Join(s.root, id, canvasFile))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var canvas StatusCanvas
	return &canvas, json.Unmarshal(data, &canvas)
}

func (s *Service) UpdateCanvas(id string, in CanvasUpdate) (StatusCanvas, error) {
	title := strings.TrimSpace(in.Title)
	summary := strings.TrimSpace(in.Summary)
	switch {
	case strings.TrimSpace(in.HTML) == "":
		return StatusCanvas{}, errors.New("html is required")
	case !utf8.ValidString(in.HTML):
		return StatusCanvas{}, errors.New("html must be valid UTF-8")
	case len(in.HTML) > maxCanvasHTMLBytes:
		return StatusCanvas{}, errors.New("html exceeds 200 KiB limit")
	case utf8.RuneCountInString(title) > maxCanvasTitleRunes:
		return StatusCanvas{}, errors.New("title exceeds 160 characters")
	case utf8.RuneCountInString(summary) > maxCanvasSummaryRunes:
		return StatusCanvas{}, errors.New("summary exceeds 500 characters")
	case in.ExpectedRevision != nil && *in.ExpectedRevision < 0:
		return StatusCanvas{}, errors.New("expected_revision must be nonnegative")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	p, err := s.read(id)
	if err != nil {
		return StatusCanvas{}, err
	}
	current, err := s.canvas(id)
	if err != nil {
		return StatusCanvas{}, err
	}
	var revision int64
	if current != nil {
		revision = current.Revision
	}
	if in.ExpectedRevision != nil && *in.ExpectedRevision != revision {
		return StatusCanvas{}, ErrStaleCanvas
	}
	now := time.Now().UTC()
	canvas := StatusCanvas{Title: title, Summary: summary, HTML: in.HTML, Revision: revision + 1, UpdatedAt: &now}
	if err := runtimefiles.WriteJSON(filepath.Join(s.root, id), canvasFile, canvas); err != nil {
		return StatusCanvas{}, err
	}
	p.StatusCanvasRevision = canvas.Revision
	if err := s.write(p); err != nil {
		return StatusCanvas{}, err
	}
	s.Changed(id)
	return canvas, nil
}

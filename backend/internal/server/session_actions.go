package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/turnengine"
)

func knownSessionAction(action string) bool {
	switch action {
	case "attachments",
		"interactive-response",
		"permission",
		"compact",
		"repo/push",
		"repo/commit",
		"repo/merge",
		"repo/merge-branches",
		"repo/merge-from-main",
		"repo/restore-worktree":
		return true
	default:
		return false
	}
}

func (s *Server) answerSessionInteractive(w http.ResponseWriter, r *http.Request, session storage.Session) {
	if s.ACP == nil {
		writeError(w, http.StatusInternalServerError, fmt.Errorf("acp manager is not configured"))
		return
	}
	var req interactiveResponseRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	req.RequestID = strings.TrimSpace(req.RequestID)
	if req.RequestID == "" {
		if req.OptionID != "" || req.Answers != nil {
			writeError(w, http.StatusBadRequest, fmt.Errorf("request_id is required for answers"))
			return
		}
		s.admitCanonicalPrompt(w, r, session, localPrompt{
			SubmitTurn: protocol.SubmitTurn{ThreadPrompt: protocol.ThreadPrompt{Text: req.Text, PlanRequested: req.PlanRequested}},
			command:    turnengine.ImmediateMode, parentVisible: req.ParentVisible,
		})
		return
	}
	ctx, cancel := serverActionContext()
	defer cancel()
	if err := s.ACP.AnswerInteractive(ctx, acp.InteractiveAnswer{
		Session:       session.ID,
		RequestID:     req.RequestID,
		OptionID:      req.OptionID,
		Text:          req.Text,
		Answers:       req.Answers,
		PlanRequested: req.PlanRequested,
		ParentVisible: req.ParentVisible,
	}); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

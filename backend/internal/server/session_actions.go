package server

import (
	"encoding/json"
	"fmt"
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/acp"
	cloudapi "github.com/gluonfield/jaz/backend/internal/httpapi/cloud"
	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

func knownSessionAction(action string) bool {
	switch action {
	case "messages:stream",
		"attachments",
		"archive",
		"unarchive",
		"pin",
		"unpin",
		"seen",
		"rename",
		"interactive-response",
		"permission",
		"cancel",
		"compact",
		"queue",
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

func (s *Server) handleCloudSessionAction(w http.ResponseWriter, r *http.Request, session storage.Session, action string) {
	var patch storage.CloudThreadUserStatePatch
	switch action {
	case "archive", "unarchive":
		v := action == "archive"
		patch.Archived = &v
	case "pin", "unpin":
		v := action == "pin"
		patch.Pinned = &v
	case "seen":
		v := false
		patch.Unread = &v
	case "interactive-response", "permission":
		if active, ok := s.activeLocalTurns.Load(cloudLocalKey(session.WorkspaceID, session.ID)); ok {
			s.answerSessionInteractive(w, r, active.(*activeCloudLocalTurn).runnerID)
			return
		}
		writeError(w, http.StatusConflict, fmt.Errorf("no active local runner for this thread"))
		return
	case "cancel":
		s.cancelCloudThread(w, r, session.WorkspaceID, session.ID)
		return
	default:
		writeError(w, http.StatusNotFound, fmt.Errorf("action %q is not supported for cloud threads", action))
		return
	}
	updated, _, err := s.Cloud.UpdateUserState(r.Context(), session.WorkspaceID, session.ID, patch)
	if err != nil {
		cloudapi.WriteError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, sessionview.Public(updated))
}

func (s *Server) answerSessionInteractive(w http.ResponseWriter, r *http.Request, sessionID string) {
	if s.ACP == nil {
		writeError(w, http.StatusInternalServerError, fmt.Errorf("acp manager is not configured"))
		return
	}
	var req interactiveResponseRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := serverActionContext()
	defer cancel()
	if err := s.ACP.AnswerInteractive(ctx, acp.InteractiveAnswer{
		Session:       sessionID,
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

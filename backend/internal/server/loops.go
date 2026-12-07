package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"slices"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/loops"
)

func (s *Server) handleListLoops(w http.ResponseWriter, r *http.Request) {
	if s.proxyCloud(w, r) {
		return
	}
	if s.Loops == nil {
		writeError(w, http.StatusInternalServerError, fmt.Errorf("loops are not configured"))
		return
	}
	items, err := s.Loops.List()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	if bot := r.URL.Query().Get("bot_id"); bot != "" {
		items = slices.DeleteFunc(items, func(loop loops.Loop) bool { return loop.BotID != bot })
	}
	if space := r.URL.Query().Get("space_id"); space != "" {
		items = slices.DeleteFunc(items, func(loop loops.Loop) bool { return loop.SpaceID != space })
	}
	writeJSON(w, http.StatusOK, map[string]any{"loops": items})
}

func (s *Server) handleCreateLoop(w http.ResponseWriter, r *http.Request) {
	if s.proxyCloud(w, r) {
		return
	}
	if s.Loops == nil {
		writeError(w, http.StatusInternalServerError, fmt.Errorf("loops are not configured"))
		return
	}
	var req loopRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	// No threadID: the REST surface has no thread, so it never emits a card.
	loop, err := s.loopCoordinator().Create(loops.CreateLoop{
		Name:            req.Name,
		Prompt:          req.Prompt,
		Schedule:        req.Schedule,
		Status:          req.Status,
		Runtime:         req.Runtime,
		ACPAgent:        req.ACPAgent,
		ModelProvider:   req.ModelProvider,
		Model:           req.Model,
		ReasoningEffort: req.ReasoningEffort,
		Directory:       req.Directory,
		BotID:           req.BotID,
		SpaceID:         req.SpaceID,
		Trigger:         req.Trigger,
		WhenMissed:      req.WhenMissed,
		Thread:          req.Thread,
	}, req.BoardIDs, "")
	if err != nil {
		writeError(w, loopErrorStatus(err), err)
		return
	}
	writeJSON(w, http.StatusOK, loop)
}

// loopCoordinator builds the shared create/update use case for the REST surface.
// Boards come from the boards service; there is no card sink because REST
// requests carry no thread to announce into.
func (s *Server) loopCoordinator() loops.Coordinator {
	coordinator := loops.Coordinator{Loops: s.Loops, Owner: s.RoutineOwner}
	if s.Boards != nil {
		coordinator.Boards = s.Boards.LoopBoards()
	}
	return coordinator
}

func (s *Server) handleLoopAction(w http.ResponseWriter, r *http.Request) {
	if s.proxyCloud(w, r) {
		return
	}
	if s.Loops == nil {
		writeError(w, http.StatusInternalServerError, fmt.Errorf("loops are not configured"))
		return
	}
	rest := strings.TrimPrefix(r.URL.Path, "/v1/loops/")
	loopID, action, hasAction := strings.Cut(rest, "/")
	if strings.TrimSpace(loopID) == "" {
		writeError(w, http.StatusBadRequest, fmt.Errorf("loop id is required"))
		return
	}
	if !hasAction {
		switch r.Method {
		case http.MethodGet:
			s.handleGetLoop(w, r, loopID)
		case http.MethodPatch:
			s.handlePatchLoop(w, r, loopID)
		case http.MethodDelete:
			if _, err := s.Loops.LoadForActiveWorkspace(loopID); err != nil {
				writeError(w, http.StatusNotFound, err)
				return
			}
			if err := s.Loops.Delete(loopID); err != nil {
				writeError(w, http.StatusInternalServerError, err)
				return
			}
			// The loop's tiles go with it; a lingering one would occupy
			// board cells with nothing to refresh it.
			if s.Boards != nil {
				s.Boards.PurgeOrphans(r.Context())
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		default:
			writeError(w, http.StatusNotFound, fmt.Errorf("not found"))
		}
		return
	}
	switch {
	case action == "runs" && r.Method == http.MethodGet:
		s.handleListLoopRuns(w, r, loopID)
	case action == "run" && r.Method == http.MethodPost:
		if _, err := s.Loops.LoadForActiveWorkspace(loopID); err != nil {
			writeError(w, http.StatusNotFound, err)
			return
		}
		run, err := s.Loops.RunNow(r.Context(), loopID)
		if err != nil {
			writeError(w, loopErrorStatus(err), err)
			return
		}
		writeJSON(w, http.StatusOK, run)
	default:
		writeError(w, http.StatusNotFound, fmt.Errorf("not found"))
	}
}

func (s *Server) handleGetLoop(w http.ResponseWriter, r *http.Request, loopID string) {
	loop, err := s.Loops.LoadForActiveWorkspace(loopID)
	if err != nil {
		writeError(w, http.StatusNotFound, err)
		return
	}
	runs, err := s.Loops.Runs(loopID, 20)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	boardIDs := []string{}
	if s.Boards != nil {
		if _, assigned, err := s.Boards.StateForLoop(r.Context(), loopID); err == nil && assigned != nil {
			boardIDs = assigned
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"loop": loop, "runs": runs, "board_ids": boardIDs})
}

func (s *Server) handlePatchLoop(w http.ResponseWriter, r *http.Request, loopID string) {
	if _, err := s.Loops.LoadForActiveWorkspace(loopID); err != nil {
		writeError(w, http.StatusNotFound, err)
		return
	}
	var req patchLoopRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	loop, err := s.loopCoordinator().Update(loopID, loops.UpdateLoop{
		Name:            req.Name,
		Prompt:          req.Prompt,
		Schedule:        req.Schedule,
		Status:          req.Status,
		Runtime:         req.Runtime,
		ACPAgent:        req.ACPAgent,
		ModelProvider:   req.ModelProvider,
		Model:           req.Model,
		ReasoningEffort: req.ReasoningEffort,
		Directory:       req.Directory,
		WhenMissed:      req.WhenMissed,
		Thread:          req.Thread,
		SpaceID:         req.SpaceID,
	}, req.BoardIDs)
	if err != nil {
		writeError(w, loopErrorStatus(err), err)
		return
	}
	writeJSON(w, http.StatusOK, loop)
}

func (s *Server) handleListLoopRuns(w http.ResponseWriter, r *http.Request, loopID string) {
	if _, err := s.Loops.LoadForActiveWorkspace(loopID); err != nil {
		writeError(w, http.StatusNotFound, err)
		return
	}
	limit := 20
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		_, _ = fmt.Sscanf(raw, "%d", &limit)
	}
	runs, err := s.Loops.Runs(loopID, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": runs})
}

// loopErrorStatus answers a routine in a paused or archived project, or in no
// project at all, as Jaz Cloud does.
func loopErrorStatus(err error) int {
	switch {
	case errors.Is(err, loops.ErrProjectHeld):
		return http.StatusConflict
	case errors.Is(err, fs.ErrNotExist):
		return http.StatusNotFound
	}
	return http.StatusBadRequest
}

type loopRequest struct {
	Name            string         `json:"name,omitempty"`
	Prompt          string         `json:"prompt"`
	Schedule        loops.Schedule `json:"schedule"`
	Status          string         `json:"status,omitempty"`
	Runtime         string         `json:"runtime,omitempty"`
	ACPAgent        string         `json:"acp_agent,omitempty"`
	ModelProvider   string         `json:"model_provider,omitempty"`
	Model           string         `json:"model,omitempty"`
	ReasoningEffort string         `json:"reasoning_effort,omitempty"`
	Directory       string         `json:"directory,omitempty"`
	BotID           string         `json:"bot_id,omitempty"`
	SpaceID         string         `json:"space_id,omitempty"`
	Trigger         *loops.Trigger `json:"trigger,omitempty"`
	WhenMissed      string         `json:"when_missed,omitempty"`
	Thread          string         `json:"thread,omitempty"`
	// BoardIDs puts the loop's app on boards; a loop publishes an app only
	// while it is on a board (there is no separate toggle).
	BoardIDs []string `json:"board_ids,omitempty"`
}

type patchLoopRequest struct {
	Name            *string         `json:"name,omitempty"`
	Prompt          *string         `json:"prompt,omitempty"`
	Schedule        *loops.Schedule `json:"schedule,omitempty"`
	Status          *string         `json:"status,omitempty"`
	Runtime         *string         `json:"runtime,omitempty"`
	ACPAgent        *string         `json:"acp_agent,omitempty"`
	ModelProvider   *string         `json:"model_provider,omitempty"`
	Model           *string         `json:"model,omitempty"`
	ReasoningEffort *string         `json:"reasoning_effort,omitempty"`
	Directory       *string         `json:"directory,omitempty"`
	WhenMissed      *string         `json:"when_missed,omitempty"`
	Thread          *string         `json:"thread,omitempty"`
	SpaceID         *string         `json:"space_id,omitempty"`
	BoardIDs        *[]string       `json:"board_ids,omitempty"`
}

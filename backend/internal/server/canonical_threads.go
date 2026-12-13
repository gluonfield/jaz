package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/httpapi/cloud"
	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

func (s *Server) mountCanonicalThreads(mux workspaceMux) {
	mux.handleAdapter("POST /v1/threads", s.createCanonicalThread)
	mux.HandleFunc("GET /v1/threads/{id}", s.canonicalThread(func(w http.ResponseWriter, _ *http.Request, session storage.Session) {
		writeJSON(w, http.StatusOK, sessionview.Public(session))
	}))
	mux.handleAdapter("PATCH /v1/threads/{id}", s.canonicalThread(s.patchCanonicalThread))
	mux.handleAdapter("DELETE /v1/threads/{id}", s.canonicalThread(s.deleteCanonicalThread))
	mux.handleAdapter("PUT /v1/threads/{id}/user-state", s.canonicalThread(s.patchCanonicalUserState))
	mux.handleAdapter("POST /v1/threads/{id}/steer", s.canonicalThread(s.steerCanonicalThread))
	mux.handleAdapter("POST /v1/threads/{id}/agent/input", s.canonicalThread(s.voiceAgentInput))
	mux.HandleFunc("GET /v1/threads/{id}/events", s.canonicalThread(s.streamCanonicalEvents))
	mux.handleAdapter("GET /v1/threads/{id}/queue", s.canonicalThread(func(w http.ResponseWriter, _ *http.Request, session storage.Session) {
		s.writeCanonicalQueue(w, session, http.StatusOK)
	}))
	mux.handleAdapter("POST /v1/threads/{id}/queue", s.canonicalThread(s.mutateCanonicalQueue))
	mux.handleAdapter("POST /v1/threads/{id}/turns", s.canonicalThread(s.submitCanonicalTurn))
	mux.handleAdapter("POST /v1/threads/{id}/cancel", s.handleCancelCanonicalThread)
	mux.HandleFunc("GET /v1/threads/{id}/repo", s.canonicalThread(s.handleSessionRepo))
	mux.HandleFunc("GET /v1/threads/{id}/repo/changes", s.canonicalThread(s.handleSessionRepoChanges))
	mux.HandleFunc("GET /v1/threads/{id}/repo/diff", s.canonicalThread(s.handleSessionRepoDiff))
	for _, route := range s.ThreadRoutes {
		mux.HandleFunc(route.Pattern, s.canonicalThread(route.Handle))
	}
}

func (s *Server) canonicalThread(handle func(http.ResponseWriter, *http.Request, storage.Session)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		workspaceID := s.activeWorkspaceID()
		if expected := r.Header.Get(cloud.WorkspaceHeader); expected != "" && expected != workspaceID {
			cloud.WriteError(w, cloudsync.ErrWorkspaceChanged)
			return
		}
		if workspaceID != storage.LocalWorkspaceID {
			r.Header.Set(cloud.WorkspaceHeader, workspaceID)
			if s.forwardCanonicalThread(w, r, workspaceID) {
				return
			}
			writeError(w, http.StatusNotFound, storage.ErrSessionNotFound)
			return
		}
		session, err := s.Store.LoadSession(r.PathValue("id"))
		if err == nil && storage.NormalizeWorkspaceID(session.WorkspaceID) == workspaceID {
			handle(w, r, session)
			return
		}
		writeError(w, http.StatusNotFound, storage.ErrSessionNotFound)
	}
}

func (s *Server) handleCancelCanonicalThread(w http.ResponseWriter, r *http.Request) {
	workspaceID := s.activeWorkspaceID()
	if expected := r.Header.Get(cloud.WorkspaceHeader); expected != "" && expected != workspaceID {
		cloud.WriteError(w, cloudsync.ErrWorkspaceChanged)
		return
	}
	id := r.PathValue("id")
	if workspaceID != storage.LocalWorkspaceID {
		s.cancelCloudThread(w, r, workspaceID, id)
		return
	}
	session, err := s.Store.LoadSession(id)
	if err != nil || storage.NormalizeWorkspaceID(session.WorkspaceID) != workspaceID {
		writeError(w, http.StatusNotFound, storage.ErrSessionNotFound)
		return
	}
	if s.ACP != nil {
		_, _ = s.ACP.Cancel(r.Context(), session.ID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"canceled": true})
}

func (s *Server) cancelCloudThread(w http.ResponseWriter, r *http.Request, workspace, id string) {
	raw, status, err := s.Cloud.CancelThread(r.Context(), workspace, id)
	if err != nil {
		cloud.WriteError(w, err)
		return
	}
	var result struct {
		Turn cloudsync.LocalTurn `json:"turn"`
	}
	if json.Unmarshal(raw, &result) == nil && result.Turn.ID != "" {
		s.cancelCloudLocalTurn(workspace, id, result.Turn.ID)
	}
	cloud.WriteRawJSON(w, status, raw)
}

func (s *Server) forwardCanonicalThread(w http.ResponseWriter, r *http.Request, workspace string) bool {
	switch r.Pattern {
	case "GET /v1/threads/{id}/queue", "POST /v1/threads/{id}/queue":
		if bridge, ok := s.Cloud.(cloudLocalTurnBridge); ok && s.ACP != nil {
			id := r.PathValue("id")
			if runner, err := s.findCloudLocalRunner(workspace, id); err == nil && runner.ID != "" {
				defer s.kickCloudLocalQueue(bridge, workspace, id, runner.ID)
			}
		}
	case "POST /v1/threads/{id}/agent/input":
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 256<<10))
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return true
		}
		if s.trySubmitModeBTurn(w, r, workspace, r.PathValue("id"), body) {
			return true
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
	case "POST /v1/threads/{id}/steer":
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return true
		}
		if s.trySubmitModeBTurn(w, r, workspace, r.PathValue("id"), body) {
			return true
		}
		if bridge, ok := s.Cloud.(interface {
			SteerThread(context.Context, string, string, json.RawMessage) (json.RawMessage, int, error)
		}); ok {
			raw, status, err := bridge.SteerThread(r.Context(), workspace, r.PathValue("id"), body)
			if err != nil {
				cloud.WriteError(w, err)
			} else {
				cloud.WriteRawJSON(w, status, raw)
			}
			return true
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
	case "POST /v1/threads/{id}/turns":
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 12<<20))
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return true
		}
		id := r.PathValue("id")
		if s.trySubmitModeBTurn(w, r, workspace, id, body) {
			return true
		}
		execution, err := s.loadCloudDeviceExecution(workspace, id)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return true
		}
		body, err = execution.apply(body)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return true
		}
		if bridge, ok := s.Cloud.(interface {
			CreateTurn(context.Context, string, string, json.RawMessage) (json.RawMessage, int, error)
		}); ok {
			raw, status, err := bridge.CreateTurn(r.Context(), workspace, id, body)
			if err != nil {
				cloud.WriteError(w, err)
				return true
			}
			cloud.WriteRawJSON(w, status, raw)
			return true
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
	case "PATCH /v1/threads/{id}":
		if bridge, ok := s.Cloud.(interface {
			UpdateThread(context.Context, string, string, json.RawMessage) (json.RawMessage, int, error)
		}); ok {
			cloud.Forward(w, r, func(ctx context.Context, id string, body json.RawMessage) (json.RawMessage, int, error) {
				raw, status, err := bridge.UpdateThread(ctx, workspace, id, body)
				if err == nil {
					err = s.refileCloudLocalRunner(workspace, id, body)
				}
				return raw, status, err
			})
			return true
		}
	case "DELETE /v1/threads/{id}":
		if bridge, ok := s.Cloud.(interface {
			DeleteThread(context.Context, string, string) (json.RawMessage, int, error)
		}); ok {
			raw, status, err := bridge.DeleteThread(r.Context(), workspace, r.PathValue("id"))
			if err != nil {
				cloud.WriteError(w, err)
			} else {
				cloud.WriteRawJSON(w, status, raw)
			}
			return true
		}
	case "PUT /v1/threads/{id}/user-state":
		cloud.UpdateThreadUserState(w, r, workspace, s.Cloud.UpdateUserState)
		return true
	}
	return s.proxyCloud(w, r)
}

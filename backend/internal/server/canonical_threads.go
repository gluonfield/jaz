package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/httpapi/cloud"
	"github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/turnrunner"
	"github.com/gluonfield/jaz/protocol/turnengine"
)

const (
	readOutboxRoute   = "GET /v1/threads/{id}/outbox"
	changeOutboxRoute = "POST /v1/threads/{id}/outbox"
	threadTurnRoute   = "POST /v1/threads/{id}/turns"
	threadSteerRoute  = "POST /v1/threads/{id}/steer"
	threadInputRoute  = "POST /v1/threads/{id}/agent/input"
)

func (s *Server) mountCanonicalThreads(mux workspaceMux) {
	mux.handleAdapter("POST /v1/threads", s.createCanonicalThread)
	mux.HandleFunc("GET /v1/threads/{id}", s.canonicalThread(func(w http.ResponseWriter, _ *http.Request, session storage.Session) {
		writeJSON(w, http.StatusOK, sessionview.Public(session))
	}))
	mux.handleAdapter("PATCH /v1/threads/{id}", s.canonicalThread(s.patchCanonicalThread))
	mux.handleAdapter("DELETE /v1/threads/{id}", s.canonicalThread(s.deleteCanonicalThread))
	mux.handleAdapter("PUT /v1/threads/{id}/user-state", s.canonicalThread(s.patchCanonicalUserState))
	mux.handleAdapter(threadSteerRoute, s.canonicalThread(s.steerCanonicalThread))
	mux.handleAdapter(threadInputRoute, s.canonicalThread(s.steerCanonicalThread))
	mux.HandleFunc("GET /v1/threads/{id}/events", s.canonicalThread(s.streamCanonicalEvents))
	mux.handleAdapter("GET /v1/threads/{id}/queue", s.canonicalThread(func(w http.ResponseWriter, _ *http.Request, session storage.Session) {
		s.writeCanonicalQueue(w, session, http.StatusOK)
	}))
	mux.handleAdapter("POST /v1/threads/{id}/queue", s.canonicalThread(s.mutateCanonicalQueue))
	outbox := s.canonicalThread(func(w http.ResponseWriter, r *http.Request, session storage.Session) {
		unlock := s.lockSession(session.ID)
		changed := sessions.Outbox(w, r, s.Store, session)
		unlock()
		if changed {
			s.publishMessagesChanged(session.ID)
			s.drainQueueSoon(session.ID)
		}
	})
	mux.handleAdapter(readOutboxRoute, outbox)
	mux.handleAdapter(changeOutboxRoute, outbox)
	mux.handleAdapter(threadTurnRoute, s.canonicalThread(s.submitCanonicalTurn))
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
	session, err := s.loadLocalSession(id)
	if err != nil {
		writeError(w, http.StatusNotFound, storage.ErrSessionNotFound)
		return
	}
	defer s.lockPromptAdmission(session.ID)()
	cmd := turnengine.Command{Mode: turnengine.CancelMode, ExpectedID: activeTurnID(session)}
	decision, err := s.Store.DecideTurn(session.ID, storage.TurnInput{Command: cmd})
	if err != nil {
		writeSubmissionError(w, err)
		return
	}
	canceled := false
	ctx, cancel := serverActionContext()
	defer cancel()
	if decision.Action == turnengine.Stop && s.ACP != nil {
		out, err := s.ACP.CancelTurn(ctx, turnrunner.CancelRequest{ThreadID: session.ID, TurnID: cmd.ExpectedID, Origin: "user_stop"})
		if err != nil {
			writeError(w, http.StatusConflict, err)
			return
		}
		canceled = out.Disposition == turnrunner.DispositionCancelled
	}
	inactiveBot := decision.Session.SourceType == storage.SourceBot
	untracked := decision.Session.Runtime == storage.RuntimeACP && decision.Session.Status == storage.StatusRunning
	if decision.Action == turnengine.Idle && cmd.ExpectedID == "" && (inactiveBot || untracked) && s.ACP != nil {
		if _, err := s.ACP.Stop(ctx, session.ID); err != nil {
			writeError(w, http.StatusConflict, err)
			return
		}
	}
	result := map[string]any{"canceled": canceled, "thread_id": session.ID}
	if canceled {
		result["turn"] = queueTurn(session, storage.QueuedMessage{ID: session.Turn.ID, SentAt: session.Turn.StartedAt}, "interrupted")
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) cancelCloudThread(w http.ResponseWriter, r *http.Request, workspace, id string) {
	raw, status, err := s.Cloud.CancelThread(r.Context(), workspace, id)
	if err != nil {
		cloud.WriteError(w, err)
		return
	}
	cloud.WriteRawJSON(w, status, raw)
}

func (s *Server) forwardCanonicalThread(w http.ResponseWriter, r *http.Request, workspace string) bool {
	switch r.Pattern {
	case threadTurnRoute, threadSteerRoute, threadInputRoute:
		return s.forwardThreadInput(w, r, workspace)
	case "PATCH /v1/threads/{id}":
		if bridge, ok := s.Cloud.(interface {
			UpdateThread(context.Context, string, string, json.RawMessage) (json.RawMessage, int, error)
		}); ok {
			cloud.Forward(w, r, func(ctx context.Context, id string, body json.RawMessage) (json.RawMessage, int, error) {
				return bridge.UpdateThread(ctx, workspace, id, body)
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

func (s *Server) forwardThreadInput(w http.ResponseWriter, r *http.Request, workspace string) bool {
	var limit int64 = 256 << 10
	var action cloudsync.ThreadInput
	switch r.Pattern {
	case threadTurnRoute:
		limit, action = 12<<20, cloudsync.SubmitTurn
	case threadSteerRoute:
		limit, action = 1<<20, cloudsync.SteerTurn
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return true
	}
	id := r.PathValue("id")
	bridge, ok := s.Cloud.(interface {
		SendThreadInput(context.Context, string, string, cloudsync.ThreadInput, json.RawMessage) (json.RawMessage, int, error)
	})
	if !ok || r.Pattern == threadInputRoute {
		r.Body = io.NopCloser(bytes.NewReader(body))
		r.ContentLength = int64(len(body))
		return s.proxyCloud(w, r)
	}
	raw, status, err := bridge.SendThreadInput(r.Context(), workspace, id, action, body)
	if err != nil {
		cloud.WriteError(w, err)
	} else {
		cloud.WriteRawJSON(w, status, raw)
	}
	return true
}

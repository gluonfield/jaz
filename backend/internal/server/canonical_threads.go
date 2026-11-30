package server

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/wins/jaz/backend/internal/cloudsync"
	"github.com/wins/jaz/backend/internal/httpapi/cloud"
	"github.com/wins/jaz/backend/internal/sessionview"
	"github.com/wins/jaz/backend/internal/storage"
)

type canonicalCloudProxy interface {
	ProxyActiveWorkspace(http.ResponseWriter, *http.Request) bool
	ProxyActiveWorkspaceSSE(http.ResponseWriter, *http.Request) bool
}

func (s *Server) mountCanonicalThreads(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/threads", s.createCanonicalThread)
	mux.HandleFunc("GET /v1/threads/{id}", s.canonicalThread(func(w http.ResponseWriter, _ *http.Request, session storage.Session) {
		writeJSON(w, http.StatusOK, sessionview.Public(session))
	}))
	mux.HandleFunc("PATCH /v1/threads/{id}", s.canonicalThread(s.fileThreadInProject))
	mux.HandleFunc("GET /v1/threads/{id}/events", s.canonicalThread(s.streamCanonicalEvents))
	mux.HandleFunc("GET /v1/threads/{id}/queue", s.canonicalThread(func(w http.ResponseWriter, _ *http.Request, session storage.Session) {
		writeCanonicalQueue(w, session)
	}))
	mux.HandleFunc("POST /v1/threads/{id}/queue", s.canonicalThread(s.mutateCanonicalQueue))
	mux.HandleFunc("POST /v1/threads/{id}/turns", s.canonicalThread(s.submitCanonicalTurn))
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
		session, err := s.Store.LoadSession(r.PathValue("id"))
		if err == nil && storage.NormalizeWorkspaceID(session.WorkspaceID) == workspaceID {
			handle(w, r, session)
			return
		}
		if workspaceID != storage.LocalWorkspaceID && s.forwardCanonicalThread(w, r) {
			return
		}
		writeError(w, http.StatusNotFound, storage.ErrSessionNotFound)
	}
}

func (s *Server) forwardCanonicalThread(w http.ResponseWriter, r *http.Request) bool {
	switch r.Pattern {
	case "POST /v1/threads/{id}/turns":
		if bridge, ok := s.Cloud.(interface {
			CreateTurn(context.Context, string, json.RawMessage) (json.RawMessage, int, error)
		}); ok {
			cloud.Forward(w, r, bridge.CreateTurn)
			return true
		}
	case "PATCH /v1/threads/{id}":
		if bridge, ok := s.Cloud.(interface {
			UpdateThread(context.Context, string, json.RawMessage) (json.RawMessage, int, error)
		}); ok {
			cloud.Forward(w, r, bridge.UpdateThread)
			return true
		}
	case "GET /v1/threads/{id}/events":
		if proxy, ok := s.Cloud.(canonicalCloudProxy); ok {
			return proxy.ProxyActiveWorkspaceSSE(w, r)
		}
	}
	return s.proxyCloud(w, r)
}

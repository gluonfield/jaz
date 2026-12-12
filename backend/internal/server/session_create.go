package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	cloudapi "github.com/gluonfield/jaz/backend/internal/httpapi/cloud"
	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/visualize"
)

type createSessionRequest = sessionsapi.CreateRequest

func (s *Server) handleCreateSession(w http.ResponseWriter, r *http.Request) {
	var req createSessionRequest
	if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&req)
	}
	req.CloudCredentialProfileID = strings.TrimSpace(req.CloudCredentialProfileID)
	workspaceID := s.activeWorkspaceID()
	if expected := r.Header.Get(cloudapi.WorkspaceHeader); expected != "" && expected != workspaceID {
		cloudapi.WriteError(w, cloudsync.ErrWorkspaceChanged)
		return
	}
	if workspaceID != storage.LocalWorkspaceID {
		if isLocalACPCreate(req) {
			s.createModeBCloudThread(w, r, workspaceID, &sessionsapi.ThreadCreateRequest{CreateRequest: req})
			return
		}
		if req.CloudCredentialProfileID != "" {
			writeError(w, http.StatusBadRequest, fmt.Errorf("native credentials require a native session"))
			return
		}
		s.createCloudSession(w, r, req.CloudThread(workspaceID))
		return
	}
	if strings.EqualFold(strings.TrimSpace(req.Backend), "cloud") || strings.TrimSpace(req.ModelProfileID) != "" {
		writeError(w, http.StatusBadRequest, fmt.Errorf("select a Cloud workspace to create a Cloud thread"))
		return
	}
	switch strings.TrimSpace(req.Runtime) {
	case "", storage.RuntimeACP:
		s.createACPSession(w, r, req, workspaceID)
		return
	default:
		writeError(w, http.StatusBadRequest, fmt.Errorf("unsupported session runtime %q; use acp", req.Runtime))
		return
	}
}

func (s *Server) createCloudSession(w http.ResponseWriter, r *http.Request, req cloudsync.CreateThreadRequest) {
	session, err := s.Cloud.CreateThread(r.Context(), req)
	if err != nil {
		cloudapi.WriteError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, sessionview.Public(session))
}

func (s *Server) createACPSession(w http.ResponseWriter, r *http.Request, req createSessionRequest, workspaceID string) {
	if s.ACP == nil {
		writeError(w, http.StatusInternalServerError, fmt.Errorf("acp manager is not configured"))
		return
	}
	spawn, err := s.acpSpawnRequest(r.Context(), req, workspaceID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := serverACPBootstrapContext()
	defer cancel()
	session, err := s.ACP.CreateSession(ctx, spawn)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, sessionview.Public(session))
}

func (s *Server) acpSpawnRequest(ctx context.Context, req createSessionRequest, workspaceID string) (acp.SpawnRequest, error) {
	if runtime := strings.TrimSpace(req.Runtime); runtime != "" && runtime != storage.RuntimeACP {
		return acp.SpawnRequest{}, fmt.Errorf("unsupported session runtime %q; use acp", req.Runtime)
	}
	if req.CloudCredentialProfileID != "" && workspaceID == storage.LocalWorkspaceID {
		return acp.SpawnRequest{}, fmt.Errorf("select the Cloud workspace that owns the agent profile")
	}
	directory := strings.TrimSpace(req.Directory)
	spaceID := strings.TrimSpace(req.SpaceID)
	worktree := req.Worktree != nil && *req.Worktree
	local := workspaceID == storage.LocalWorkspaceID
	if worktree && directory == "" && (!local || spaceID == "") {
		return acp.SpawnRequest{}, fmt.Errorf("worktree requires a directory pointing at a git repository")
	}
	surface := strings.TrimSpace(req.ArtifactSurface)
	if surface != "" && surface != string(visualize.SurfaceChat) && surface != string(visualize.SurfaceCanvas) {
		return acp.SpawnRequest{}, fmt.Errorf("unsupported artifact surface %q; use chat or canvas", surface)
	}
	spawn := acp.SpawnRequest{
		ACPAgent:                 strings.TrimSpace(req.Agent),
		Slug:                     req.Slug,
		Title:                    req.Title,
		Directory:                directory,
		Worktree:                 worktree,
		WorkspaceID:              workspaceID,
		SpaceID:                  spaceID,
		CloudCredentialProfileID: req.CloudCredentialProfileID,
		ArtifactSurface:          surface,
		ModelProvider:            strings.TrimSpace(req.ModelProvider),
		Model:                    strings.TrimSpace(req.Model),
		ReasoningEffort:          strings.TrimSpace(req.ReasoningEffort),
	}
	if err := acp.PlaceInProject(ctx, s.Projects, &spawn, req.Worktree == nil || !local); err != nil {
		return acp.SpawnRequest{}, err
	}
	return spawn, nil
}

package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/wins/jaz/backend/internal/acp"
	"github.com/wins/jaz/backend/internal/cloudsync"
	cloudapi "github.com/wins/jaz/backend/internal/httpapi/cloud"
	sessionsapi "github.com/wins/jaz/backend/internal/httpapi/sessions"
	"github.com/wins/jaz/backend/internal/sessionview"
	"github.com/wins/jaz/backend/internal/storage"
	"github.com/wins/jaz/backend/internal/visualize"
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
		s.createCloudSession(w, r, req)
		return
	}
	if strings.EqualFold(strings.TrimSpace(req.Backend), "cloud") || strings.TrimSpace(req.ModelProfileID) != "" {
		writeError(w, http.StatusBadRequest, fmt.Errorf("select a Cloud workspace to create a Cloud thread"))
		return
	}
	switch strings.TrimSpace(req.Runtime) {
	case "", storage.RuntimeACP:
		s.createACPSession(w, req, workspaceID)
		return
	default:
		writeError(w, http.StatusBadRequest, fmt.Errorf("unsupported session runtime %q; use acp", req.Runtime))
		return
	}
}

func (s *Server) createCloudSession(w http.ResponseWriter, r *http.Request, req createSessionRequest) {
	if s.Cloud == nil {
		writeError(w, http.StatusServiceUnavailable, fmt.Errorf("Jaz Cloud is not configured"))
		return
	}
	target := strings.TrimSpace(req.ExecutorTarget)
	if target == "" {
		target = strings.TrimSpace(req.MachineID)
	}
	session, err := s.Cloud.CreateThread(r.Context(), cloudsync.CreateThreadRequest{
		WorkspaceID:            r.Header.Get(cloudapi.WorkspaceHeader),
		Title:                  strings.TrimSpace(req.Title),
		SpaceID:                strings.TrimSpace(req.SpaceID),
		Agent:                  strings.TrimSpace(req.Agent),
		ModelProfileID:         strings.TrimSpace(req.ModelProfileID),
		Model:                  strings.TrimSpace(req.Model),
		ReasoningEffort:        strings.TrimSpace(req.ReasoningEffort),
		ExecutorTarget:         target,
		DeviceGrantID:          strings.TrimSpace(req.DeviceGrantID),
		DeviceCwd:              strings.TrimSpace(req.DeviceCwd),
		PersonalSourcesEnabled: req.PersonalSourcesEnabled,
		EnvironmentID:          strings.TrimSpace(req.EnvironmentID),
		GitRepos:               req.GitRepos,
		GitRepo:                strings.TrimSpace(req.GitRepo),
		GitBaseBranch:          strings.TrimSpace(req.GitBaseBranch),
		GitBranch:              strings.TrimSpace(req.GitBranch),
	})
	if err != nil {
		cloudapi.WriteError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, sessionview.Public(session))
}

func (s *Server) createACPSession(w http.ResponseWriter, req createSessionRequest, workspaceID string) {
	if s.ACP == nil {
		writeError(w, http.StatusInternalServerError, fmt.Errorf("acp manager is not configured"))
		return
	}
	spawn, err := acpSpawnRequest(req, workspaceID)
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

func acpSpawnRequest(req createSessionRequest, workspaceID string) (acp.SpawnRequest, error) {
	if runtime := strings.TrimSpace(req.Runtime); runtime != "" && runtime != storage.RuntimeACP {
		return acp.SpawnRequest{}, fmt.Errorf("unsupported session runtime %q; use acp", req.Runtime)
	}
	if req.CloudCredentialProfileID != "" && workspaceID == storage.LocalWorkspaceID {
		return acp.SpawnRequest{}, fmt.Errorf("select the Cloud workspace that owns the agent profile")
	}
	directory := strings.TrimSpace(req.Directory)
	if req.Worktree && directory == "" {
		return acp.SpawnRequest{}, fmt.Errorf("worktree requires a directory pointing at a git repository")
	}
	surface := strings.TrimSpace(req.ArtifactSurface)
	if surface != "" && surface != string(visualize.SurfaceChat) && surface != string(visualize.SurfaceCanvas) {
		return acp.SpawnRequest{}, fmt.Errorf("unsupported artifact surface %q; use chat or canvas", surface)
	}
	return acp.SpawnRequest{
		ACPAgent:                 strings.TrimSpace(req.Agent),
		Slug:                     req.Slug,
		Title:                    req.Title,
		Directory:                directory,
		Worktree:                 req.Worktree,
		WorkspaceID:              workspaceID,
		CloudCredentialProfileID: req.CloudCredentialProfileID,
		ArtifactSurface:          surface,
		ModelProvider:            strings.TrimSpace(req.ModelProvider),
		Model:                    strings.TrimSpace(req.Model),
		ReasoningEffort:          strings.TrimSpace(req.ReasoningEffort),
	}, nil
}

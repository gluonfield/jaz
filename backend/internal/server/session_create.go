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
	"github.com/gluonfield/jaz/backend/internal/projects"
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
	if req.Worktree && directory == "" {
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
		Worktree:                 req.Worktree,
		WorkspaceID:              workspaceID,
		SpaceID:                  strings.TrimSpace(req.SpaceID),
		CloudCredentialProfileID: req.CloudCredentialProfileID,
		ArtifactSurface:          surface,
		ModelProvider:            strings.TrimSpace(req.ModelProvider),
		Model:                    strings.TrimSpace(req.Model),
		ReasoningEffort:          strings.TrimSpace(req.ReasoningEffort),
	}
	return spawn, s.placeInProject(ctx, workspaceID, &spawn)
}

// placeInProject runs a project's new chat in the project's folders on this
// device, its default first, unless the request chose a folder, and files a
// Local chat started in a project's folder into that project. A Local project
// without folders runs chats in its files. A Local project must exist.
func (s *Server) placeInProject(ctx context.Context, workspace string, spawn *acp.SpawnRequest) error {
	if spawn.SpaceID == "" {
		if workspace != storage.LocalWorkspaceID || spawn.Directory == "" {
			return nil
		}
		id, err := s.Projects.ProjectAt(spawn.Directory)
		spawn.SpaceID = id
		return err
	}
	if spawn.Directory != "" {
		if workspace != storage.LocalWorkspaceID {
			return nil
		}
		_, err := s.Projects.Get(spawn.SpaceID)
		return err
	}
	folders, err := s.projectFolders(ctx, workspace, spawn.SpaceID)
	switch {
	case err != nil:
	case len(folders) > 0:
		spawn.Directory, spawn.Worktree, spawn.Folders = folders[0].Path, folders[0].Worktree, folders[1:]
	case workspace == storage.LocalWorkspaceID:
		spawn.Directory, err = s.Projects.FilesDir(spawn.SpaceID)
	}
	return err
}

// projectFolders returns where a project's new chat on this device works: its
// default folder here first, each on a worktree of its own when it asks for one.
func (s *Server) projectFolders(ctx context.Context, workspace, spaceID string) ([]acp.Folder, error) {
	folders, err := s.Projects.Folders(ctx, workspace, spaceID)
	out := make([]acp.Folder, len(folders))
	for i, folder := range folders {
		out[i] = acp.Folder{Path: folder.Path, Worktree: projects.InWorktree(ctx, folder)}
	}
	return out, err
}

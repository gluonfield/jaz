package server

import (
	"context"
	"fmt"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/acp"
	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/visualize"
)

func (s *Server) acpSpawnRequest(ctx context.Context, req sessionsapi.CreateRequest, workspaceID string) (acp.SpawnRequest, error) {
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
	switch visualize.Surface(surface) {
	case "", visualize.SurfaceChat, visualize.SurfaceCanvas:
	case visualize.SurfaceAtlas:
		if !local || spaceID == "" {
			return acp.SpawnRequest{}, fmt.Errorf("Atlas requires a local project")
		}
	default:
		return acp.SpawnRequest{}, fmt.Errorf("unsupported artifact surface %q", surface)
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

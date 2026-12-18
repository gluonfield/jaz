package cloudsync

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func (s *Service) storeEndpointCache(gen uint64, path string, raw json.RawMessage) {
	s.mu.Lock()
	if s.accountGen == gen {
		s.endpointCache[path] = cachedEndpoint{raw: raw, at: time.Now()}
	}
	s.mu.Unlock()
}

func (s *Service) fetchCachedEndpoint(ctx context.Context, path string, disconnectedFallback json.RawMessage) (json.RawMessage, error) {
	s.mu.RLock()
	gen := s.accountGen
	var acc accountSession
	var ok bool
	if s.activeWorkspaceID != "" && s.activeWorkspaceID != LocalWorkspaceID {
		acc, ok = s.accounts[s.activeWorkspaceID]
	}
	cached := s.endpointCache[path]
	s.mu.RUnlock()

	if !ok || acc.Token == "" {
		if disconnectedFallback != nil {
			return disconnectedFallback, nil
		}
		return nil, ErrNotConnected
	}
	raw, _, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodGet, acc.BaseURL, path, acc.Token, nil)
	if err != nil {
		if len(cached.raw) > 0 && s.isGeneration(gen) {
			return cached.raw, nil
		}
		return nil, err
	}
	s.storeEndpointCache(gen, path, raw)
	return raw, nil
}

func (s *Service) ListModels(ctx context.Context) (json.RawMessage, error) {
	return s.ListModelsForWorkspace(ctx, "")
}

func (s *Service) ListMachines(ctx context.Context) (json.RawMessage, error) {
	return s.ListMachinesForWorkspace(ctx, "")
}

func (s *Service) ListMachinesForWorkspace(ctx context.Context, expected string) (json.RawMessage, error) {
	raw, _, err := s.selectedJSON(ctx, expected, http.MethodGet, "/v1/machines", nil)
	if expected == "" && errors.Is(err, ErrNotConnected) {
		return json.RawMessage(`{"machines":[]}`), nil
	}
	return raw, err
}

func (s *Service) GetUsageSummary(ctx context.Context) (json.RawMessage, error) {
	return s.fetchCachedEndpoint(ctx, "/v1/usage/summary", nil)
}

// Me fetches the active workspace's live identity, including the org name and icon.
func (s *Service) Me(ctx context.Context) (CloudUser, error) {
	acc, err := s.activeAuthedAccount()
	if err != nil {
		return CloudUser{}, err
	}
	return s.clientFor(acc.ID).getMe(ctx, acc.BaseURL, acc.Token)
}

func (s *Service) ListSpaces(ctx context.Context, archived bool) ([]storage.CloudSpace, error) {
	acc, gen, ok := s.activeAccountWithGen()
	if !ok {
		return []storage.CloudSpace{}, nil
	}
	if acc.Token == "" {
		return nil, ErrNotConnected
	}
	remote, err := s.clientFor(acc.ID).listSpaces(ctx, acc.BaseURL, acc.Token, archived)
	if !s.isGeneration(gen) {
		return nil, ErrWorkspaceChanged
	}
	if err == nil {
		if !archived {
			_ = s.store.ReplaceCloudSpaces(ctx, acc.ID, remote)
		}
		return remote, nil
	}
	var upstream *UpstreamError
	if archived || ctx.Err() != nil || errors.Is(err, ErrNotConnected) ||
		(errors.As(err, &upstream) && (upstream.StatusCode == http.StatusUnauthorized || upstream.StatusCode == http.StatusForbidden)) {
		return nil, err
	}
	spaces, err := s.store.ListCloudSpaces(ctx, acc.ID)
	if err != nil {
		return nil, err
	}
	if !s.isGeneration(gen) {
		return nil, ErrWorkspaceChanged
	}
	active := make([]storage.CloudSpace, 0, len(spaces))
	for _, sp := range spaces {
		if !sp.Archived {
			active = append(active, sp)
		}
	}
	return active, nil
}

func (s *Service) CreateSpace(ctx context.Context, req CreateSpaceRequest) (storage.CloudSpace, error) {
	acc, gen, ok := s.accountForContext(ctx)
	if !ok || acc.Token == "" {
		return storage.CloudSpace{}, ErrNotConnected
	}
	created, err := s.clientFor(acc.ID).createSpace(ctx, acc.BaseURL, acc.Token, req)
	if err != nil {
		return storage.CloudSpace{}, err
	}
	created.AccountID = acc.ID
	if s.isGeneration(gen) {
		_ = s.store.UpsertCloudSpace(ctx, acc.ID, created)
	}
	return created, nil
}

func (s *Service) PatchSpace(ctx context.Context, spaceID string, body json.RawMessage) (json.RawMessage, int, error) {
	if err := validatePathSegment(spaceID); err != nil {
		return nil, 0, err
	}
	acc, gen, ok := s.accountForContext(ctx)
	if !ok || acc.Token == "" {
		return nil, 0, ErrNotConnected
	}
	raw, status, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodPatch, acc.BaseURL, "/v1/spaces/"+url.PathEscape(spaceID), acc.Token, body)
	if err != nil {
		return nil, status, err
	}
	var updated storage.CloudSpace
	if json.Unmarshal(raw, &updated) == nil && updated.ID != "" && s.isGeneration(gen) {
		updated.AccountID = acc.ID
		_ = s.store.UpsertCloudSpace(ctx, acc.ID, updated)
	}
	return raw, status, nil
}

func (s *Service) AddSpaceMember(ctx context.Context, spaceID string, body json.RawMessage) (json.RawMessage, int, error) {
	return s.authedSegmentJSON(ctx, http.MethodPost, "/v1/spaces/", spaceID, "/members", body)
}

func (s *Service) GetSpace(ctx context.Context, spaceID string) (json.RawMessage, int, error) {
	return s.authedSegmentJSON(ctx, http.MethodGet, "/v1/spaces/", spaceID, "", nil)
}

// SpaceLocalFolders returns the folders on its owner's devices of a Cloud
// project in workspace.
func (s *Service) SpaceLocalFolders(ctx context.Context, workspace, spaceID string) ([]storage.ProjectLocalFolder, error) {
	if err := validatePathSegment(spaceID); err != nil {
		return nil, err
	}
	acc, ok := s.currentAccountToken(workspace)
	if !ok || acc.Token == "" {
		return nil, ErrNotConnected
	}
	raw, _, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodGet, acc.BaseURL, "/v1/spaces/"+url.PathEscape(spaceID), s.latestToken(acc), nil)
	if err != nil {
		return nil, err
	}
	var space storage.CloudSpace
	return space.LocalFolders, json.Unmarshal(raw, &space)
}

func (s *Service) DeleteSpace(ctx context.Context, spaceID string) (json.RawMessage, int, error) {
	if err := validatePathSegment(spaceID); err != nil {
		return nil, 0, err
	}
	acc, gen, ok := s.accountForContext(ctx)
	if !ok || acc.Token == "" {
		return nil, 0, ErrNotConnected
	}
	raw, status, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodDelete, acc.BaseURL, "/v1/spaces/"+url.PathEscape(spaceID), acc.Token, nil)
	if err != nil {
		return nil, status, err
	}
	if s.isGeneration(gen) {
		if spaces, listErr := s.store.ListCloudSpaces(ctx, acc.ID); listErr == nil {
			filtered := make([]storage.CloudSpace, 0, len(spaces))
			for _, sp := range spaces {
				if sp.ID != spaceID {
					filtered = append(filtered, sp)
				}
			}
			_ = s.store.ReplaceCloudSpaces(ctx, acc.ID, filtered)
		}
		s.TriggerSync()
	}
	return raw, status, nil
}

func (s *Service) PresignUpload(ctx context.Context, runID string, body json.RawMessage) (json.RawMessage, int, error) {
	return s.authedSegmentJSON(ctx, http.MethodPost, "/v1/runs/", runID, "/uploads/presign", body)
}

func (s *Service) CommitUpload(ctx context.Context, runID string, body json.RawMessage) (json.RawMessage, int, error) {
	return s.authedSegmentJSON(ctx, http.MethodPost, "/v1/runs/", runID, "/uploads/commit", body)
}

type RunFileRequest struct {
	RunID    string
	Path     string
	RawQuery string
	Range    string
}

func (s *Service) OpenRunFile(ctx context.Context, file RunFileRequest) (*http.Response, error) {
	acc, err := s.activeAuthedAccount()
	if err != nil {
		return nil, err
	}
	if err := validatePathSegment(file.RunID); err != nil {
		return nil, err
	}
	path, err := cleanProxyPath("/v1/runs/" + file.RunID + "/files/" + file.Path)
	if err != nil {
		return nil, err
	}
	target := proxyURL(acc.BaseURL, path, file.RawQuery)
	return s.clientFor(acc.ID).openRunFile(ctx, acc, target, file.Range)
}

package cloudsync

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"

	"github.com/wins/jaz/backend/internal/projects"
	"github.com/wins/jaz/backend/internal/storage"
)

var _ projects.Cloud = (*Service)(nil)

// ListSpaceFiles lists a folder of a Cloud project for an agent of workspace.
func (s *Service) ListSpaceFiles(ctx context.Context, workspace, spaceID, rel string) ([]projects.Node, error) {
	acc, path, err := s.spaceFilesPath(workspace, spaceID, "/files", rel)
	if err != nil {
		return nil, err
	}
	raw, _, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodGet, acc.BaseURL, path, s.latestToken(acc), nil)
	if err != nil {
		return nil, err
	}
	var listing struct {
		Entries []projects.Node `json:"entries"`
	}
	return listing.Entries, json.Unmarshal(raw, &listing)
}

// ReadSpaceFile reads up to limit bytes of a Cloud project file from offset,
// with the file's size.
func (s *Service) ReadSpaceFile(ctx context.Context, workspace, spaceID, rel string, offset, limit int64) ([]byte, int64, error) {
	acc, path, err := s.spaceFilesPath(workspace, spaceID, "/files/content", rel)
	if err != nil {
		return nil, 0, err
	}
	resp, err := s.clientFor(acc.ID).withSession(ctx, s.latestToken(acc), func(token string) (*http.Response, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, acc.BaseURL+path, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", offset, offset+limit-1))
		return s.client.http.Do(req)
	})
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusRequestedRangeNotSatisfiable && (resp.StatusCode < 200 || resp.StatusCode >= 300) {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		return nil, 0, parseUpstreamError(resp.StatusCode, raw)
	}
	size, err := strconv.ParseInt(resp.Header.Get("X-ProjectFS-Total-Size"), 10, 64)
	if err != nil {
		return nil, 0, fmt.Errorf("Jaz Cloud did not report the size of %s", rel)
	}
	if resp.StatusCode == http.StatusRequestedRangeNotSatisfiable {
		return nil, size, nil
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit))
	return data, size, err
}

func (s *Service) spaceFilesPath(workspace, spaceID, suffix, rel string) (storage.CloudAccount, string, error) {
	if err := validatePathSegment(spaceID); err != nil {
		return storage.CloudAccount{}, "", err
	}
	acc, ok := s.currentAccountToken(workspace)
	if !ok || acc.Token == "" {
		return storage.CloudAccount{}, "", ErrNotConnected
	}
	return acc, "/v1/spaces/" + url.PathEscape(spaceID) + suffix + "?path=" + url.QueryEscape(rel), nil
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

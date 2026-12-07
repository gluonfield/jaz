package cloudsync

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

var ErrWorkspaceChanged = errors.New("active Cloud workspace changed")

type AccountSelection struct {
	ID         string
	Generation uint64
}

func (s *Service) ActiveCloudAccount() (storage.CloudAccount, AccountSelection) {
	acc, gen, _ := s.activeAccountWithGen()
	if acc.Token == "" {
		return storage.CloudAccount{}, AccountSelection{}
	}
	return acc, AccountSelection{ID: acc.ID, Generation: gen}
}

func (s *Service) ListModelsForWorkspace(ctx context.Context, expected string) (json.RawMessage, error) {
	raw, _, err := s.selectedJSON(ctx, expected, http.MethodGet, "/v1/models", nil)
	if expected == "" && errors.Is(err, ErrNotConnected) {
		return json.RawMessage(`{"models":[]}`), nil
	}
	return raw, err
}

func (s *Service) ACPProfiles(ctx context.Context, expected, method, path string, body json.RawMessage) (json.RawMessage, int, error) {
	clean, err := cleanProxyPath(path)
	if err != nil {
		return nil, 0, err
	}
	return s.selectedJSON(ctx, expected, method, clean, body)
}

func (s *Service) selectedJSON(ctx context.Context, expected, method, path string, body json.RawMessage) (json.RawMessage, int, error) {
	acc, selection := s.ActiveCloudAccount()
	if expected != "" && expected != selection.ID {
		return nil, 0, ErrWorkspaceChanged
	}
	if selection.ID == "" {
		return nil, 0, ErrNotConnected
	}
	current := func() bool {
		_, active := s.ActiveCloudAccount()
		return active == selection
	}
	client := s.clientFor(acc.ID)
	client.refresh = func(ctx context.Context, token string) (string, error) {
		if !current() {
			return "", ErrWorkspaceChanged
		}
		next, err := s.refreshAccountToken(ctx, acc.ID, token)
		if !current() {
			return "", ErrWorkspaceChanged
		}
		return next, err
	}
	raw, status, err := client.doJSON(ctx, method, acc.BaseURL, path, acc.Token, body)
	if !current() {
		return nil, 0, ErrWorkspaceChanged
	}
	return raw, status, err
}

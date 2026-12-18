package cloudsync

import (
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func (s *Service) fileTarget(r *http.Request, id string) (storage.CloudAccount, string, error) {
	acc, err := s.activeAuthedAccount()
	if err != nil {
		return acc, "", err
	}
	if err := validatePathSegment(id); err != nil {
		return acc, "", err
	}
	if expected := r.Header.Get(WorkspaceHeader); expected != "" && expected != acc.ID {
		return acc, "", ErrWorkspaceChanged
	}
	target, err := proxyURL(acc.BaseURL, r.URL)
	return acc, target, err
}

func (s *Service) OpenRunFile(r *http.Request) (*http.Response, error) {
	acc, target, err := s.fileTarget(r, r.PathValue("run_id"))
	if err != nil {
		return nil, err
	}
	return s.clientFor(acc.ID).openRunFile(r.Context(), acc, target, r.Header)
}

func (s *Service) OpenProjectFile(r *http.Request) (*http.Response, error) {
	acc, target, err := s.fileTarget(r, r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	client := s.clientFor(acc.ID)
	send := func(token string) (*http.Response, error) {
		req, err := newProxyRequest(r, target, token, r.Body)
		if err != nil {
			return nil, err
		}
		req.ContentLength = r.ContentLength
		return client.stream.Do(req)
	}
	if r.Method != http.MethodPut {
		return client.withSession(r.Context(), acc.Token, send)
	}
	resp, err := send(acc.Token)
	if err == nil && resp.StatusCode == http.StatusUnauthorized {
		// Refresh for the next request. The streamed upload cannot be replayed.
		_, _ = s.RefreshAccountToken(r.Context(), acc.ID, acc.Token)
	}
	return resp, err
}

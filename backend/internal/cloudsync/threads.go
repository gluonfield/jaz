package cloudsync

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func (s *Service) ListSessions(ctx context.Context, archived bool) ([]storage.Session, error) {
	acc, _, ok := s.activeAccountWithGen()
	if !ok {
		return nil, nil
	}
	threads, err := s.store.ListCloudThreads(ctx, acc.ID, archived)
	if err != nil {
		return nil, err
	}
	out := make([]storage.Session, 0, len(threads))
	for _, th := range threads {
		out = append(out, th.ToSession())
	}
	return out, nil
}

func (s *Service) GetSession(ctx context.Context, id string) (storage.Session, bool, error) {
	if err := validatePathSegment(id); err != nil {
		return storage.Session{}, false, nil
	}
	acc, gen, connected := s.activeAccountWithGen()
	if !connected {
		return storage.Session{}, false, nil
	}
	th, ok, err := s.store.GetCloudThread(ctx, acc.ID, id)
	if err != nil {
		return storage.Session{}, false, err
	}
	if ok {
		return th.ToSession(), th.SourceType != storage.SourceRetiredNativeMCP, nil
	}
	if acc.Token == "" {
		return storage.Session{}, false, nil
	}
	remote, err := s.clientFor(acc.ID).getThread(ctx, acc.BaseURL, acc.Token, id)
	if err != nil || remote.SourceType == storage.SourceRetiredNativeMCP {
		return storage.Session{}, false, nil
	}
	remote.AccountID = acc.ID
	if s.isGeneration(gen) {
		_ = s.store.UpsertCloudThread(ctx, acc.ID, remote)
	}
	return remote.ToSession(), true, nil
}

func (s *Service) CreateThread(ctx context.Context, req CreateThreadRequest) (storage.Session, error) {
	session, _, _, err := s.createThread(ctx, req.WorkspaceID, req.ExecutorTarget, req)
	return session, err
}

func (s *Service) CreateCanonicalThread(ctx context.Context, workspaceID, executorTarget string, body json.RawMessage) (json.RawMessage, int, error) {
	_, raw, status, err := s.createThread(ctx, workspaceID, executorTarget, body)
	return raw, status, err
}

func (s *Service) createThread(ctx context.Context, workspaceID, executorTarget string, body any) (storage.Session, json.RawMessage, int, error) {
	acc, gen, ok := s.activeAccountWithGen()
	if workspaceID != "" && workspaceID != acc.ID {
		return storage.Session{}, nil, 0, ErrWorkspaceChanged
	}
	if !ok || acc.Token == "" {
		return storage.Session{}, nil, 0, ErrNotConnected
	}
	created, raw, status, err := s.clientFor(acc.ID).createThread(ctx, acc.BaseURL, acc.Token, executorTarget, body)
	if !s.isGeneration(gen) {
		return storage.Session{}, nil, 0, ErrWorkspaceChanged
	}
	if err != nil {
		return storage.Session{}, nil, status, err
	}
	created.AccountID = acc.ID
	if err := s.store.UpsertCloudThread(ctx, acc.ID, created); err != nil {
		return storage.Session{}, nil, status, err
	}
	return created.ToSession(), raw, status, nil
}

func (s *Service) CreateTurn(ctx context.Context, workspace, threadID string, body json.RawMessage) (json.RawMessage, int, error) {
	if err := validatePathSegment(threadID); err != nil {
		return nil, 0, err
	}
	acc, gen, ok := s.activeAccountWithGen()
	if !ok || acc.Token == "" {
		return nil, 0, ErrNotConnected
	}
	if acc.ID != workspace {
		return nil, 0, ErrWorkspaceChanged
	}
	raw, code, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodPost, acc.BaseURL, "/v1/threads/"+url.PathEscape(threadID)+"/turns", acc.Token, body)
	if err != nil {
		return nil, code, err
	}
	if s.isGeneration(gen) {
		_ = s.store.UpdateCloudThreadStatus(ctx, acc.ID, threadID, storage.StatusRunning, time.Now().UTC())
	}
	return raw, code, nil
}

func (s *Service) CancelThread(ctx context.Context, workspace, threadID string) (json.RawMessage, int, error) {
	if err := validatePathSegment(threadID); err != nil {
		return nil, 0, err
	}
	acc, gen, ok := s.activeAccountWithGen()
	if !ok || acc.Token == "" {
		return nil, 0, ErrNotConnected
	}
	if acc.ID != workspace {
		return nil, 0, ErrWorkspaceChanged
	}
	raw, code, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodPost, acc.BaseURL, "/v1/threads/"+url.PathEscape(threadID)+"/cancel", acc.Token, nil)
	if err != nil {
		return nil, code, err
	}
	if s.isGeneration(gen) {
		_ = s.store.UpdateCloudThreadStatus(ctx, acc.ID, threadID, storage.StatusIdle, time.Now().UTC())
		s.TriggerSync()
	}
	return raw, code, nil
}

func (s *Service) SteerThread(ctx context.Context, workspace, threadID string, payload json.RawMessage) (json.RawMessage, int, error) {
	if err := validatePathSegment(threadID); err != nil {
		return nil, 0, err
	}
	acc, gen, ok := s.activeAccountWithGen()
	if !ok || acc.Token == "" {
		return nil, 0, ErrNotConnected
	}
	if acc.ID != workspace {
		return nil, 0, ErrWorkspaceChanged
	}
	raw, code, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodPost, acc.BaseURL, "/v1/threads/"+url.PathEscape(threadID)+"/steer", acc.Token, payload)
	if err != nil {
		return nil, code, err
	}
	if s.isGeneration(gen) {
		_ = s.store.UpdateCloudThreadStatus(ctx, acc.ID, threadID, storage.StatusRunning, time.Now().UTC())
	}
	return raw, code, nil
}

func (s *Service) UpdateUserState(ctx context.Context, workspace, threadID string, patch storage.CloudThreadUserStatePatch) (storage.Session, json.RawMessage, error) {
	if err := validatePathSegment(threadID); err != nil {
		return storage.Session{}, nil, err
	}
	acc, gen, ok := s.activeAccountWithGen()
	if !ok || acc.Token == "" {
		return storage.Session{}, nil, ErrNotConnected
	}
	if acc.ID != workspace {
		return storage.Session{}, nil, ErrWorkspaceChanged
	}
	payload := map[string]any{}
	if patch.Pinned != nil {
		payload["pinned"] = *patch.Pinned
	}
	if patch.Archived != nil {
		payload["archived"] = *patch.Archived
	}
	if patch.PersonalSourcesEnabled != nil {
		payload["personal_sources_enabled"] = *patch.PersonalSourcesEnabled
	}
	if patch.LastReadSeq != nil {
		payload["last_read_seq"] = *patch.LastReadSeq
	} else if patch.Unread != nil && !*patch.Unread {
		if cur, found, err := s.store.GetCloudThread(ctx, acc.ID, threadID); err == nil && found && cur.LastSeq > 0 {
			payload["last_read_seq"] = cur.LastSeq
		}
	}
	raw, _, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodPut, acc.BaseURL, "/v1/threads/"+url.PathEscape(threadID)+"/user-state", acc.Token, payload)
	if err != nil {
		return storage.Session{}, nil, err
	}
	if !s.isGeneration(gen) {
		return storage.Session{}, raw, nil
	}
	updated, err := s.store.UpdateCloudThreadUserState(ctx, acc.ID, threadID, patch)
	if err != nil {
		return storage.Session{}, raw, nil
	}
	return updated.ToSession(), raw, nil
}

func (s *Service) UpdateThread(ctx context.Context, workspace, threadID string, body json.RawMessage) (json.RawMessage, int, error) {
	if err := validatePathSegment(threadID); err != nil {
		return nil, 0, err
	}
	acc, gen, ok := s.activeAccountWithGen()
	if !ok || acc.Token == "" {
		return nil, 0, ErrNotConnected
	}
	if acc.ID != workspace {
		return nil, 0, ErrWorkspaceChanged
	}
	raw, status, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodPatch, acc.BaseURL, "/v1/threads/"+url.PathEscape(threadID), acc.Token, body)
	if err != nil {
		return nil, status, err
	}
	var updated storage.CloudThread
	if json.Unmarshal(raw, &updated) == nil && updated.ID != "" && s.isGeneration(gen) {
		updated.AccountID = acc.ID
		_ = s.store.UpsertCloudThread(ctx, acc.ID, updated)
	}
	return raw, status, nil
}

func (s *Service) DeleteThread(ctx context.Context, workspace, threadID string) (json.RawMessage, int, error) {
	if err := validatePathSegment(threadID); err != nil {
		return nil, 0, err
	}
	acc, gen, ok := s.activeAccountWithGen()
	if !ok || acc.Token == "" {
		return nil, 0, ErrNotConnected
	}
	if acc.ID != workspace {
		return nil, 0, ErrWorkspaceChanged
	}
	raw, status, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodDelete, acc.BaseURL, "/v1/threads/"+url.PathEscape(threadID), acc.Token, nil)
	if err != nil {
		return nil, status, err
	}
	if s.isGeneration(gen) {
		_ = s.store.DeleteCloudThread(ctx, acc.ID, threadID)
	}
	return raw, status, nil
}

package cloudsync

import (
	"context"
	"errors"

	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

var errCloudIdentityChanged = errors.New("Cloud credentials identify a different workspace or user")

func matchesAccount(acc storage.CloudAccount, user CloudUser) bool {
	return (acc.OrgID == "" || acc.OrgID == user.OrgID) &&
		(acc.UserID == "" || acc.UserID == user.ID)
}

type workspaceKey struct {
	server string
	orgID  string
}

func (s *Service) loadWorkspaces(ctx context.Context) {
	accounts, err := s.store.ListCloudAccounts(ctx)
	if err != nil {
		s.log.Warn("load cloud accounts failed", "error", err)
		return
	}
	activeID, err := s.store.LoadActiveWorkspaceID(ctx)
	if err != nil {
		s.log.Warn("load active workspace failed", "error", err)
	}

	winners := make(map[workspaceKey]storage.CloudAccount)
	for i, acc := range accounts {
		baseURL, err := normalizeBaseURL(acc.BaseURL)
		if err != nil {
			continue
		}
		acc.BaseURL = baseURL
		accounts[i] = acc
		if acc.OrgID == "" {
			continue
		}
		key := workspaceKey{server: acc.BaseURL, orgID: acc.OrgID}
		prev, found := winners[key]
		if !found || preferWorkspace(acc, prev, activeID) {
			winners[key] = acc
		}
	}
	var removed []string
	for _, acc := range accounts {
		winner := winners[workspaceKey{server: acc.BaseURL, orgID: acc.OrgID}]
		if winner.ID != "" && winner.ID != acc.ID {
			removed = append(removed, acc.ID)
			if acc.ID == activeID {
				s.activeWorkspaceID = winner.ID
			}
			continue
		}
		if acc.ID != "" {
			s.signInLocked(acc)
			if acc.ID == activeID {
				s.activeWorkspaceID = acc.ID
			}
		}
	}
	if len(removed) > 0 {
		if err := s.store.ApplyCloudWorkspaceChange(ctx, storage.CloudWorkspaceChange{ActiveID: s.activeWorkspaceID, RemoveIDs: removed}); err != nil {
			s.log.Warn("persist cloud workspace cleanup failed", "error", err)
		}
	}
}

func preferWorkspace(candidate, current storage.CloudAccount, activeID string) bool {
	if (candidate.Token == "") != (current.Token == "") {
		return candidate.Token != ""
	}
	if candidate.ID == activeID || current.ID == activeID {
		return candidate.ID == activeID
	}
	return candidate.ConnectedAt.After(current.ConnectedAt)
}

func (s *Service) activateAccount(ctx context.Context, gen uint64, acc storage.CloudAccount) (context.Context, error) {
	s.persistMu.Lock()
	defer s.persistMu.Unlock()

	if !s.isGeneration(gen) {
		return nil, ErrWorkspaceChanged
	}
	// Keep local caches scoped to the signed-in user when a workspace changes hands.
	acc.ID = acc.OrgID + ":" + acc.UserID + "@" + acc.BaseURL
	var replaced []string
	s.mu.RLock()
	for _, existing := range s.accounts {
		if existing.BaseURL != acc.BaseURL || existing.OrgID != acc.OrgID {
			continue
		}
		if existing.UserID == acc.UserID {
			acc.ID = existing.ID
		} else {
			replaced = append(replaced, existing.ID)
		}
	}
	s.mu.RUnlock()
	if err := s.store.ApplyCloudWorkspaceChange(ctx, storage.CloudWorkspaceChange{ActiveID: acc.ID, SignIn: &acc, RemoveIDs: replaced}); err != nil {
		return nil, err
	}
	s.mu.Lock()
	for _, id := range replaced {
		s.removeAccountLocked(id)
	}
	s.signInLocked(acc)
	s.selectWorkspaceLocked(acc.ID)
	workspace := s.workspaceCtx
	s.mu.Unlock()
	return workspace, nil
}

type selectionKey struct{}

func (s *Service) WorkspaceRequestContext(ctx context.Context, expected string) (context.Context, context.CancelFunc, error) {
	s.mu.RLock()
	id := s.activeWorkspaceID
	selection := AccountSelection{ID: id, Generation: s.accountGen}
	workspace := s.workspaceCtx
	s.mu.RUnlock()
	if expected != "" && expected != id {
		return nil, nil, ErrWorkspaceChanged
	}
	if id == LocalWorkspaceID {
		return ctx, func() {}, nil
	}
	scoped, cancel := withWorkspaceContext(context.WithValue(ctx, selectionKey{}, selection), workspace)
	return sessioncontext.WithWorkspaceID(scoped, id), cancel, nil
}

func withWorkspaceContext(ctx, workspace context.Context) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(workspace, cancel)
	if workspace.Err() != nil {
		cancel()
	}
	return ctx, func() {
		stop()
		cancel()
	}
}

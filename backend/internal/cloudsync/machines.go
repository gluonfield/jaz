package cloudsync

import (
	"context"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

// Credentials have a separate lifetime from the selected workspace. Cancel
// at replacement, even when a bridge is busy draining a different device.
type accountSession struct {
	storage.CloudAccount
	lifetime context.Context
	cancel   context.CancelFunc
}

func (s *Service) removeAccountLocked(id string) {
	if session, ok := s.accounts[id]; ok {
		session.cancel()
		delete(s.accounts, id)
	}
}

func (s *Service) signInLocked(acc storage.CloudAccount) {
	s.removeAccountLocked(acc.ID)
	ctx, cancel := context.WithCancel(context.Background())
	s.accounts[acc.ID] = accountSession{CloudAccount: acc, lifetime: ctx, cancel: cancel}
}

func (s *Service) updateAccountLocked(acc storage.CloudAccount) {
	session := s.accounts[acc.ID]
	session.CloudAccount = acc
	s.accounts[acc.ID] = session
}

func (s *Service) SetOnCredentialsChanged(fn func()) {
	s.mu.Lock()
	s.onCredentialsChanged = fn
	s.mu.Unlock()
}

func (s *Service) notifyCredentialsChanged() {
	s.mu.RLock()
	fn := s.onCredentialsChanged
	s.mu.RUnlock()
	if fn != nil {
		fn()
	}
}

type MachineAccount struct {
	ID, BaseURL, OrgID, UserID, Token string
	lifetime                          context.Context
}

func (a accountSession) machineAccount() (MachineAccount, bool) {
	if a.ID == "" || a.ID == LocalWorkspaceID || a.Token == "" || a.UserID == "" || a.OrgID == "" || a.BaseURL == "" {
		return MachineAccount{}, false
	}
	return MachineAccount{ID: a.ID, BaseURL: a.BaseURL, OrgID: a.OrgID, UserID: a.UserID, Token: a.Token, lifetime: a.lifetime}, true
}

func (s *Service) MachineAccount(workspace string) (MachineAccount, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.accounts[workspace].machineAccount()
}

func (s *Service) MachineAccounts() []MachineAccount {
	s.mu.RLock()
	defer s.mu.RUnlock()
	accounts := make([]MachineAccount, 0, len(s.accounts))
	for _, session := range s.accounts {
		if acc, ok := session.machineAccount(); ok {
			accounts = append(accounts, acc)
		}
	}
	return accounts
}

// An inactive restored account can dial before its first workspace sync.
// Verify the exact bearer before disclosing the device or any grants.
func (s *Service) VerifyMachineAccount(ctx context.Context, acc MachineAccount) error {
	user, err := s.client.getMe(ctx, acc.BaseURL, acc.Token)
	if isUpstreamUnauthorized(err) || acc.Revoked() {
		return ErrNotConnected
	}
	if err != nil {
		return err
	}
	if user.ID != acc.UserID || user.OrgID != acc.OrgID {
		return errCloudIdentityChanged
	}
	return nil
}

func (a MachineAccount) Context(ctx context.Context) (context.Context, context.CancelFunc) {
	return withWorkspaceContext(ctx, a.lifetime)
}

func (a MachineAccount) Revoked() bool {
	return a.lifetime.Err() != nil
}

// Serialize the final settings write with switching, replacement and logout.
// File checks and connection teardown must stay outside persistMu.
func (s *Service) PersistMachineEdit(ctx context.Context, acc MachineAccount, save func() error) error {
	s.persistMu.Lock()
	defer s.persistMu.Unlock()
	if selection, ok := ctx.Value(selectionKey{}).(AccountSelection); ok && (selection.ID != acc.ID || !s.isGeneration(selection.Generation)) {
		return ErrWorkspaceChanged
	}
	if acc.Revoked() {
		return ErrWorkspaceChanged
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return save()
}

package cloudsync

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/coordinator"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

const (
	defaultSyncInterval = 30 * time.Second
)

type cachedEndpoint struct {
	raw json.RawMessage
	at  time.Time
}

type Service struct {
	store  storage.CloudMirrorStore
	client *cloudClient
	log    *log.Logger

	mu                   sync.RWMutex
	accounts             map[string]storage.CloudAccount
	activeWorkspaceID    string
	accountGen           uint64
	workspaceCtx         context.Context
	cancelWorkspace      context.CancelFunc
	endpointCache        map[string]cachedEndpoint
	onAccountChanged     []func(context.Context)
	onCredentialsChanged func()

	syncGate chan struct{}
	wake     chan struct{}

	// persistMu serializes local writes and is never held across network I/O.
	persistMu      sync.Mutex
	refreshMu      sync.Mutex
	refreshFlights map[refreshKey]*refreshFlight
}

func New(store storage.CloudMirrorStore, logger *log.Logger) *Service {
	if logger == nil {
		logger = log.Default()
	}
	s := &Service{
		store:             store,
		client:            newCloudClient(),
		log:               logger.WithPrefix("cloudsync"),
		accounts:          map[string]storage.CloudAccount{},
		activeWorkspaceID: LocalWorkspaceID,
		endpointCache:     map[string]cachedEndpoint{},
		syncGate:          make(chan struct{}, 1),
		wake:              make(chan struct{}, 1),
		refreshFlights:    map[refreshKey]*refreshFlight{},
	}
	s.loadWorkspaces(context.Background())
	s.workspaceCtx, s.cancelWorkspace = context.WithCancel(context.Background())
	return s
}

func sanitizeOIDCLoginURL(baseURL, raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.HasPrefix(trimmed, "//") || strings.ContainsAny(trimmed, "\\\r\n\x00") {
		return ""
	}
	base, err := url.Parse(baseURL)
	if err != nil || base.Scheme == "" || base.Host == "" {
		return ""
	}
	resolved, err := base.Parse(trimmed)
	if err != nil || resolved.Scheme != base.Scheme || canonicalHostPort(resolved) != canonicalHostPort(base) {
		return ""
	}
	return trimmed
}

func (s *Service) AddOnAccountChanged(fn func(context.Context)) {
	if fn == nil {
		return
	}
	s.mu.Lock()
	s.onAccountChanged = append(s.onAccountChanged, fn)
	s.mu.Unlock()
}

func (s *Service) notifyAccountChanged(ctx context.Context) {
	s.mu.RLock()
	listeners := slices.Clone(s.onAccountChanged)
	s.mu.RUnlock()
	detached := context.WithoutCancel(ctx)
	for _, fn := range listeners {
		go fn(detached)
	}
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
	BaseURL, OrgID, UserID, Token string
}

func (s *Service) MachineAccounts() map[string]MachineAccount {
	s.mu.RLock()
	defer s.mu.RUnlock()
	accounts := make(map[string]MachineAccount, len(s.accounts))
	for id, acc := range s.accounts {
		if acc.Token != "" && acc.UserID != "" && acc.OrgID != "" && acc.BaseURL != "" {
			accounts[id] = MachineAccount{BaseURL: acc.BaseURL, OrgID: acc.OrgID, UserID: acc.UserID, Token: acc.Token}
		}
	}
	return accounts
}

func (s *Service) ActiveWorkspaceID() string {
	s.mu.RLock()
	id := s.activeWorkspaceID
	s.mu.RUnlock()
	if id == "" {
		return LocalWorkspaceID
	}
	return id
}

func (s *Service) CloudAuth(ctx context.Context) (string, string, bool) {
	acc, _, ok := s.activeAccountWithGen()
	if !ok || acc.BaseURL == "" || acc.Token == "" {
		return "", "", false
	}
	return acc.BaseURL, acc.Token, true
}

func (s *Service) CloudScope(ctx context.Context) *coordinator.CloudScope {
	acc, _, ok := s.accountForContext(ctx)
	if !ok || acc.OrgID == "" || acc.UserID == "" {
		return nil
	}
	return &coordinator.CloudScope{OrgID: acc.OrgID, UserID: acc.UserID}
}

func (s *Service) activeAccountWithGen() (storage.CloudAccount, uint64, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	gen := s.accountGen
	if s.activeWorkspaceID == "" || s.activeWorkspaceID == LocalWorkspaceID {
		return storage.CloudAccount{}, gen, false
	}
	acc, ok := s.accounts[s.activeWorkspaceID]
	return acc, gen, ok
}

func (s *Service) accountForContext(ctx context.Context) (storage.CloudAccount, uint64, bool) {
	ws := sessioncontext.WorkspaceID(ctx)
	if ws == "" {
		return s.activeAccountWithGen()
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	acc, ok := s.accounts[ws]
	return acc, s.accountGen, ok && ws != LocalWorkspaceID
}

func (s *Service) currentGeneration() uint64 {
	s.mu.RLock()
	gen := s.accountGen
	s.mu.RUnlock()
	return gen
}

func (s *Service) isGeneration(gen uint64) bool {
	return s.currentGeneration() == gen
}

func (s *Service) selectWorkspaceLocked(id string) {
	s.cancelWorkspace()
	s.workspaceCtx, s.cancelWorkspace = context.WithCancel(context.Background())
	s.accountGen++
	s.activeWorkspaceID = id
	clear(s.endpointCache)
}

func (s *Service) workspaceSummariesLocked() []WorkspaceSummary {
	out := make([]WorkspaceSummary, 0, len(s.accounts))
	for _, acc := range s.accounts {
		out = append(out, WorkspaceSummary{
			ID:           acc.ID,
			URL:          acc.BaseURL,
			OrgID:        acc.OrgID,
			OrgName:      acc.OrgName,
			Email:        acc.Email,
			DisplayName:  acc.DisplayName,
			Role:         acc.Role,
			OIDCLoginURL: acc.OIDCLoginURL,
			Capabilities: acc.CapabilitiesJSON,
			ConnectedAt:  acc.ConnectedAt,
			LastSyncAt:   acc.LastSyncAt,
			LastError:    acc.LastError,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].ConnectedAt.Equal(out[j].ConnectedAt) {
			return out[i].ConnectedAt.Before(out[j].ConnectedAt)
		}
		return out[i].ID < out[j].ID
	})
	return out
}

func (s *Service) Status(_ context.Context) Status {
	s.mu.RLock()
	defer s.mu.RUnlock()
	workspaces := s.workspaceSummariesLocked()
	activeID := s.activeWorkspaceID
	if activeID == "" {
		activeID = LocalWorkspaceID
	}
	if activeID == LocalWorkspaceID {
		return Status{
			ActiveWorkspaceID: LocalWorkspaceID,
			Connected:         false,
			Status:            "disconnected",
			Workspaces:        workspaces,
		}
	}
	acc, ok := s.accounts[activeID]
	if !ok {
		return Status{
			ActiveWorkspaceID: LocalWorkspaceID,
			Connected:         false,
			Status:            "disconnected",
			Workspaces:        workspaces,
		}
	}
	connected := acc.Token != ""
	st := "disconnected"
	if connected {
		st = "connected"
	}
	return Status{
		ActiveWorkspaceID: acc.ID,
		Connected:         connected,
		Status:            st,
		URL:               acc.BaseURL,
		User: &CloudUser{
			ID:          acc.UserID,
			UserID:      acc.UserID,
			OrgID:       acc.OrgID,
			OrgName:     acc.OrgName,
			Email:       acc.Email,
			DisplayName: acc.DisplayName,
			Role:        acc.Role,
		},
		OIDCLoginURL: acc.OIDCLoginURL,
		Capabilities: acc.CapabilitiesJSON,
		ConnectedAt:  acc.ConnectedAt,
		LastSyncAt:   acc.LastSyncAt,
		LastError:    acc.LastError,
		Workspaces:   workspaces,
	}
}

func (s *Service) Connect(ctx context.Context, req ConnectRequest) (Status, error) {
	gen := s.currentGeneration()
	baseURL, err := normalizeBaseURL(req.URL)
	if err != nil {
		return Status{}, err
	}
	code := strings.TrimSpace(req.Code)
	token := strings.TrimSpace(req.Token)
	refreshToken := strings.TrimSpace(req.RefreshToken)
	if code == "" && token == "" {
		return Status{}, errors.New("code or token is required")
	}

	disc, discErr := s.client.discover(ctx, baseURL)
	oidcLoginURL := "/v1/auth/login"
	caps := json.RawMessage(`{}`)
	if discErr == nil {
		if safe := sanitizeOIDCLoginURL(baseURL, disc.OIDCLoginURL); safe != "" {
			oidcLoginURL = safe
		}
		if len(disc.Capabilities) > 0 {
			caps = disc.Capabilities
		}
	}

	var user CloudUser
	if code != "" {
		exch, err := s.client.exchangeOIDC(ctx, baseURL, code, strings.TrimSpace(req.CodeVerifier))
		if err != nil {
			return Status{}, err
		}
		token = exch.Token
		refreshToken = strings.TrimSpace(exch.RefreshToken)
		user = exch.User.toUser()
	}
	me, err := s.client.getMe(ctx, baseURL, token)
	if err != nil {
		return Status{}, err
	}
	if me.ID != "" {
		user = me
	}
	if user.ID == "" || user.OrgID == "" {
		return Status{}, errors.New("cloud server returned an incomplete user profile")
	}

	acc := storage.CloudAccount{
		BaseURL:          baseURL,
		Token:            token,
		RefreshToken:     refreshToken,
		OIDCLoginURL:     oidcLoginURL,
		UserID:           user.ID,
		OrgID:            user.OrgID,
		OrgName:          user.OrgName,
		Email:            user.Email,
		DisplayName:      user.DisplayName,
		Role:             user.Role,
		CapabilitiesJSON: caps,
		ConnectedAt:      time.Now().UTC(),
	}
	workspace, err := s.activateAccount(ctx, gen, acc)
	if err != nil {
		return Status{}, err
	}

	s.notifyCredentialsChanged()
	attached, detach := withWorkspaceContext(ctx, workspace)
	defer detach()
	syncCtx, cancel := context.WithTimeout(attached, 10*time.Second)
	defer cancel()
	_, _ = s.SyncNow(syncCtx)
	s.notifyAccountChanged(ctx)
	return s.Status(ctx), nil
}

func (s *Service) SwitchWorkspace(ctx context.Context, workspaceID string) (Status, error) {
	target := strings.TrimSpace(workspaceID)
	if target == "" {
		return Status{}, ErrNotFound
	}
	s.persistMu.Lock()
	s.mu.RLock()
	_, exists := s.accounts[target]
	same := target == s.activeWorkspaceID
	s.mu.RUnlock()
	if same {
		status := s.Status(ctx)
		s.persistMu.Unlock()
		return status, nil
	}
	if target != LocalWorkspaceID && !exists {
		s.persistMu.Unlock()
		return Status{}, ErrNotFound
	}
	if err := s.store.ApplyCloudWorkspaceChange(ctx, storage.CloudWorkspaceChange{ActiveID: target}); err != nil {
		s.persistMu.Unlock()
		return Status{}, err
	}
	s.mu.Lock()
	s.selectWorkspaceLocked(target)
	s.mu.Unlock()
	status := s.Status(ctx)
	s.persistMu.Unlock()

	if target != LocalWorkspaceID {
		s.TriggerSync()
	}
	s.notifyAccountChanged(ctx)
	return status, nil
}

func (s *Service) Disconnect(ctx context.Context, workspaceID string) error {
	target := strings.TrimSpace(workspaceID)
	s.persistMu.Lock()
	s.mu.RLock()
	if target == "" {
		target = s.activeWorkspaceID
	}
	prev, existed := s.accounts[target]
	wasActive := s.activeWorkspaceID == target
	s.mu.RUnlock()
	if !existed {
		s.persistMu.Unlock()
		return nil
	}
	activeID := ""
	if wasActive {
		activeID = LocalWorkspaceID
	}
	if err := s.store.ApplyCloudWorkspaceChange(ctx, storage.CloudWorkspaceChange{ActiveID: activeID, RemoveIDs: []string{target}}); err != nil {
		s.persistMu.Unlock()
		return err
	}
	s.mu.Lock()
	delete(s.accounts, target)
	if s.activeWorkspaceID == target {
		s.selectWorkspaceLocked(LocalWorkspaceID)
	}
	s.mu.Unlock()
	s.persistMu.Unlock()

	s.notifyCredentialsChanged()
	if prev.BaseURL != "" && (prev.Token != "" || prev.RefreshToken != "") {
		go func(baseURL, token, refreshToken string) {
			logoutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = s.client.logout(logoutCtx, baseURL, token, refreshToken)
		}(prev.BaseURL, prev.Token, prev.RefreshToken)
	}
	if wasActive {
		s.notifyAccountChanged(ctx)
	}
	return nil
}

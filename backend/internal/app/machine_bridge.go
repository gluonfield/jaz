package app

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acpcredentials"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/machinebridge"
	mcpruntime "github.com/gluonfield/jaz/backend/internal/mcp"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/tools"
)

type MachineBridgeSupervisor struct {
	cloud                  *cloudsync.Service
	store                  *sqlitestore.Store
	log                    *log.Logger
	minBackoff, maxBackoff time.Duration

	mu          sync.Mutex
	base        context.Context
	connections map[string]*machineConnection
}

type machineConnection struct {
	account              cloudsync.MachineAccount
	deviceID, configHash string
	client               *machinebridge.Client
	cancel               context.CancelFunc
	done                 chan struct{}

	mu              sync.Mutex
	connected       bool
	lastConnectedAt *time.Time
	lastError       string
}

func NewMachineBridgeSupervisor(cloud *cloudsync.Service, store *sqlitestore.Store, logger *log.Logger) *MachineBridgeSupervisor {
	if logger == nil {
		logger = log.Default()
	}
	return &MachineBridgeSupervisor{
		cloud: cloud, store: store, log: logger.WithPrefix("machinebridge"),
		connections: make(map[string]*machineConnection),
	}
}

func (s *MachineBridgeSupervisor) Start(ctx context.Context) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.base = ctx
	s.cloud.SetOnCredentialsChanged(func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.reconcileLocked()
	})
	s.reconcileLocked()
}

func (s *MachineBridgeSupervisor) Stop(ctx context.Context) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cloud.SetOnCredentialsChanged(nil)
	s.base = nil
	for _, c := range s.connections {
		c.cancel()
	}
	for _, c := range s.connections {
		select {
		case <-c.done:
		case <-ctx.Done():
		}
	}
	clear(s.connections)
}

func (s *MachineBridgeSupervisor) reconcileLocked() {
	if s.base == nil || s.base.Err() != nil {
		return
	}
	for workspace, c := range s.connections {
		if c.account.Revoked() {
			s.disconnect(workspace)
		}
	}
	for _, acc := range s.cloud.MachineAccounts() {
		pair, err := s.loadPairing(acc)
		if err != nil {
			s.disconnect(acc.ID)
			s.log.Warn("load machine pairing failed", "error", err)
			continue
		}
		s.connect(acc, pair)
	}
}

func (s *MachineBridgeSupervisor) disconnect(workspace string) {
	if c := s.connections[workspace]; c != nil {
		delete(s.connections, workspace)
		c.cancel()
		// Cloud rejects a second socket until the previous device connection closes.
		<-c.done
	}
}

func (s *MachineBridgeSupervisor) connect(acc cloudsync.MachineAccount, pair machinePairing) {
	workspace := acc.ID
	cfg := pair.Config
	if !cfg.Enabled {
		s.disconnect(workspace)
		return
	}
	cfg.Grants, _ = cfg.AvailableGrants()
	hash := cfg.Hash()
	if old := s.connections[workspace]; old != nil && old.client != nil && old.account == acc && old.deviceID == pair.DeviceID && old.configHash == hash {
		return
	}
	s.disconnect(workspace)
	if acc.Revoked() {
		return
	}
	ctx, cancel := acc.Context(sessioncontext.WithWorkspaceID(s.base, workspace))
	c := &machineConnection{account: acc, deviceID: pair.DeviceID, configHash: hash, cancel: cancel, done: make(chan struct{})}
	s.connections[workspace] = c
	mcp := mcpruntime.NewManager(s.store, s.store, tools.NewRegistry(), s.log)
	client, err := machinebridge.NewClient(machinebridge.ClientConfig{
		CloudURL: acc.BaseURL, Token: acc.Token, DeviceID: pair.DeviceID,
		DisplayName: cfg.DisplayName,
		Capabilities: machinebridge.Capabilities{
			ACPProfiles: true,
			FileStaging: true,
			LocalExec:   cfg.AllowExec,
			LocalMCPs:   cfg.LocalMCPs,
		},
		CallMCP: func(ctx context.Context, serverID, tool string, args json.RawMessage) (any, error) {
			return mcp.CallDeviceTool(ctx, serverID, tool, args)
		},
		FolderGrants:           cfg.Grants,
		AllowLoopbackTransfers: cloudsync.IsLoopbackURL(acc.BaseURL),
		MinBackoff:             s.minBackoff,
		MaxBackoff:             s.maxBackoff,
		CheckIdentity: func(ctx context.Context) error {
			return s.cloud.VerifyMachineAccount(ctx, acc)
		},
		OnConnect: func(machinebridge.Capabilities) {
			now := time.Now().UTC()
			c.mu.Lock()
			c.connected = true
			c.lastConnectedAt = &now
			c.lastError = ""
			c.mu.Unlock()
		},
		OnDisconnect: func(err error) {
			c.mu.Lock()
			c.connected = false
			if err != nil {
				c.lastError = err.Error()
			}
			c.mu.Unlock()
			if errors.Is(err, machinebridge.ErrUnauthorized) || errors.Is(err, cloudsync.ErrNotConnected) {
				// Rotation replaces this connection and waits for its loop to exit.
				go s.cloud.RefreshAccountToken(ctx, workspace, acc.Token)
			}
		},
	})
	if err != nil {
		c.lastError = err.Error()
		cancel()
		mcp.Close()
		close(c.done)
		return
	}
	c.client = client
	go func() {
		defer close(c.done)
		defer cancel()
		defer mcp.Close()
		_ = client.Run(ctx)
	}()
}

func (s *MachineBridgeSupervisor) connection(workspace string) *machineConnection {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.connections[workspace]
	if c == nil || s.base.Err() != nil || c.account.Revoked() {
		return nil
	}
	return c
}

func (s *MachineBridgeSupervisor) ResolveACPProfile(ctx context.Context, workspace, profileID string, rejectedVersion int64) (acpcredentials.Profile, error) {
	session := sessioncontext.WorkspaceID(ctx)
	if workspace == "" || session != "" && workspace != session {
		return acpcredentials.Profile{}, cloudsync.ErrWorkspaceChanged
	}
	c := s.connection(workspace)
	if c == nil || c.client == nil {
		return acpcredentials.Profile{}, machinebridge.ErrDeviceOffline
	}
	profile, err := c.client.ResolveACPProfile(ctx, profileID, rejectedVersion)
	if s.connection(workspace) != c {
		return acpcredentials.Profile{}, cloudsync.ErrWorkspaceChanged
	}
	return profile, err
}

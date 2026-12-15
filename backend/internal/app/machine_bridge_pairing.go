package app

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/machinebridge"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type machinePairing struct {
	DeviceID string                    `json:"device_id"`
	Config   machinebridge.ShareConfig `json:"config"`
}

// Legacy global settings have no owner. Only an explicit account pairing grants access.
func pairingKey(acc cloudsync.MachineAccount) string {
	identity, _ := json.Marshal([3]string{acc.BaseURL, acc.OrgID, acc.UserID})
	hash := sha256.Sum256(identity)
	return hex.EncodeToString(hash[:])
}

func (s *MachineBridgeSupervisor) savePairing(acc cloudsync.MachineAccount, pair machinePairing) error {
	data, err := json.Marshal(pair)
	if err != nil {
		return err
	}
	_, err = s.store.SaveSetting("machinebridge", pairingKey(acc), data)
	return err
}

func (s *MachineBridgeSupervisor) loadPairing(acc cloudsync.MachineAccount) (machinePairing, error) {
	setting, err := s.store.LoadSetting("machinebridge", pairingKey(acc))
	if errors.Is(err, storage.ErrSettingNotFound) {
		return machinePairing{}, nil
	}
	if err != nil {
		return machinePairing{}, err
	}
	var pair machinePairing
	if err := json.Unmarshal(setting.Value, &pair); err != nil || pair.DeviceID == "" {
		return machinePairing{}, errors.New("invalid machine pairing")
	}
	return pair, nil
}

func (s *MachineBridgeSupervisor) Status(workspace string) (machinebridge.BridgeStatus, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	acc, ok := s.cloud.MachineAccounts()[workspace]
	if !ok {
		return machinebridge.BridgeStatus{}, cloudsync.ErrNotConnected
	}
	return s.statusLocked(workspace, acc)
}

func (s *MachineBridgeSupervisor) statusLocked(workspace string, acc cloudsync.MachineAccount) (machinebridge.BridgeStatus, error) {
	pair, err := s.loadPairing(acc)
	if err != nil {
		return machinebridge.BridgeStatus{}, err
	}
	if pair.DeviceID == "" {
		var raw [16]byte
		rand.Read(raw[:])
		pair.DeviceID = "jaz-" + hex.EncodeToString(raw[:])
		pair.Config = machinebridge.ShareConfig{DisplayName: machinebridge.DefaultDisplayName(pair.DeviceID), Grants: []machinebridge.FolderGrant{}}
		if err := s.savePairing(acc, pair); err != nil {
			return machinebridge.BridgeStatus{}, err
		}
	}
	status := machinebridge.BridgeStatus{DeviceID: pair.DeviceID, CloudURL: acc.BaseURL, Config: pair.Config}
	_, status.MissingFolders = pair.Config.AvailableGrants()
	if c := s.connections[workspace]; c != nil && c.account == acc {
		c.mu.Lock()
		status.Connected = c.connected
		status.LastConnectedAt = c.lastConnectedAt
		status.LastError = c.lastError
		c.mu.Unlock()
	}
	return status, nil
}

func (s *MachineBridgeSupervisor) UpdateConfig(ctx context.Context, workspace string, cfg machinebridge.ShareConfig) (machinebridge.BridgeStatus, error) {
	return s.EditConfig(ctx, workspace, func(current *machinebridge.ShareConfig) error {
		*current = cfg
		return nil
	})
}

func (s *MachineBridgeSupervisor) EditConfig(ctx context.Context, workspace string, edit func(*machinebridge.ShareConfig) error) (machinebridge.BridgeStatus, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	acc, ok := s.cloud.MachineAccounts()[workspace]
	if !ok {
		return machinebridge.BridgeStatus{}, cloudsync.ErrNotConnected
	}
	status, err := s.statusLocked(workspace, acc)
	if err != nil {
		return machinebridge.BridgeStatus{}, err
	}
	cfg := status.Config.Clone()
	if err := edit(&cfg); err != nil {
		return machinebridge.BridgeStatus{}, err
	}
	if cfg.Hash() != status.Config.Hash() {
		normalized, err := machinebridge.NormalizeShareConfig(cfg, status.DeviceID, status.Config.Grants)
		if err != nil {
			return machinebridge.BridgeStatus{}, err
		}
		if err := ctx.Err(); err != nil {
			return machinebridge.BridgeStatus{}, err
		}
		if acc != s.cloud.MachineAccounts()[workspace] {
			return machinebridge.BridgeStatus{}, cloudsync.ErrWorkspaceChanged
		}
		cfg = normalized
		if err := s.savePairing(acc, machinePairing{DeviceID: status.DeviceID, Config: cfg}); err != nil {
			return machinebridge.BridgeStatus{}, err
		}
	}
	// Recheck even unchanged paths because a folder may have moved or returned.
	if s.base != nil && s.base.Err() == nil {
		s.connect(workspace, acc, machinePairing{DeviceID: status.DeviceID, Config: cfg})
	}
	if acc != s.cloud.MachineAccounts()[workspace] {
		return machinebridge.BridgeStatus{}, cloudsync.ErrWorkspaceChanged
	}
	return s.statusLocked(workspace, acc)
}

func (s *MachineBridgeSupervisor) ProjectFolders(ctx context.Context, workspace, spaceID string) ([]storage.ProjectLocalFolder, error) {
	status, err := s.Status(workspace)
	if err != nil {
		return nil, err
	}
	folders, err := s.cloud.SpaceLocalFolders(ctx, workspace, spaceID)
	if err != nil {
		return nil, err
	}
	if current, err := s.Status(workspace); err != nil || current.DeviceID != status.DeviceID {
		return nil, cloudsync.ErrWorkspaceChanged
	}
	return slices.DeleteFunc(folders, func(f storage.ProjectLocalFolder) bool { return f.DeviceID != status.DeviceID }), nil
}

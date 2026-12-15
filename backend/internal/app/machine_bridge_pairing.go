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

func (s *MachineBridgeSupervisor) savePairing(ctx context.Context, acc cloudsync.MachineAccount, pair machinePairing) error {
	data, err := json.Marshal(pair)
	if err != nil {
		return err
	}
	return s.cloud.PersistMachineEdit(ctx, acc, func() error {
		_, err := s.store.SaveSetting("machinebridge", pairingKey(acc), data)
		return err
	})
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

func (s *MachineBridgeSupervisor) resolvePairing(ctx context.Context, workspace string) (cloudsync.MachineAccount, machinePairing, error) {
	acc, ok := s.cloud.MachineAccount(workspace)
	if !ok {
		return acc, machinePairing{}, cloudsync.ErrNotConnected
	}
	pair, err := s.loadPairing(acc)
	if err == nil && pair.DeviceID == "" {
		var raw [16]byte
		rand.Read(raw[:])
		pair.DeviceID = "jaz-" + hex.EncodeToString(raw[:])
		pair.Config = machinebridge.ShareConfig{DisplayName: machinebridge.DefaultDisplayName(pair.DeviceID), Grants: []machinebridge.FolderGrant{}}
		err = s.savePairing(ctx, acc, pair)
	}
	return acc, pair, err
}

func (s *MachineBridgeSupervisor) Status(workspace string) (machinebridge.BridgeStatus, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	acc, pair, err := s.resolvePairing(context.Background(), workspace)
	if err != nil {
		return machinebridge.BridgeStatus{}, err
	}
	return s.statusLocked(acc, pair)
}

func (s *MachineBridgeSupervisor) statusLocked(acc cloudsync.MachineAccount, pair machinePairing) (machinebridge.BridgeStatus, error) {
	status := machinebridge.BridgeStatus{DeviceID: pair.DeviceID, CloudURL: acc.BaseURL, Config: pair.Config}
	_, status.MissingFolders = pair.Config.AvailableGrants()
	if c := s.connections[acc.ID]; c != nil && c.account == acc {
		c.mu.Lock()
		status.Connected = c.connected
		status.LastConnectedAt = c.lastConnectedAt
		status.LastError = c.lastError
		c.mu.Unlock()
	}
	if acc.Revoked() {
		return machinebridge.BridgeStatus{}, cloudsync.ErrWorkspaceChanged
	}
	return status, nil
}

func (s *MachineBridgeSupervisor) EditConfig(ctx context.Context, workspace string, edit func(*machinebridge.ShareConfig) error) (machinebridge.BridgeStatus, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	acc, pair, err := s.resolvePairing(ctx, workspace)
	if err != nil {
		return machinebridge.BridgeStatus{}, err
	}
	cfg := pair.Config.Clone()
	if err := edit(&cfg); err != nil {
		return machinebridge.BridgeStatus{}, err
	}
	if cfg.Hash() != pair.Config.Hash() {
		pair.Config, err = machinebridge.NormalizeShareConfig(cfg, pair.DeviceID, pair.Config.Grants)
		if err != nil {
			return machinebridge.BridgeStatus{}, err
		}
		if err := s.savePairing(ctx, acc, pair); err != nil {
			return machinebridge.BridgeStatus{}, err
		}
	}
	// Recheck even unchanged paths because a folder may have moved or returned.
	if s.base != nil && s.base.Err() == nil {
		s.connect(acc, pair)
	}
	return s.statusLocked(acc, pair)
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

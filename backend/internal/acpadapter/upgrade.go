package acpadapter

import (
	"errors"
	"os"
	"path/filepath"
)

func (m *Manager) QueueUpgrade(name string) (bool, error) {
	spec, err := m.resolveSpec(name)
	if err != nil || m.installed(spec) {
		return false, nil
	}
	root := m.adapterRoot(name)
	versions, err := os.ReadDir(root)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	for _, version := range versions {
		if !version.IsDir() || version.Name() == spec.Version {
			continue
		}
		// The installer only publishes this platform directory after extraction and verification.
		if info, err := os.Stat(filepath.Join(root, version.Name(), spec.Platform)); err == nil && info.IsDir() {
			m.mu.Lock()
			defer m.mu.Unlock()
			if _, ok := m.status[name]; ok {
				return false, nil
			}
			m.status[name] = activeStatus(spec, StageQueued)
			return true, nil
		}
	}
	return false, nil
}

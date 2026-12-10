package acpadapter

import (
	"context"
	"errors"
	"os"
	"path/filepath"
)

func (m *Manager) UpgradeInstalled(ctx context.Context, name string) error {
	spec, err := m.resolveSpec(name)
	if err != nil || m.installed(spec) {
		return nil
	}
	root := filepath.Dir(filepath.Dir(spec.Root))
	versions, err := os.ReadDir(root)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, version := range versions {
		if !version.IsDir() || version.Name() == spec.Version {
			continue
		}
		// The installer only publishes this platform directory after extraction and verification.
		if info, err := os.Stat(filepath.Join(root, version.Name(), spec.Platform)); err == nil && info.IsDir() {
			return m.Prepare(ctx, name)
		}
	}
	return nil
}

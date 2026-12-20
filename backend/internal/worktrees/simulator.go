package worktrees

import (
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"runtime"

	"github.com/google/uuid"
)

func simctl(ctx context.Context, args ...string) ([]byte, error) {
	if runtime.GOOS != "darwin" {
		return nil, errors.New("simulator cleanup requires macOS")
	}
	return exec.CommandContext(ctx, "/usr/bin/xcrun", append([]string{"simctl"}, args...)...).Output()
}

func expireSimulators(ctx context.Context, dir string, run func(context.Context, ...string) ([]byte, error)) error {
	raw, err := run(ctx, "--set", dir, "list", "devices", "--json")
	if err != nil {
		return err
	}
	var list struct {
		Devices map[string][]struct{ UDID, State string }
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		return err
	}
	if list.Devices == nil {
		return errors.New("missing simulator inventory")
	}
	for _, devices := range list.Devices {
		for _, d := range devices {
			if err := uuid.Validate(d.UDID); err != nil {
				return err
			}
			if d.State != "Shutdown" {
				if _, err := run(ctx, "--set", dir, "shutdown", d.UDID); err != nil {
					return err
				}
			}
			if _, err := run(ctx, "--set", dir, "delete", d.UDID); err != nil {
				return err
			}
		}
	}
	return nil
}

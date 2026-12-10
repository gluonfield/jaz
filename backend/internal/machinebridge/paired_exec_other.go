//go:build !darwin

package machinebridge

import (
	"fmt"
	"os"
	"os/exec"
)

func pairedExecAvailable() bool {
	return false
}

func (*pairedExecPolicy) commandPreparer() (func(*exec.Cmd, map[string]string) error, error) {
	return nil, fmt.Errorf("%w: paired shell isolation unavailable", ErrUnsupportedCapability)
}

func pairedRename(*os.Root, string, *os.Root, string) error {
	return ErrUnsupportedCapability
}

func waitPairedCommand(cmd *exec.Cmd) error {
	return cmd.Wait()
}

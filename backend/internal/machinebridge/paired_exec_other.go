//go:build !darwin

package machinebridge

import (
	"fmt"
	"github.com/cambridgeadvancedsystems/jaz-harness/executor/execserver"
	"os"
)

func pairedExecAvailable() bool {
	return false
}

func (*pairedExecPolicy) commandPolicy() (*execserver.CommandPolicy, error) {
	return nil, fmt.Errorf("%w: paired shell isolation unavailable", ErrUnsupportedCapability)
}

func pairedRename(*os.Root, string, *os.Root, string) error {
	return ErrUnsupportedCapability
}

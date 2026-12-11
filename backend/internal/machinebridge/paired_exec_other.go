//go:build !darwin && !linux && !windows

package machinebridge

import (
	"context"
	"fmt"

	"github.com/cambridgeadvancedsystems/jaz-harness/executor/execserver"
)

func pairedExecAvailable() bool {
	return false
}

func (*pairedExecPolicy) commandPolicy(context.Context) (*execserver.CommandPolicy, func() error, error) {
	return nil, nil, fmt.Errorf("%w: paired shell isolation unavailable", ErrUnsupportedCapability)
}

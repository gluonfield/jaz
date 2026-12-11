//go:build !darwin && !linux

package machinebridge

import "os"

func pairedRename(*os.Root, string, *os.Root, string) error {
	return ErrUnsupportedCapability
}

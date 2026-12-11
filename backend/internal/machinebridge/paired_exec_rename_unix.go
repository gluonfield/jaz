//go:build darwin || linux

package machinebridge

import (
	"os"

	"golang.org/x/sys/unix"
)

func pairedRename(oldDir *os.Root, oldName string, newDir *os.Root, newName string) error {
	oldFile, err := oldDir.Open(".")
	if err != nil {
		return err
	}
	defer oldFile.Close()
	newFile, err := newDir.Open(".")
	if err != nil {
		return err
	}
	defer newFile.Close()
	return unix.Renameat(int(oldFile.Fd()), oldName, int(newFile.Fd()), newName)
}

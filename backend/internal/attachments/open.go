package attachments

import (
	"io/fs"
	"os"
	"path/filepath"
	"syscall"

	"github.com/gluonfield/jaz/backend/internal/pathsafe"
)

const Directory = ".jaz-attachments"

func OpenSession(workspace, sessionID string) (*os.Root, error) {
	return pathsafe.OpenDir(workspace, Directory, sessionID)
}

// Pin the regular file inspected before opening it, rejecting symlinks and replacements.
func OpenFile(root *os.Root, name string) (*os.File, os.FileInfo, error) {
	if filepath.Base(name) != name || !filepath.IsLocal(name) {
		return nil, nil, fs.ErrNotExist
	}
	entry, err := root.Lstat(name)
	if err != nil || !entry.Mode().IsRegular() {
		return nil, nil, fs.ErrNotExist
	}
	file, err := root.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, nil, err
	}
	info, err := file.Stat()
	if err != nil || !os.SameFile(entry, info) {
		file.Close()
		return nil, nil, fs.ErrNotExist
	}
	return file, info, nil
}

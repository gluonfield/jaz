package server

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

func (s *Server) resolveSessionAttachment(sessionID, path string) (sessionFileTarget, error) {
	base, err := s.attachmentRoot()
	if err != nil {
		return sessionFileTarget{}, errOutsideSessionRoots
	}
	rel, ok := relativeFilePath(base, path)
	if !ok {
		return sessionFileTarget{}, errOutsideSessionRoots
	}
	dir, name, _ := strings.Cut(rel, string(filepath.Separator))
	id, _, _ := strings.Cut(name, "-")
	if dir != sessionID || !validAttachmentID(id) || filepath.Base(name) != name {
		return sessionFileTarget{}, fs.ErrNotExist
	}
	parent, err := os.OpenRoot(base)
	if err != nil {
		return sessionFileTarget{}, err
	}
	defer parent.Close()
	entry, err := parent.Lstat(dir)
	if err != nil || !entry.IsDir() {
		return sessionFileTarget{}, fs.ErrNotExist
	}
	root, err := parent.OpenRoot(dir)
	if err != nil {
		return sessionFileTarget{}, err
	}
	opened, err := root.Stat(".")
	if err == nil && os.SameFile(entry, opened) {
		attachment, err := readAttachmentMetadata(root.FS(), id)
		if err == nil && name == id+"-"+safeAttachmentName(attachment.Name) {
			return sessionFileTarget{root: root, rel: name, readOnly: true}, nil
		}
	}
	root.Close()
	return sessionFileTarget{}, fs.ErrNotExist
}

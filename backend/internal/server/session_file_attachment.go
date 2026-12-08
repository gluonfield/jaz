package server

import (
	"io/fs"
	"path/filepath"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func (s *Server) sessionAttachmentPath(session storage.Session, path string) (string, bool) {
	if !filepath.IsAbs(path) {
		cwd := optionalCwd(session)
		if !filepath.IsAbs(cwd) || !filepath.IsLocal(path) {
			return "", false
		}
		path = filepath.Join(cwd, path)
	}
	base, err := s.attachmentRoot()
	if err != nil {
		return "", false
	}
	rel, ok := relativeFilePath(filepath.Dir(base), path)
	dir, name, _ := strings.Cut(rel, string(filepath.Separator))
	return name, ok && strings.EqualFold(dir, attachmentDirectory)
}

func (s *Server) openSessionAttachment(sessionID, rel string) (openedSessionFile, error) {
	dir, name, _ := strings.Cut(rel, string(filepath.Separator))
	id, _, _ := strings.Cut(name, "-")
	if dir != sessionID || filepath.Base(name) != name {
		return openedSessionFile{}, fs.ErrNotExist
	}
	attachment, err := s.openStoredAttachment(sessionID, id)
	if err != nil {
		return openedSessionFile{}, fs.ErrNotExist
	}
	if name != filepath.Base(attachment.ServerPath) {
		attachment.file.Close()
		return openedSessionFile{}, fs.ErrNotExist
	}
	return openedSessionFile{file: attachment.file, info: attachment.info, readOnly: true}, nil
}

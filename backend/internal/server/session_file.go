package server

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unicode/utf8"

	"github.com/gluonfield/jaz/backend/internal/filepathx"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

const sessionFileReadLimit = 1024 * 1024

var errReadOnlySessionFile = errors.New("file is read-only")

// sessionFileWriteLimit caps a save from a file viewer app.
const sessionFileWriteLimit = 10 * 1024 * 1024

type sessionFileResponse struct {
	Path         string `json:"path"`
	RelativePath string `json:"relative_path,omitempty"`
	Content      string `json:"content,omitempty"`
	Size         int64  `json:"size"`
	Binary       bool   `json:"binary,omitempty"`
	Truncated    bool   `json:"truncated,omitempty"`
	Version      string `json:"version"`
	ReadOnly     bool   `json:"read_only,omitempty"`
}

type openedSessionFile struct {
	file         *os.File
	info         fs.FileInfo
	relativePath string
	readOnly     bool
}

func (s *Server) handleSessionFile(w http.ResponseWriter, r *http.Request, session storage.Session) {
	if id, ok := r.Context().Value(sessionFileGrantKey{}).(string); ok && id != session.ID {
		writeAuthError(w, http.StatusUnauthorized, "unauthorized", fmt.Errorf("invalid session file grant"))
		return
	}
	opened, err := s.openSessionFileRead(session, r.URL.Query().Get("path"))
	if err != nil {
		writeSessionFileError(w, err)
		return
	}
	file, info := opened.file, opened.info
	defer file.Close()
	if rawSessionFileRequested(r) {
		serveSessionFileContent(w, r, filepath.Base(file.Name()), file, info)
		return
	}
	data, err := io.ReadAll(io.LimitReader(file, sessionFileReadLimit+1))
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	truncated := len(data) > sessionFileReadLimit
	if truncated {
		data = data[:sessionFileReadLimit]
	}
	binary := bytes.Contains(data, []byte{0}) || !utf8.Valid(data)
	resp := sessionFileResponse{
		Path:         file.Name(),
		RelativePath: opened.relativePath,
		Size:         info.Size(),
		Binary:       binary,
		Truncated:    truncated,
		Version:      fileETag(info),
		ReadOnly:     opened.readOnly,
	}
	if !binary {
		resp.Content = string(data)
	}
	writeJSON(w, http.StatusOK, resp)
}

// handleWriteSessionFile replaces an existing session file with the request
// body. With If-Match, it saves only while the file is still that version, so
// an edit made elsewhere in the meantime is refused instead of overwritten.
// With If-None-Match: *, it creates the file instead, and its folder with it.
func (s *Server) handleWriteSessionFile(w http.ResponseWriter, r *http.Request) {
	session, err := s.loadLocalSession(r.PathValue("session"))
	if err != nil {
		writeError(w, http.StatusNotFound, err)
		return
	}
	path, err := sessionFilePath(session, r.URL.Query().Get("path"))
	if err != nil {
		writeSessionFileError(w, err)
		return
	}
	root, rel, err := s.writableSessionRoot(session, path)
	if err != nil {
		writeSessionFileError(w, err)
		return
	}
	defer root.Close()
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, sessionFileWriteLimit))
	if tooLarge := (*http.MaxBytesError)(nil); errors.As(err, &tooLarge) {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]int64{"max_bytes": tooLarge.Limit})
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if r.Header.Get("If-None-Match") == "*" {
		switch err := createFile(root, rel, data); {
		case errors.Is(err, fs.ErrExist):
			w.WriteHeader(http.StatusPreconditionFailed)
		case err != nil:
			writeSessionFileError(w, err)
		default:
			w.WriteHeader(http.StatusCreated)
		}
		return
	}
	file, info, err := openSessionFile(root, rel, os.O_WRONLY)
	if err != nil {
		writeSessionFileError(w, err)
		return
	}
	defer file.Close()
	if match := r.Header.Get("If-Match"); match != "" && match != fileETag(info) {
		w.Header().Set("ETag", fileETag(info))
		w.WriteHeader(http.StatusPreconditionFailed)
		return
	}
	if err := file.Truncate(0); err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	if _, err := file.Write(data); err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	info, err = file.Stat()
	if err := errors.Join(err, file.Close()); err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	w.Header().Set("ETag", fileETag(info))
	w.WriteHeader(http.StatusNoContent)
}

func createFile(root *os.Root, path string, data []byte) error {
	if err := root.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	file, err := root.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	_, err = file.Write(data)
	return errors.Join(err, file.Close())
}

// fileETag versions a file by modification time and size, as HTTP file
// servers do, so knowing a version costs a stat rather than a read.
func fileETag(info os.FileInfo) string {
	return fmt.Sprintf(`"%x-%x"`, info.ModTime().UnixNano(), info.Size())
}

func rawSessionFileRequested(r *http.Request) bool {
	raw := strings.TrimSpace(r.URL.Query().Get("raw"))
	return raw == "1" || strings.EqualFold(raw, "true")
}

// openSessionFileRead opens any local file. Only one inside a session working
// directory opens writable; the rest, thread attachments included, are read-only.
func (s *Server) openSessionFileRead(session storage.Session, raw string) (openedSessionFile, error) {
	path, err := sessionFilePath(session, raw)
	if err != nil {
		return openedSessionFile{}, err
	}
	if root, rel, err := s.writableSessionRoot(session, path); err == nil {
		defer root.Close()
		if file, info, err := openSessionFile(root, rel, os.O_RDONLY); err == nil {
			opened := openedSessionFile{file: file, info: info}
			if root.Name() == filepath.Clean(optionalCwd(session)) {
				opened.relativePath = filepath.ToSlash(rel)
			}
			return opened, nil
		}
	}
	file, info, err := openSessionFile(hostFiles{}, path, os.O_RDONLY)
	return openedSessionFile{file: file, info: info, readOnly: true}, err
}

func sessionFilePath(session storage.Session, raw string) (string, error) {
	path, err := filepathx.FromUserInput(raw)
	if err != nil || filepath.IsAbs(path) {
		return path, err
	}
	cwd := optionalCwd(session)
	if !filepath.IsAbs(cwd) {
		return "", fmt.Errorf("session has no absolute working directory")
	}
	return filepath.Join(cwd, path), nil
}

// writableSessionRoot confines a write to the session working directory that
// holds path, so a symlink cannot carry it anywhere else.
func (s *Server) writableSessionRoot(session storage.Session, path string) (*os.Root, string, error) {
	cwd := optionalCwd(session)
	if !filepath.IsAbs(cwd) || s.isAttachmentPath(path) {
		return nil, "", errReadOnlySessionFile
	}
	dirs := []string{cwd}
	for _, dir := range session.RuntimeRef.AdditionalDirectories {
		dirs = append(dirs, strings.TrimSpace(dir.Cwd))
	}
	for _, dir := range dirs {
		if rel, ok := relativeFilePath(dir, path); ok {
			root, err := os.OpenRoot(filepath.Clean(dir))
			return root, rel, err
		}
	}
	return nil, "", errReadOnlySessionFile
}

func relativeFilePath(dir, path string) (string, bool) {
	if !filepath.IsAbs(dir) {
		return "", false
	}
	if rel, err := filepath.Rel(dir, path); err == nil && filepath.IsLocal(rel) && rel != "." {
		return rel, true
	}
	if canonical, err := filepath.EvalSymlinks(dir); err == nil && canonical != filepath.Clean(dir) {
		rel, err := filepath.Rel(canonical, path)
		return rel, err == nil && filepath.IsLocal(rel) && rel != "."
	}
	return "", false
}

type fileOpener interface {
	Stat(name string) (fs.FileInfo, error)
	OpenFile(name string, flag int, perm fs.FileMode) (*os.File, error)
}

// hostFiles opens paths as the operating system resolves them, following
// every symlink; it serves reads only.
type hostFiles struct{}

func (hostFiles) Stat(name string) (fs.FileInfo, error) {
	return os.Stat(name)
}

func (hostFiles) OpenFile(name string, flag int, perm fs.FileMode) (*os.File, error) {
	return os.OpenFile(name, flag, perm)
}

func openSessionFile(dir fileOpener, rel string, flags int) (*os.File, os.FileInfo, error) {
	info, err := dir.Stat(rel)
	if err != nil {
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, nil, fmt.Errorf("path is not a regular file")
	}
	// A concurrent replacement with a FIFO must not block the open.
	file, err := dir.OpenFile(rel, flags|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, nil, err
	}
	info, err = file.Stat()
	if err == nil && !info.Mode().IsRegular() {
		err = fmt.Errorf("path is not a regular file")
	}
	if err != nil {
		file.Close()
		return nil, nil, err
	}
	return file, info, nil
}

func writeSessionFileError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errReadOnlySessionFile):
		writeError(w, http.StatusForbidden, err)
	case errors.Is(err, fs.ErrNotExist):
		writeError(w, http.StatusNotFound, err)
	default:
		writeError(w, http.StatusBadRequest, err)
	}
}

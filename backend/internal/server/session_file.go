package server

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gluonfield/jaz/backend/internal/filepathx"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

const sessionFileReadLimit = 1024 * 1024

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
}

func (s *Server) handleSessionFile(w http.ResponseWriter, r *http.Request, session storage.Session) {
	root, rel, err := resolveSessionFile(session, r.URL.Query().Get("path"))
	if err != nil {
		writeSessionFileError(w, err)
		return
	}
	defer root.Close()
	file, info, err := openSessionFile(root, rel, os.O_RDONLY)
	if err != nil {
		writeSessionFileError(w, err)
		return
	}
	defer file.Close()
	if rawSessionFileRequested(r) {
		serveSessionFileContent(w, r, file, info)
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
		Path:      filepath.Join(root.Name(), rel),
		Size:      info.Size(),
		Binary:    binary,
		Truncated: truncated,
		Version:   fileETag(info),
	}
	if root.Name() == filepath.Clean(optionalCwd(session)) {
		resp.RelativePath = filepath.ToSlash(rel)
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
	session, err := s.Store.LoadSession(r.PathValue("session"))
	if err == nil && (s.activeWorkspaceID() != storage.LocalWorkspaceID || storage.NormalizeWorkspaceID(session.WorkspaceID) != storage.LocalWorkspaceID) {
		err = storage.ErrSessionNotFound
	}
	if err != nil {
		writeError(w, http.StatusNotFound, err)
		return
	}
	root, rel, err := resolveSessionFile(session, r.URL.Query().Get("path"))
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

func rawSessionFileContentRequest(r *http.Request) bool {
	rest, ok := strings.CutPrefix(r.URL.Path, "/v1/sessions/")
	session, action, _ := strings.Cut(rest, "/")
	return ok && session != "" && action == "file" && rawSessionFileRequested(r)
}

func sessionFileGrantScope(r *http.Request) string {
	// Asset grants only accept relative paths. The leading slash keeps
	// file grants and asset grants in separate scopes.
	return "/file:" + r.URL.Query().Get("path")
}

func (s *Server) handleGrantSessionFile(w http.ResponseWriter, r *http.Request) {
	sessionID := r.PathValue("session")
	session, err := s.Store.LoadSession(sessionID)
	if err != nil || session.ID != sessionID || s.activeWorkspaceID() != storage.LocalWorkspaceID || storage.NormalizeWorkspaceID(session.WorkspaceID) != storage.LocalWorkspaceID {
		writeError(w, http.StatusNotFound, storage.ErrSessionNotFound)
		return
	}
	token, expires, err := issueAssetGrant(s.assetGrantKey(), sessionID, sessionFileGrantScope(r), time.Now())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, ResourceTicket{Token: token, ExpiresAt: expires})
}

func serveSessionFileContent(w http.ResponseWriter, r *http.Request, file *os.File, info os.FileInfo) {
	name := filepath.Base(file.Name())
	contentType := assetContentType(name)
	dispositionType := assetDispositionType(contentType)
	mediaType, _, _ := mime.ParseMediaType(contentType)
	switch mediaType {
	case "image/bmp", "image/vnd.microsoft.icon", "image/x-icon":
		dispositionType = "inline"
	default:
		if dispositionType == "attachment" && mediaType != "image/svg+xml" {
			contentType = "application/octet-stream"
		}
	}
	if r.URL.Query().Get("download") == "1" {
		dispositionType = "attachment"
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Disposition", mime.FormatMediaType(dispositionType, map[string]string{"filename": name}))
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("ETag", fileETag(info))
	http.ServeContent(w, r, name, info.ModTime(), file)
}

func resolveSessionFile(session storage.Session, raw string) (*os.Root, string, error) {
	path, err := filepathx.FromUserInput(raw)
	if err != nil {
		return nil, "", err
	}
	cwd := optionalCwd(session)
	if !filepath.IsAbs(cwd) {
		return nil, "", fmt.Errorf("session has no absolute working directory")
	}
	if !filepath.IsAbs(path) {
		if !filepath.IsLocal(path) || filepath.Clean(path) == "." {
			return nil, "", fmt.Errorf("path must stay inside the session working directory")
		}
		root, err := os.OpenRoot(filepath.Clean(cwd))
		return root, filepath.Clean(path), err
	}
	dirs := []string{cwd}
	for _, dir := range session.RuntimeRef.AdditionalDirectories {
		if path := strings.TrimSpace(dir.Cwd); filepath.IsAbs(path) {
			dirs = append(dirs, path)
		}
	}
	for _, dir := range dirs {
		dir = filepath.Clean(dir)
		rel, err := filepath.Rel(dir, path)
		if err != nil || !filepath.IsLocal(rel) {
			if canonical, canonicalErr := filepath.EvalSymlinks(dir); canonicalErr == nil {
				rel, err = filepath.Rel(canonical, path)
			}
		}
		if err == nil && filepath.IsLocal(rel) && rel != "." {
			root, err := os.OpenRoot(dir)
			return root, rel, err
		}
	}
	return nil, "", fmt.Errorf("path must stay inside the session working directories")
}

func openSessionFile(root *os.Root, rel string, flags int) (*os.File, os.FileInfo, error) {
	info, err := root.Stat(rel)
	if err != nil {
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, nil, fmt.Errorf("path is not a regular file")
	}
	file, err := root.OpenFile(rel, flags, 0)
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
	if errors.Is(err, fs.ErrNotExist) {
		writeError(w, http.StatusNotFound, err)
		return
	}
	writeError(w, http.StatusBadRequest, err)
}

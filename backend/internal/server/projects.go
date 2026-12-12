package server

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/gitinfo"
	"github.com/gluonfield/jaz/backend/internal/pathsafe"
)

type filesystemDir struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Git  bool   `json:"git"`
}

func (s *Server) handleListFilesystemDirs(w http.ResponseWriter, r *http.Request) {
	abs, err := s.resolveFilesystemDir(r.URL.Query().Get("path"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	dirs, err := pathsafe.Subdirs(abs)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	out := make([]filesystemDir, 0, len(dirs))
	for _, dir := range dirs {
		path := filepath.Join(abs, dir.Name)
		out = append(out, filesystemDir{Name: dir.Name, Path: path, Git: dir.Git})
	}
	parent := filepath.Dir(abs)
	if parent == abs {
		parent = ""
	}
	var revision *gitinfo.Revision
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	isGit := gitinfo.IsWorkingTree(ctx, abs)
	if isGit {
		current := gitinfo.CurrentRevision(ctx, abs)
		revision = &current
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"path":     abs,
		"parent":   parent,
		"git":      isGit,
		"revision": revision,
		"dirs":     out,
	})
}

func (s *Server) resolveFilesystemDir(path string) (string, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return pathsafe.ExistingDir(firstNonEmpty(s.Workspace, serverHomeDir(), "."))
	}
	if filepath.IsAbs(path) || strings.TrimSpace(s.Workspace) == "" {
		return pathsafe.ExistingDir(path)
	}
	abs, err := pathsafe.Resolve(s.Workspace, path)
	if err != nil {
		return "", err
	}
	return pathsafe.ExistingDir(abs)
}

func (s *Server) resolveWorkingDir(directory string) (string, error) {
	directory = strings.TrimSpace(directory)
	if filepath.IsAbs(directory) {
		return pathsafe.ExistingDir(directory)
	}
	return s.resolveWorkspaceDir(directory)
}

func (s *Server) resolveWorkspaceFileRoot(path string) (string, error) {
	path = strings.TrimSpace(path)
	if filepath.IsAbs(path) {
		return pathsafe.ExistingDir(path)
	}
	if strings.TrimSpace(s.Workspace) == "" {
		return "", fmt.Errorf("workspace is not configured")
	}
	abs, err := pathsafe.Resolve(s.Workspace, path)
	if err != nil {
		return "", err
	}
	return pathsafe.ExistingDir(abs)
}

func serverHomeDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return home
}

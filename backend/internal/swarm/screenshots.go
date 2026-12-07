package swarm

import (
	"context"
	"io"
	"net/http"
	"os"
	"path/filepath"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func (s *Service) Screenshot(ctx context.Context, thread string, seq, index int64) (storage.SwarmScreenshot, error) {
	return s.store.SwarmScreenshot(ctx, thread, seq, index)
}

func (s *Service) captureScreenshots(thread string, paths []string) []storage.SwarmScreenshot {
	if len(paths) == 0 {
		return nil
	}
	session, err := s.sessions.LoadSession(thread)
	if err != nil || session.RuntimeRef == nil || session.RuntimeRef.Cwd == "" {
		return nil
	}
	dir := session.RuntimeRef.Cwd
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil
	}
	defer root.Close()
	var captures []storage.SwarmScreenshot
	remaining := int64(20 << 20)
	for i, path := range paths[:min(len(paths), 8)] {
		if filepath.IsAbs(path) {
			path, err = filepath.Rel(dir, path)
			if err != nil {
				continue
			}
		}
		if !filepath.IsLocal(path) {
			continue
		}
		data, contentType := readScreenshot(root, path, remaining)
		if data != nil {
			captures = append(captures, storage.SwarmScreenshot{Index: int64(i), ContentType: contentType, Data: data})
			remaining -= int64(len(data))
		}
	}
	return captures
}

func readScreenshot(root *os.Root, path string, remaining int64) ([]byte, string) {
	info, err := root.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > remaining {
		return nil, ""
	}
	file, err := root.Open(path)
	if err != nil {
		return nil, ""
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, remaining+1))
	if err != nil || int64(len(data)) > remaining {
		return nil, ""
	}
	contentType := http.DetectContentType(data)
	switch contentType {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		return data, contentType
	default:
		return nil, ""
	}
}

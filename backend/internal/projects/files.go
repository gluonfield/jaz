package projects

import (
	"cmp"
	"errors"
	"io"
	"io/fs"
	"mime"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const FilesSubdir = "files"

var (
	ErrInvalidPath = errors.New("invalid project file path")
	ErrIsDir       = errors.New("path is a directory")
	ErrNotDir      = errors.New("path is not a directory")
)

// Node matches a Jaz Cloud project file entry.
type Node struct {
	Path        string    `json:"path"`
	Name        string    `json:"name"`
	Kind        string    `json:"kind"`
	SizeBytes   int64     `json:"size_bytes"`
	ContentType string    `json:"content_type,omitempty"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// CleanPath turns a user-supplied project file path into its slash-separated
// form relative to the files root; "" is the root itself.
func CleanPath(raw string) (string, error) {
	if strings.ContainsRune(raw, 0) {
		return "", ErrInvalidPath
	}
	raw = strings.TrimLeft(strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/"), "/")
	var parts []string
	for _, seg := range strings.Split(raw, "/") {
		switch seg {
		case "", ".":
		case "..":
			return "", ErrInvalidPath
		default:
			parts = append(parts, seg)
		}
	}
	return strings.Join(parts, "/"), nil
}

func (s *Service) ListFiles(id, rel string) ([]Node, error) {
	root, clean, err := s.openFiles(id, rel)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	dir, err := root.Open(osPath(clean))
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	info, err := dir.Stat()
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, ErrNotDir
	}
	entries, err := dir.ReadDir(-1)
	if err != nil {
		return nil, err
	}
	out := make([]Node, 0, len(entries))
	for _, entry := range entries {
		info, err := entry.Info()
		if err != nil || info.Mode()&fs.ModeSymlink != 0 || strings.HasPrefix(entry.Name(), tempPrefix) {
			continue
		}
		out = append(out, nodeFrom(path.Join(clean, entry.Name()), info))
	}
	slices.SortFunc(out, func(a, b Node) int {
		if a.Kind != b.Kind {
			return strings.Compare(a.Kind, b.Kind)
		}
		return strings.Compare(a.Name, b.Name)
	})
	return out, nil
}

// RecentFiles returns up to limit of the project's files, most recently
// changed first, and how many files it has.
func (s *Service) RecentFiles(id string, limit int) ([]Node, int, error) {
	root, _, err := s.openFiles(id, "")
	if err != nil {
		return nil, 0, err
	}
	defer root.Close()
	var out []Node
	err = fs.WalkDir(root.FS(), ".", func(rel string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !entry.Type().IsRegular() || strings.HasPrefix(entry.Name(), tempPrefix) {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		out = append(out, nodeFrom(rel, info))
		return nil
	})
	if err != nil {
		return nil, 0, err
	}
	slices.SortFunc(out, func(a, b Node) int {
		return cmp.Or(b.UpdatedAt.Compare(a.UpdatedAt), strings.Compare(a.Path, b.Path))
	})
	return out[:min(limit, len(out))], len(out), nil
}

// OpenFile opens a project file for reading; the caller closes it.
func (s *Service) OpenFile(id, rel string) (*os.File, Node, error) {
	root, clean, err := s.openFiles(id, rel)
	if err != nil {
		return nil, Node{}, err
	}
	defer root.Close()
	if clean == "" {
		return nil, Node{}, ErrIsDir
	}
	file, err := root.Open(osPath(clean))
	if err != nil {
		return nil, Node{}, err
	}
	info, err := file.Stat()
	if err == nil && info.IsDir() {
		err = ErrIsDir
	}
	if err != nil {
		_ = file.Close()
		return nil, Node{}, err
	}
	return file, nodeFrom(clean, info), nil
}

const tempPrefix = ".jaz-tmp-"

// PutFile writes body to rel, creating parent folders, and replaces any
// existing file only once the whole body is written.
func (s *Service) PutFile(id, rel string, body io.Reader) (Node, error) {
	root, clean, err := s.openFiles(id, rel)
	if err != nil {
		return Node{}, err
	}
	defer root.Close()
	if clean == "" {
		return Node{}, ErrInvalidPath
	}
	if info, err := root.Lstat(osPath(clean)); err == nil && info.IsDir() {
		return Node{}, ErrIsDir
	}
	parent := path.Dir(clean)
	if err := root.MkdirAll(osPath(parent), 0o755); err != nil {
		return Node{}, err
	}
	temp := path.Join(parent, tempPrefix+newID())
	file, err := root.OpenFile(osPath(temp), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return Node{}, err
	}
	defer root.Remove(osPath(temp))
	if _, err := io.Copy(file, body); err != nil {
		_ = file.Close()
		return Node{}, err
	}
	if err := file.Close(); err != nil {
		return Node{}, err
	}
	if err := root.Rename(osPath(temp), osPath(clean)); err != nil {
		return Node{}, err
	}
	s.Changed(id)
	return statNode(root, clean)
}

func (s *Service) Mkdir(id, rel string, parents bool) (Node, error) {
	root, clean, err := s.openFiles(id, rel)
	if err != nil {
		return Node{}, err
	}
	defer root.Close()
	if clean == "" {
		return Node{}, ErrInvalidPath
	}
	if parents {
		err = root.MkdirAll(osPath(clean), 0o755)
	} else {
		err = root.Mkdir(osPath(clean), 0o755)
	}
	if err != nil {
		return Node{}, err
	}
	s.Changed(id)
	return statNode(root, clean)
}

func (s *Service) Rename(id, oldRel, newRel string) (Node, error) {
	newClean, err := CleanPath(newRel)
	if err != nil || newClean == "" {
		return Node{}, ErrInvalidPath
	}
	root, oldClean, err := s.openFiles(id, oldRel)
	if err != nil {
		return Node{}, err
	}
	defer root.Close()
	if oldClean == "" {
		return Node{}, ErrInvalidPath
	}
	if err := root.Rename(osPath(oldClean), osPath(newClean)); err != nil {
		return Node{}, err
	}
	s.Changed(id)
	return statNode(root, newClean)
}

func (s *Service) DeleteFile(id, rel string, recursive bool) error {
	root, clean, err := s.openFiles(id, rel)
	if err != nil {
		return err
	}
	defer root.Close()
	if clean == "" {
		return ErrInvalidPath
	}
	if _, err := root.Lstat(osPath(clean)); err != nil {
		return err
	}
	if recursive {
		err = root.RemoveAll(osPath(clean))
	} else {
		err = root.Remove(osPath(clean))
	}
	s.Changed(id)
	return err
}

func (s *Service) openFiles(id, rel string) (*os.Root, string, error) {
	clean, err := CleanPath(rel)
	if err != nil {
		return nil, "", err
	}
	dir, err := s.FilesDir(id)
	if err != nil {
		return nil, "", err
	}
	root, err := os.OpenRoot(dir)
	return root, clean, err
}

func statNode(root *os.Root, clean string) (Node, error) {
	info, err := root.Lstat(osPath(clean))
	if err != nil {
		return Node{}, err
	}
	return nodeFrom(clean, info), nil
}

func osPath(clean string) string {
	if clean == "" {
		return "."
	}
	return filepath.FromSlash(clean)
}

func nodeFrom(clean string, info fs.FileInfo) Node {
	node := Node{Path: clean, Name: path.Base(clean), Kind: "file", SizeBytes: info.Size(), UpdatedAt: info.ModTime().UTC()}
	if info.IsDir() {
		node.Kind = "dir"
		node.SizeBytes = 0
		return node
	}
	node.ContentType = mime.TypeByExtension(path.Ext(clean))
	if node.ContentType == "" {
		node.ContentType = "application/octet-stream"
	}
	return node
}

// Package projects owns Local Jaz Projects: their records, instructions,
// memory and files under <root>/projects/<id>, and where each runs on this device.
package projects

import (
	"cmp"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/wins/jaz/backend/internal/runtimefiles"
	"github.com/wins/jaz/backend/internal/storage"
)

var (
	ErrNotFound    = fmt.Errorf("project not found: %w", fs.ErrNotExist)
	ErrInvalidName = errors.New("project name must be between 1 and 120 characters")
)

type Project struct {
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	Description  string    `json:"description"`
	Starred      bool      `json:"starred"`
	Archived     bool      `json:"archived"`
	DefaultModel string    `json:"default_model"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
}

// Patch changes only the fields it sets.
type Patch struct {
	Name         *string `json:"name"`
	Description  *string `json:"description"`
	Starred      *bool   `json:"starred"`
	Archived     *bool   `json:"archived"`
	DefaultModel *string `json:"default_model"`
}

type Store interface {
	storage.SettingsStorage
	ListSessions(storage.SessionFilter) ([]storage.Session, error)
	SetThreadSpace(id, spaceID string) error
}

type Service struct {
	root  string
	store Store
	mu    sync.Mutex
}

func New(layout runtimefiles.Layout, store storage.Store) *Service {
	return &Service{root: layout.Projects, store: store}
}

func ValidID(id string) bool {
	hexPart, ok := strings.CutPrefix(id, "prj_")
	if !ok || len(hexPart) != 16 {
		return false
	}
	_, err := hex.DecodeString(hexPart)
	return err == nil
}

// List returns the projects that are archived, or the ones that are not.
func (s *Service) List(archived bool) ([]Project, error) {
	entries, err := os.ReadDir(s.root)
	if errors.Is(err, fs.ErrNotExist) {
		return []Project{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := []Project{}
	for _, entry := range entries {
		if !entry.IsDir() || !ValidID(entry.Name()) {
			continue
		}
		p, err := s.read(entry.Name())
		if errors.Is(err, ErrNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if p.Archived == archived {
			out = append(out, p)
		}
	}
	slices.SortFunc(out, func(a, b Project) int {
		return cmp.Or(a.CreatedAt.Compare(b.CreatedAt), strings.Compare(a.ID, b.ID))
	})
	return out, nil
}

func (s *Service) Get(id string) (Project, error) {
	return s.read(id)
}

// Dir returns the directory of an existing project.
func (s *Service) Dir(id string) (string, error) {
	if _, err := s.read(id); err != nil {
		return "", err
	}
	return filepath.Join(s.root, id), nil
}

// Create adds a project with p's name and settings.
func (s *Service) Create(p Project) (Project, error) {
	if !validName(p.Name) {
		return Project{}, ErrInvalidName
	}
	p.ID = newID()
	p.CreatedAt = time.Now().UTC()
	p.UpdatedAt = p.CreatedAt
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.create(p)
}

func (s *Service) Update(id string, patch Patch) (Project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, err := s.read(id)
	if err != nil {
		return Project{}, err
	}
	if patch.Name != nil {
		if !validName(*patch.Name) {
			return Project{}, ErrInvalidName
		}
		p.Name = *patch.Name
	}
	if patch.Description != nil {
		p.Description = *patch.Description
	}
	if patch.Starred != nil {
		p.Starred = *patch.Starred
	}
	if patch.Archived != nil {
		p.Archived = *patch.Archived
	}
	if patch.DefaultModel != nil {
		p.DefaultModel = *patch.DefaultModel
	}
	p.UpdatedAt = time.Now().UTC()
	return p, s.write(p)
}

// Delete removes the project with its instructions, memory and files, and
// takes its chats out of it. A folder bound on this device stays untouched.
func (s *Service) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.read(id); err != nil {
		return err
	}
	err := s.eachLocalSession(func(session storage.Session) error {
		if session.SpaceID != id {
			return nil
		}
		return s.store.SetThreadSpace(session.ID, "")
	})
	if err != nil {
		return err
	}
	if err := s.setFolder(storage.LocalWorkspaceID, id, ""); err != nil {
		return err
	}
	return os.RemoveAll(filepath.Join(s.root, id))
}

func (s *Service) create(p Project) (Project, error) {
	if err := os.MkdirAll(filepath.Join(s.root, p.ID, filesDir), 0o755); err != nil {
		return Project{}, err
	}
	return p, s.write(p)
}

func (s *Service) read(id string) (Project, error) {
	if !ValidID(id) {
		return Project{}, ErrNotFound
	}
	data, err := os.ReadFile(filepath.Join(s.root, id, "project.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return Project{}, ErrNotFound
	}
	if err != nil {
		return Project{}, err
	}
	var p Project
	return p, json.Unmarshal(data, &p)
}

func (s *Service) write(p Project) error {
	data, err := json.MarshalIndent(p, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Join(s.root, p.ID)
	temp, err := os.CreateTemp(dir, ".project-*.json")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	if _, err := temp.Write(data); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(temp.Name(), filepath.Join(dir, "project.json"))
}

func (s *Service) eachLocalSession(fn func(storage.Session) error) error {
	for _, archived := range []bool{false, true} {
		sessions, err := s.store.ListSessions(storage.SessionFilter{
			WorkspaceID:     storage.LocalWorkspaceID,
			IncludeChildren: true,
			IncludeSourced:  true,
			Archived:        archived,
		})
		if err != nil {
			return err
		}
		for _, session := range sessions {
			if err := fn(session); err != nil {
				return err
			}
		}
	}
	return nil
}

func validName(name string) bool {
	return name != "" && utf8.RuneCountInString(name) <= 120
}

func newID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return "prj_" + hex.EncodeToString(b[:])
}

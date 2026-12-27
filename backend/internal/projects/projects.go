// Package projects owns Local Jaz Projects: their records, instructions,
// memory and files under <root>/projects/<id>, and where each runs on this device.
package projects

import (
	"cmp"
	"context"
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

	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

var (
	ErrNotFound    = fmt.Errorf("project not found: %w", fs.ErrNotExist)
	ErrInvalidName = errors.New("project name must be between 1 and 120 characters")
	// ErrCoordinatorUnavailable refuses a group, or a bot that already
	// coordinates another project.
	ErrCoordinatorUnavailable = errors.New("coordinator bot is unavailable for this project")
	ErrCoordinatorNotFound    = errors.New("space or coordinator bot not found")
)

type Project struct {
	ID                   string `json:"id"`
	Name                 string `json:"name"`
	Description          string `json:"description"`
	Starred              bool   `json:"starred"`
	Archived             bool   `json:"archived"`
	Paused               bool   `json:"paused"`
	DefaultModel         string `json:"default_model"`
	CoordinatorBotID     string `json:"coordinator_bot_id,omitempty"`
	StatusCanvasRevision int64  `json:"status_canvas_revision,omitempty"`
	// Repos are the GitHub repositories the project's Cloud chats check out.
	Repos []storage.CloudGitRepoSpec `json:"repos,omitempty"`
	// LocalFolders are the folders on this device the project's chats run in.
	LocalFolders []storage.ProjectLocalFolder `json:"local_folders,omitempty"`
	CreatedAt    time.Time                    `json:"created_at"`
	UpdatedAt    time.Time                    `json:"updated_at"`
}

// Patch changes only the fields it sets.
type Patch struct {
	Name             *string `json:"name"`
	Description      *string `json:"description"`
	Starred          *bool   `json:"starred"`
	Archived         *bool   `json:"archived"`
	Paused           *bool   `json:"paused"`
	DefaultModel     *string `json:"default_model"`
	CoordinatorBotID *string `json:"coordinator_bot_id"`
	// Repos and LocalFolders replace the project's lists whole.
	Repos        *[]storage.CloudGitRepoSpec   `json:"repos"`
	LocalFolders *[]storage.ProjectLocalFolder `json:"local_folders"`
}

// View is a project as the Jaz Cloud contract carries it: this device's user
// administers its Local projects.
type View struct {
	Project
	Role    string `json:"role"`
	CanEdit bool   `json:"can_edit"`
}

func ViewOf(p Project) View {
	return View{Project: p, Role: "admin", CanEdit: true}
}

type Store interface {
	storage.SettingsStorage
	ListSessions(storage.SessionFilter) ([]storage.Session, error)
	LoadSession(string) (storage.Session, error)
	SetThreadSpace(id, spaceID string) error
	LoadBot(threadID string) (storage.BotRecord, error)
	DeleteSpaceLoops(spaceID string, at time.Time) error
}

type Service struct {
	atlases map[string]*atlasStore
	root    string
	chats   string
	store   Store
	events  *sessionevents.Bus
	mu      sync.Mutex
	// CloudFolders returns a Cloud project's folders on this device; without
	// it Cloud projects run only in their legacy bound folder.
	CloudFolders func(ctx context.Context, workspace, spaceID string) ([]storage.ProjectLocalFolder, error)
}

func New(layout runtimefiles.Layout, store Store, events *sessionevents.Bus) *Service {
	return &Service{atlases: make(map[string]*atlasStore), root: layout.Projects, chats: layout.Chats, store: store, events: events}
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
	projects, err := s.all()
	return slices.DeleteFunc(projects, func(p Project) bool { return p.Archived != archived }), err
}

func (s *Service) all() ([]Project, error) {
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
		out = append(out, p)
	}
	slices.SortFunc(out, func(a, b Project) int {
		if a.Archived != b.Archived {
			if a.Archived {
				return 1
			}
			return -1
		}
		return cmp.Or(a.CreatedAt.Compare(b.CreatedAt), strings.Compare(a.ID, b.ID))
	})
	return out, nil
}

func (s *Service) ResolveProject(session storage.Session, selector string) (string, error) {
	if selector == "" {
		return s.ProjectOf(session)
	}
	if project, err := s.Get(selector); !errors.Is(err, ErrNotFound) {
		return project.ID, err
	}
	projects, err := s.all()
	if err != nil {
		return "", err
	}
	var id string
	for _, p := range projects {
		if p.Name == selector {
			if id != "" {
				return "", errors.New("project name is ambiguous; use a project ID from list_projects")
			}
			id = p.ID
		}
	}
	if id == "" {
		return "", ErrNotFound
	}
	return id, nil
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
func (s *Service) Create(ctx context.Context, p Project) (Project, error) {
	if !validName(p.Name) {
		return Project{}, ErrInvalidName
	}
	if err := normalizeSources(ctx, &p.Repos, &p.LocalFolders); err != nil {
		return Project{}, err
	}
	p.ID = newID()
	p.CreatedAt = time.Now().UTC()
	p.UpdatedAt = p.CreatedAt
	p.StatusCanvasRevision = 0
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.checkCoordinator(p.ID, p.CoordinatorBotID); err != nil {
		return Project{}, err
	}
	p, err := s.create(p)
	if err == nil {
		s.Changed(p.ID)
	}
	return p, err
}

func (s *Service) Update(ctx context.Context, id string, patch Patch) (Project, error) {
	if err := normalizeSources(ctx, patch.Repos, patch.LocalFolders); err != nil {
		return Project{}, err
	}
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
	if patch.Paused != nil {
		p.Paused = *patch.Paused
	}
	if patch.DefaultModel != nil {
		p.DefaultModel = *patch.DefaultModel
	}
	if patch.CoordinatorBotID != nil {
		if err := s.checkCoordinator(id, *patch.CoordinatorBotID); err != nil {
			return Project{}, err
		}
		p.CoordinatorBotID = *patch.CoordinatorBotID
	}
	if patch.Repos != nil {
		p.Repos = *patch.Repos
	}
	if patch.LocalFolders != nil {
		p.LocalFolders = *patch.LocalFolders
	}
	p.UpdatedAt = time.Now().UTC()
	if err := s.write(p); err != nil {
		return Project{}, err
	}
	s.Changed(id)
	return p, nil
}

// Delete removes the project with its instructions, memory, files and
// routines, and takes its chats out of it. Its folders stay untouched.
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
	if err := s.store.DeleteSpaceLoops(id, time.Now().UTC()); err != nil {
		return err
	}
	if atlas := s.atlases[id]; atlas != nil {
		atlas.mu.Lock()
		defer atlas.mu.Unlock()
	}
	if err := os.RemoveAll(filepath.Join(s.root, id)); err != nil {
		return err
	}
	delete(s.atlases, id)
	s.Changed(id)
	return nil
}

func (s *Service) create(p Project) (Project, error) {
	if err := os.MkdirAll(filepath.Join(s.root, p.ID, FilesSubdir), 0o755); err != nil {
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
	return writeJSON(filepath.Join(s.root, p.ID), "project.json", p)
}

// writeJSON replaces the named file in dir whole.
func writeJSON(dir, name string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(dir, ".write-*.json")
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
	return os.Rename(temp.Name(), filepath.Join(dir, name))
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

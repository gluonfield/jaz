package projects

import (
	"cmp"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/wins/jaz/backend/internal/pathsafe"
	"github.com/wins/jaz/backend/internal/storage"
)

// Each workspace keeps a map of project id to the folder on this device its
// chats run in. The namespace predates Local projects and keeps its name so
// existing Cloud bindings survive.
const folderSettingsNamespace = "cloud_space_folders"

const (
	legacyNamespace = "projects"
	legacyListKey   = "list"
	legacyNamesKey  = "names"
)

// Folders returns the bound folders that still exist on this device.
func (s *Service) Folders(workspace string) (map[string]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	bindings, err := s.folders(workspace)
	if err != nil {
		return nil, err
	}
	for id, path := range bindings {
		if _, err := pathsafe.ExistingDir(path); err != nil {
			delete(bindings, id)
		}
	}
	return bindings, nil
}

// BindFolder runs the project's chats in path on this device; an empty path
// unbinds it. Local projects must exist; Cloud projects are checked by Cloud.
func (s *Service) BindFolder(workspace, id, path string) error {
	if path != "" {
		dir, err := pathsafe.ExistingDir(path)
		if err != nil {
			return err
		}
		path = dir
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if workspace == storage.LocalWorkspaceID {
		if _, err := s.read(id); err != nil {
			return err
		}
	}
	return s.setFolder(workspace, id, path)
}

// Workdir is where a new chat in the project runs: its bound folder, or for a
// Local project its files folder. A Cloud project without a folder has none.
func (s *Service) Workdir(workspace, id string) (string, error) {
	files := ""
	if workspace == storage.LocalWorkspaceID {
		dir, err := s.FilesDir(id)
		if err != nil {
			return "", err
		}
		files = dir
	}
	folders, err := s.Folders(workspace)
	if err != nil {
		return "", err
	}
	return cmp.Or(folders[id], files), nil
}

// AdoptFolder returns the Local project bound to path, first creating one
// named after the folder when none is.
func (s *Service) AdoptFolder(path string) (Project, error) {
	dir, err := pathsafe.ExistingDir(path)
	if err != nil {
		return Project{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	id, err := s.boundTo(dir)
	if err != nil {
		return Project{}, err
	}
	if id != "" {
		return s.read(id)
	}
	now := time.Now().UTC()
	p, err := s.create(Project{ID: newID(), Name: folderName(dir), CreatedAt: now, UpdatedAt: now})
	if err != nil {
		return Project{}, err
	}
	return p, s.setFolder(storage.LocalWorkspaceID, p.ID, dir)
}

// ProjectAt returns the Local project bound to dir, or "" when none is.
func (s *Service) ProjectAt(dir string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.boundTo(filepath.Clean(dir))
}

func (s *Service) boundTo(dir string) (string, error) {
	bindings, err := s.folders(storage.LocalWorkspaceID)
	if err != nil {
		return "", err
	}
	match := ""
	for id, path := range bindings {
		if path == dir && (match == "" || id < match) {
			match = id
		}
	}
	return match, nil
}

// FilesDir returns the files folder of an existing Local project.
func (s *Service) FilesDir(id string) (string, error) {
	dir, err := s.Dir(id)
	if err != nil {
		return "", err
	}
	files := filepath.Join(dir, filesDir)
	return files, os.MkdirAll(files, 0o755)
}

func (s *Service) folders(workspace string) (map[string]string, error) {
	bindings := map[string]string{}
	return bindings, s.loadSetting(folderSettingsNamespace, workspace, &bindings)
}

func (s *Service) setFolder(workspace, id, path string) error {
	bindings, err := s.folders(workspace)
	if err != nil {
		return err
	}
	if path == "" {
		delete(bindings, id)
	} else {
		bindings[id] = path
	}
	data, err := json.Marshal(bindings)
	if err != nil {
		return err
	}
	_, err = s.store.SaveSetting(folderSettingsNamespace, workspace, data)
	return err
}

func (s *Service) loadSetting(namespace, key string, out any) error {
	setting, err := s.store.LoadSetting(namespace, key)
	if errors.Is(err, storage.ErrSettingNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal(setting.Value, out)
}

// MigrateLegacy turns the saved folders of the folder-only project model into
// Projects bound to those folders, files their chats by project id, and then
// forgets the saved folders. A rerun after a partial migration reuses the
// projects already bound to a folder.
func (s *Service) MigrateLegacy() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var paths []string
	names := map[string]string{}
	if err := s.loadSetting(legacyNamespace, legacyListKey, &paths); err != nil {
		return err
	}
	if err := s.loadSetting(legacyNamespace, legacyNamesKey, &names); err != nil {
		return err
	}
	if len(paths) == 0 && len(names) == 0 {
		return nil
	}
	bindings, err := s.folders(storage.LocalWorkspaceID)
	if err != nil {
		return err
	}
	byPath := make(map[string]string, len(bindings))
	for id, path := range bindings {
		byPath[path] = id
	}
	start := time.Now().UTC()
	for i, path := range paths {
		if path == "" || byPath[path] != "" {
			continue
		}
		name := names[path]
		if name == "" {
			name = folderName(path)
		}
		at := start.Add(time.Duration(i) * time.Millisecond)
		p, err := s.create(Project{ID: newID(), Name: name, CreatedAt: at, UpdatedAt: at})
		if err != nil {
			return err
		}
		if err := s.setFolder(storage.LocalWorkspaceID, p.ID, path); err != nil {
			return err
		}
		byPath[path] = p.ID
	}
	err = s.eachLocalSession(func(session storage.Session) error {
		if session.ParentID != "" {
			return nil
		}
		id := byPath[session.SpaceID]
		if id == "" && session.SpaceID == "" && session.RuntimeRef != nil {
			id = byPath[cmp.Or(session.RuntimeRef.ProjectPath, session.RuntimeRef.Cwd)]
		}
		if id == "" {
			return nil
		}
		return s.store.SetThreadSpace(session.ID, id)
	})
	if err != nil {
		return err
	}
	for _, key := range []string{legacyListKey, legacyNamesKey} {
		if err := s.store.DeleteSetting(legacyNamespace, key); err != nil && !errors.Is(err, storage.ErrSettingNotFound) {
			return err
		}
	}
	return nil
}

func folderName(path string) string {
	name := filepath.Base(path)
	if name == "." || name == string(filepath.Separator) {
		return path
	}
	return name
}

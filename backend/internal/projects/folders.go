package projects

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/gitinfo"
	"github.com/gluonfield/jaz/backend/internal/pathsafe"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

// A folder's worktree mode: lazy and always run each chat on a worktree of its
// own when the folder is in a Git repository, and off runs chats in the folder.
// Agents cannot move into a worktree mid-session, so lazy makes it as the chat
// starts, as always does.
const (
	WorktreeLazy   = "lazy"
	WorktreeAlways = "always"
	WorktreeOff    = "off"
)

// LocalDevice is this device in Local projects' folders.
const LocalDevice = "local"

// maxSources caps a project's repositories and its folders, as Jaz Cloud does.
const maxSources = 100

var ErrInvalidSources = errors.New("invalid project repositories or folders")

// Each workspace kept a map of project id to the one folder on this device its
// chats ran in before projects held folders. Local bindings move into their
// projects; Cloud ones remain a fallback.
const legacyFolderNamespace = "cloud_space_folders"

const (
	legacyNamespace = "projects"
	legacyListKey   = "list"
	legacyNamesKey  = "names"
)

var segment = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)

func normalizeSources(ctx context.Context, repos *[]storage.CloudGitRepoSpec, folders *[]storage.ProjectLocalFolder) error {
	var err error
	if repos != nil {
		*repos, err = normalizeRepos(*repos)
	}
	if folders != nil && err == nil {
		*folders, err = NormalizeFolders(ctx, LocalDevice, *folders)
	}
	if folders != nil && err == nil && slices.ContainsFunc(*folders, func(f storage.ProjectLocalFolder) bool { return f.DeviceID != LocalDevice }) {
		err = fmt.Errorf("%w: a Local project's folders are on this device", ErrInvalidSources)
	}
	return err
}

// normalizeRepos checks GitHub repositories, each checked out at a distinct
// mount directory, by default its name.
func normalizeRepos(repos []storage.CloudGitRepoSpec) ([]storage.CloudGitRepoSpec, error) {
	if len(repos) > maxSources {
		return nil, fmt.Errorf("%w: at most %d repositories", ErrInvalidSources, maxSources)
	}
	out := make([]storage.CloudGitRepoSpec, 0, len(repos))
	seen := map[string]bool{}
	for _, r := range repos {
		r.Repo, r.BaseBranch = strings.TrimSpace(r.Repo), strings.TrimSpace(r.BaseBranch)
		owner, name, _ := strings.Cut(r.Repo, "/")
		r.MountDir = cmp.Or(strings.TrimSpace(r.MountDir), name)
		if !validSegment(owner) || !validSegment(name) || !validSegment(r.MountDir) {
			return nil, fmt.Errorf("%w: %q is not an owner/name repository with a plain mount directory", ErrInvalidSources, r.Repo)
		}
		repoKey, mountKey := "repo:"+strings.ToLower(r.Repo), "mount:"+strings.ToLower(r.MountDir)
		if seen[repoKey] || seen[mountKey] {
			return nil, fmt.Errorf("%w: %s repeats a repository or mount directory", ErrInvalidSources, r.Repo)
		}
		seen[repoKey], seen[mountKey] = true, true
		out = append(out, r)
	}
	return out, nil
}

func validSegment(s string) bool {
	return segment.MatchString(s) && s != "." && s != ".."
}

// NormalizeFolders checks a project's folders and completes those on device:
// each must be a directory here, is labelled by default with its name, matched
// to its GitHub repository and run on worktrees when it is a Git folder.
// Folders on other devices are left to their device. Exactly one folder is the
// default, the first unless another is.
func NormalizeFolders(ctx context.Context, device string, folders []storage.ProjectLocalFolder) ([]storage.ProjectLocalFolder, error) {
	if len(folders) > maxSources {
		return nil, fmt.Errorf("%w: at most %d folders", ErrInvalidSources, maxSources)
	}
	out := make([]storage.ProjectLocalFolder, 0, len(folders))
	seen := map[string]bool{}
	defaults := 0
	for _, f := range folders {
		f.ID, f.DeviceID = strings.TrimSpace(f.ID), cmp.Or(strings.TrimSpace(f.DeviceID), device)
		if f.ID == "" {
			f.ID = newFolderID()
		}
		if f.DeviceID == device {
			if err := completeFolder(ctx, &f); err != nil {
				return nil, err
			}
		}
		idKey, pathKey := "id:"+f.ID, "path:"+f.DeviceID+"\x00"+f.Path
		if seen[idKey] || seen[pathKey] {
			return nil, fmt.Errorf("%w: %s is listed twice", ErrInvalidSources, f.Path)
		}
		seen[idKey], seen[pathKey] = true, true
		if f.IsDefault {
			defaults++
		}
		out = append(out, f)
	}
	if defaults > 1 {
		return nil, fmt.Errorf("%w: only one folder can be the default", ErrInvalidSources)
	}
	if defaults == 0 && len(out) > 0 {
		out[0].IsDefault = true
	}
	return out, nil
}

func completeFolder(ctx context.Context, f *storage.ProjectLocalFolder) error {
	dir, err := pathsafe.ExistingDir(f.Path)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrInvalidSources, err)
	}
	isGit, remote := gitinfo.Origin(ctx, dir)
	f.Path = dir
	f.Label = cmp.Or(strings.TrimSpace(f.Label), folderName(dir))
	f.RepoSlug = ""
	if host, owner, repo := gitinfo.ParseRemote(remote); host == "github.com" {
		f.RepoSlug = owner + "/" + repo
	}
	switch f.WorktreeMode {
	case "":
		f.WorktreeMode = WorktreeOff
		if isGit {
			f.WorktreeMode = WorktreeLazy
		}
	case WorktreeLazy, WorktreeAlways, WorktreeOff:
	default:
		return fmt.Errorf("%w: worktree mode must be lazy, always or off", ErrInvalidSources)
	}
	return nil
}

// InWorktree reports whether a chat runs on a worktree of folder: a Git folder
// whose mode is not off.
func InWorktree(ctx context.Context, folder storage.ProjectLocalFolder) bool {
	return folder.WorktreeMode != WorktreeOff && gitinfo.IsWorkingTree(ctx, folder.Path)
}

type StartFolder struct {
	Path            string `json:"path"`
	DefaultWorktree *bool  `json:"default_worktree,omitempty"`
}

func (s *Service) StartFolder(ctx context.Context, id string) (*StartFolder, error) {
	folders, err := s.Folders(ctx, storage.LocalWorkspaceID, id)
	if len(folders) == 0 || err != nil {
		return nil, err
	}
	folder := folders[0]
	start := &StartFolder{Path: folder.Path}
	if gitinfo.IsWorkingTree(ctx, folder.Path) {
		start.DefaultWorktree = new(folder.WorktreeMode != WorktreeOff)
	}
	return start, nil
}

// Folders returns the project's folders on this device that exist, its default
// first. A Cloud project without any falls back to the folder it was bound to
// before projects held folders.
func (s *Service) Folders(ctx context.Context, workspace, id string) ([]storage.ProjectLocalFolder, error) {
	var folders []storage.ProjectLocalFolder
	if workspace == storage.LocalWorkspaceID {
		p, err := s.Get(id)
		if err != nil {
			return nil, err
		}
		folders = p.LocalFolders
	} else if s.CloudFolders != nil {
		var err error
		if folders, err = s.CloudFolders(ctx, workspace, id); err != nil {
			return nil, err
		}
	}
	if len(folders) == 0 && workspace != storage.LocalWorkspaceID {
		bindings, err := s.legacyFolders(workspace)
		if err != nil {
			return nil, err
		}
		if path := bindings[id]; path != "" {
			folders = []storage.ProjectLocalFolder{{Path: path, IsDefault: true, WorktreeMode: WorktreeOff}}
		}
	}
	folders = slices.DeleteFunc(slices.Clone(folders), func(f storage.ProjectLocalFolder) bool {
		_, err := pathsafe.ExistingDir(f.Path)
		return err != nil
	})
	slices.SortStableFunc(folders, func(a, b storage.ProjectLocalFolder) int {
		switch {
		case a.IsDefault == b.IsDefault:
			return 0
		case a.IsDefault:
			return -1
		}
		return 1
	})
	return folders, nil
}

// AdoptFolder returns the Local project with a folder at path, first creating
// one named after the folder when none has.
func (s *Service) AdoptFolder(ctx context.Context, path string) (Project, error) {
	folders, err := NormalizeFolders(ctx, LocalDevice, []storage.ProjectLocalFolder{{Path: path}})
	if err != nil {
		return Project{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	byPath, err := s.projectsByFolder()
	if err != nil {
		return Project{}, err
	}
	if id := byPath[folders[0].Path]; id != "" {
		return s.read(id)
	}
	now := time.Now().UTC()
	return s.create(Project{ID: newID(), Name: folders[0].Label, LocalFolders: folders, CreatedAt: now, UpdatedAt: now})
}

// ProjectAt returns the Local project with a folder at dir, or "" when none
// has.
func (s *Service) ProjectAt(dir string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	byPath, err := s.projectsByFolder()
	return byPath[filepath.Clean(dir)], err
}

// projectsByFolder maps each folder of a Local project to the project, the
// first by id when several share it.
func (s *Service) projectsByFolder() (map[string]string, error) {
	byPath := map[string]string{}
	for _, archived := range []bool{false, true} {
		list, err := s.List(archived)
		if err != nil {
			return nil, err
		}
		for _, p := range list {
			for _, f := range p.LocalFolders {
				if id := byPath[f.Path]; id == "" || p.ID < id {
					byPath[f.Path] = p.ID
				}
			}
		}
	}
	return byPath, nil
}

// FilesDir returns the files folder of an existing Local project.
func (s *Service) FilesDir(id string) (string, error) {
	dir, err := s.Dir(id)
	if err != nil {
		return "", err
	}
	files := filepath.Join(dir, FilesSubdir)
	return files, os.MkdirAll(files, 0o755)
}

func (s *Service) legacyFolders(workspace string) (map[string]string, error) {
	bindings := map[string]string{}
	return bindings, s.loadSetting(legacyFolderNamespace, workspace, &bindings)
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

func (s *Service) deleteSetting(namespace, key string) error {
	if err := s.store.DeleteSetting(namespace, key); err != nil && !errors.Is(err, storage.ErrSettingNotFound) {
		return err
	}
	return nil
}

// MigrateLegacy moves the folder each Local project was bound to into the
// project as its default folder, run in place as before, and turns the saved
// folders of the folder-only project model into Projects with those folders,
// filing their chats by project id. Each step forgets what it moved once done,
// so a rerun after a partial migration repeats only what remains.
func (s *Service) MigrateLegacy(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.migrateBindings(ctx); err != nil {
		return err
	}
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
	byPath, err := s.projectsByFolder()
	if err != nil {
		return err
	}
	start := time.Now().UTC()
	for i, path := range paths {
		if path == "" || byPath[path] != "" {
			continue
		}
		at := start.Add(time.Duration(i) * time.Millisecond)
		p, err := s.create(Project{
			ID:           newID(),
			Name:         cmp.Or(names[path], folderName(path)),
			LocalFolders: []storage.ProjectLocalFolder{legacyFolder(ctx, path)},
			CreatedAt:    at,
			UpdatedAt:    at,
		})
		if err != nil {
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
	if err := s.deleteSetting(legacyNamespace, legacyListKey); err != nil {
		return err
	}
	return s.deleteSetting(legacyNamespace, legacyNamesKey)
}

func (s *Service) migrateBindings(ctx context.Context) error {
	bindings, err := s.legacyFolders(storage.LocalWorkspaceID)
	if err != nil || len(bindings) == 0 {
		return err
	}
	for id, path := range bindings {
		p, err := s.read(id)
		if errors.Is(err, ErrNotFound) || (err == nil && len(p.LocalFolders) > 0) {
			continue
		}
		if err != nil {
			return err
		}
		p.LocalFolders = []storage.ProjectLocalFolder{legacyFolder(ctx, path)}
		if err := s.write(p); err != nil {
			return err
		}
	}
	return s.deleteSetting(legacyFolderNamespace, storage.LocalWorkspaceID)
}

// legacyFolder is the default folder of a project that ran in path before
// projects held folders; it keeps running chats in place.
func legacyFolder(ctx context.Context, path string) storage.ProjectLocalFolder {
	f := storage.ProjectLocalFolder{ID: newFolderID(), DeviceID: LocalDevice, Path: path, IsDefault: true, WorktreeMode: WorktreeOff}
	if completeFolder(ctx, &f) != nil {
		f.Label = folderName(path)
	}
	return f
}

func folderName(path string) string {
	name := filepath.Base(path)
	if name == "." || name == string(filepath.Separator) {
		return path
	}
	return name
}

func newFolderID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return "fld_" + hex.EncodeToString(b[:])
}

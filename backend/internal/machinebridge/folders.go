package machinebridge

import (
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/pathsafe"
)

type FolderAccess struct {
	Path        string     `json:"path"`
	GrantID     string     `json:"grant_id,omitempty"`
	Mode        AccessMode `json:"mode,omitempty"`
	userGranted bool
}

// Resolve the existing prefix only. A dangling link or an inaccessible
// directory has an unknown target and must still block permission checks.
func missingRoot(path string) (string, bool) {
	for name := path; name != filepath.Dir(name); name = filepath.Dir(name) {
		if _, err := os.Lstat(name); !os.IsNotExist(err) {
			return "", false
		}
		parent := filepath.Dir(name)
		if real, err := pathsafe.CanonicalDir(parent); err == nil {
			suffix, err := filepath.Rel(parent, path)
			return filepath.Join(real, suffix), err == nil
		}
	}
	return "", false
}

func (cfg ShareConfig) AvailableGrants() (available []FolderGrant, missing []string) {
	for _, grant := range cfg.Grants {
		if _, gone := missingRoot(grant.RootPath); gone {
			missing = append(missing, grant.RootPath)
		} else {
			available = append(available, grant)
		}
	}
	return available, missing
}

func resolveFolder(grants []FolderGrant, path string) (FolderAccess, error) {
	if slices.Contains(strings.Split(filepath.ToSlash(path), "/"), "..") {
		return FolderAccess{}, ErrPathOutsideGrant
	}
	dir, err := pathsafe.CanonicalDir(path)
	if err != nil {
		return FolderAccess{}, fmt.Errorf("%w: %v", ErrInvalidRequest, err)
	}
	// A second alias can enter a grant before a later link leaves it.
	// Looking only at the final path would offer to share the escaped folder.
	var parents []string
	for name, real := filepath.Clean(path), dir; name != real && name != filepath.Dir(name); {
		name = filepath.Dir(name)
		real, err = filepath.EvalSymlinks(name)
		if err != nil {
			return FolderAccess{}, fmt.Errorf("%w: %v", ErrInvalidRequest, err)
		}
		parents = append(parents, real)
	}
	access := FolderAccess{Path: dir}
	depth := 0
	for _, grant := range grants {
		root, err := pathsafe.CanonicalDir(grant.RootPath)
		if err != nil {
			root, missing := missingRoot(grant.RootPath)
			if missing && !pathsafe.Within(dir, root) && !pathsafe.Within(root, dir) &&
				!pathsafe.Within(grant.RootPath, path) && !pathsafe.Within(path, grant.RootPath) {
				continue
			}
			return FolderAccess{}, fmt.Errorf("%w: check or remove shared folder %q in Connected machines", ErrInvalidRequest, grant.RootPath)
		}
		if !pathsafe.Within(root, dir) {
			if pathsafe.Within(grant.RootPath, path) || slices.ContainsFunc(parents, func(p string) bool {
				return pathsafe.Within(root, p)
			}) {
				return FolderAccess{}, ErrSymlinkEscape
			}
			continue
		}
		if !strings.Contains(grant.ID, ".") {
			access.userGranted = true
		}
		if len(root) > depth || len(root) == depth && grant.Mode == AccessReadOnly {
			access.GrantID = grant.ID
			access.Mode = grant.Mode
			depth = len(root)
		}
	}
	return access, nil
}

func (s BridgeStatus) Folder(path string) (FolderAccess, error) {
	if path == "" {
		if len(s.Config.Grants) != 1 {
			return FolderAccess{}, nil
		}
		path = s.Config.Grants[0].RootPath
	}
	return resolveFolder(s.Config.Grants, path)
}

func (s BridgeStatus) ExecutionFolder(path, grantID, expected string) (string, error) {
	if !s.Connected || !s.Config.Enabled || !s.Config.AllowExec {
		return "", fmt.Errorf("%w: commands are unavailable on this machine", ErrAccessDenied)
	}
	access, err := s.Folder(path)
	if err != nil {
		return "", err
	}
	if access.GrantID != grantID || !access.Mode.Allows(OpWrite) || expected != "" && access.Path != expected {
		return "", fmt.Errorf("%w: check the project's folder and permissions", ErrAccessDenied)
	}
	return access.Path, nil
}

func (cfg *ShareConfig) AllowFolder(path string) error {
	access, err := resolveFolder(cfg.Grants, path)
	if err != nil {
		return err
	}
	if access.Path != path || strings.TrimSpace(path) != path {
		return fmt.Errorf("%w: folder changed, check the path again", ErrInvalidRequest)
	}
	if access.GrantID == "" {
		cfg.Grants = append(cfg.Grants, FolderGrant{RootPath: path, Mode: AccessReadWrite})
	}
	return nil
}

// Each project owns its grants independently. Only explicit user grants
// (whose generated slugs contain no dots) can replace a project's grant.
func (cfg *ShareConfig) ShareProjectFolders(project string, folders map[string]string) error {
	prefix := project + "."
	previous := make(map[string]FolderGrant)
	var next []FolderGrant
	for _, grant := range cfg.Grants {
		if strings.HasPrefix(grant.ID, prefix) {
			previous[grant.ID] = grant
		} else {
			next = append(next, grant)
		}
	}
	for _, folder := range slices.Sorted(maps.Keys(folders)) {
		path := folders[folder]
		access, err := resolveFolder(next, path)
		if err != nil {
			return err
		}
		id := prefix + folder
		grant := previous[id]
		if grant.RootPath != access.Path && grant.RootPath != path {
			grant = FolderGrant{ID: id, Mode: AccessReadWrite, Label: filepath.Base(path)}
		}
		grant.RootPath = access.Path
		if !access.userGranted || grant.Mode == AccessReadOnly {
			next = append(next, grant)
		}
	}
	cfg.Grants = next
	return nil
}

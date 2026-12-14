package machinebridge

import (
	"fmt"
	"maps"
	"path/filepath"
	"slices"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/pathsafe"
)

type FolderAccess struct {
	Path    string `json:"path"`
	GrantID string `json:"grant_id,omitempty"`
}

func ResolveFolder(grants []FolderGrant, path string) (FolderAccess, error) {
	dir, err := pathsafe.CanonicalDir(path)
	if err != nil {
		return FolderAccess{}, fmt.Errorf("%w: %v", ErrInvalidRequest, err)
	}
	access := FolderAccess{Path: dir}
	depth := 0
	for _, grant := range grants {
		root, err := filepath.EvalSymlinks(grant.RootPath)
		if err != nil {
			return FolderAccess{}, fmt.Errorf("%w: %v", ErrInvalidRequest, err)
		}
		if !pathsafe.Within(root, dir) {
			if pathsafe.Within(grant.RootPath, path) || pathsafe.Within(root, path) {
				return FolderAccess{}, ErrSymlinkEscape
			}
			continue
		}
		if len(root) > depth {
			access.GrantID = grant.ID
			depth = len(root)
		}
	}
	return access, nil
}

func (cfg *ShareConfig) AllowFolder(path string) error {
	access, err := ResolveFolder(cfg.Grants, path)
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

// ShareProjectFolders keeps a read-write grant for each folder, by ID, that a
// Cloud project has on this device, unless a grant the user made covers it,
// and revokes the project's grants for folders it no longer has. A project's
// grant is named after the project and the folder, which the slugs the user's
// grants get cannot be, so each folder owns its grant and revoking it never
// takes access from the user or another project. Whether sharing is on stays
// the user's choice.
func (cfg *ShareConfig) ShareProjectFolders(project string, folders map[string]string) error {
	prefix := project + "."
	user := slices.DeleteFunc(slices.Clone(cfg.Grants), func(g FolderGrant) bool {
		return strings.Contains(g.ID, ".")
	})
	cfg.Grants = slices.DeleteFunc(cfg.Grants, func(g FolderGrant) bool {
		folder, ok := strings.CutPrefix(g.ID, prefix)
		return ok && folders[folder] != g.RootPath
	})
	for _, folder := range slices.Sorted(maps.Keys(folders)) {
		path := folders[folder]
		access, err := ResolveFolder(user, path)
		if err != nil {
			return err
		}
		if access.GrantID != "" {
			continue
		}
		if !slices.ContainsFunc(cfg.Grants, func(g FolderGrant) bool { return g.ID == prefix+folder }) {
			cfg.Grants = append(cfg.Grants, FolderGrant{ID: prefix + folder, RootPath: path, Mode: AccessReadWrite, Label: filepath.Base(path)})
		}
	}
	return nil
}

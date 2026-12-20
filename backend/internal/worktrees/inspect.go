package worktrees

import (
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/gitinfo"
	"github.com/gluonfield/jaz/backend/internal/pathsafe"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type Inventory struct {
	FreeBytes  uint64 `json:"free_bytes"`
	FloorBytes uint64 `json:"floor_bytes"`
	Items      []Item `json:"items"`
}

type Item struct {
	Path     string `json:"path"`
	Kind     string `json:"kind"`
	Bytes    uint64 `json:"bytes"`
	Reason   string `json:"reason,omitempty"`
	Token    string `json:"token,omitempty"`
	base     string
	revision gitinfo.Revision
	identity fs.FileInfo
	digest   string
}

func (p Pruner) Inspect(ctx context.Context, root string) (Inventory, error) {
	sessions, err := allSessions(p.Store)
	if err != nil {
		return Inventory{}, err
	}
	view, err := Inspect(ctx, root, p.Workspace, sessions)
	if err != nil {
		return Inventory{}, err
	}
	for i, item := range view.Items {
		if item.Reason == "" {
			view.Items[i].Token = rand.Text()
		}
	}
	return view, nil
}

func Inspect(ctx context.Context, root, workspace string, sessions []storage.Session) (Inventory, error) {
	free, err := freeBytes(workspace)
	if err != nil {
		return Inventory{}, err
	}
	view := Inventory{FreeBytes: free, FloorBytes: freeFloor, Items: []Item{}}
	for _, name := range []string{"cache/go", "cache/npm", "cache/bun", "runs", "outputs"} {
		path := filepath.Join(workspace, stateDir, name)
		size, err := cacheBytes(ctx, path)
		if err != nil {
			return view, err
		}
		if size > 0 {
			view.Items = append(view.Items, Item{Path: path, Kind: name, Bytes: size, Reason: "Managed by Jaz"})
		}
	}
	roots := []string{workspace}
	if root != "" {
		for _, name := range []string{"bots", "chats"} {
			path := filepath.Join(root, name)
			if !pathsafe.Within(workspace, path) {
				roots = append(roots, path)
			}
		}
	}
	for _, base := range roots {
		err := filepath.WalkDir(base, func(path string, d fs.DirEntry, err error) error {
			if os.IsNotExist(err) {
				return nil
			}
			if err != nil {
				return err
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			if !d.IsDir() || path == base {
				return nil
			}
			if strings.HasPrefix(d.Name(), ".") && d.Name() != ".worktrees" {
				return fs.SkipDir
			}
			checkout := filepath.Dir(path) == filepath.Join(workspace, ".worktrees")
			if !checkout && (path == filepath.Join(base, "runs") || !legacyDirectory(base, path)) {
				return nil
			}
			item, err := inspectItem(ctx, base, path, checkout, sessions)
			if err != nil {
				return err
			}
			view.Items = append(view.Items, item)
			if checkout {
				return nil
			}
			return fs.SkipDir
		})
		if err != nil {
			return view, err
		}
	}
	slices.SortFunc(view.Items, func(a, b Item) int {
		return cmp.Or(cmp.Compare(b.Bytes, a.Bytes), strings.Compare(a.Path, b.Path))
	})
	return view, nil
}

func usingPath(s storage.Session, path string) bool {
	if s.RuntimeRef == nil {
		return false
	}
	overlaps := func(dir string) bool {
		return dir != "" && (pathsafe.Within(path, dir) || pathsafe.Within(dir, path))
	}
	if overlaps(s.RuntimeRef.Cwd) {
		return true
	}
	for _, dir := range s.RuntimeRef.AdditionalDirectories {
		if overlaps(dir.Cwd) {
			return true
		}
	}
	return false
}

func inspectItem(ctx context.Context, base, path string, checkout bool, sessions []storage.Session) (Item, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return Item{}, err
	}
	if !info.IsDir() {
		return Item{}, ErrChanged
	}
	item := Item{Path: path, base: base, identity: info}
	for _, s := range sessions {
		if active(s) && usingPath(s, path) {
			item.Reason = "In use or pinned"
			break
		}
	}
	if !checkout {
		return legacyItem(ctx, item)
	}
	item.Kind = "Worktree"
	size, err := cacheBytes(ctx, path)
	if err != nil {
		return item, err
	}
	item.Bytes = size
	record, err := readRegistration(base, path)
	if err == nil {
		item.Reason = "Thread " + record.Owner
		return item, nil
	}
	if item.Reason != "" {
		return item, nil
	}
	item.Reason = "Unmanaged checkout with local changes or unknown ownership"
	if !os.IsNotExist(err) {
		return item, nil
	}
	rev, ok := gitinfo.MergedCheckout(ctx, path, "")
	if !ok || rev.Branch != "jaz/"+filepath.Base(path) {
		return item, nil
	}
	item.Kind = "Merged legacy worktree"
	item.Reason = ""
	item.revision = rev
	return item, nil
}

func legacyDirectory(base, path string) bool {
	name := filepath.Base(path)
	return name == "node_modules" || name == "runs" || filepath.Dir(path) == filepath.Join(base, "runs")
}

func legacyItem(ctx context.Context, item Item) (Item, error) {
	path := item.Path
	item.Kind = "Legacy run"
	if filepath.Base(path) == "node_modules" {
		item.Kind = "Legacy node_modules"
	}
	sum := sha256.New()
	err := filepath.WalkDir(path, func(file string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if info.Mode().IsRegular() {
			item.Bytes += uint64(info.Size())
		}
		fmt.Fprintf(sum, "%q %d %d %d\n", file, info.Mode(), info.Size(), info.ModTime().UnixNano())
		if strings.EqualFold(d.Name(), ".git") || d.Name() == "HEAD" && d.Type().IsRegular() {
			item.Reason = "Contains repository data"
		}
		return nil
	})
	if err != nil {
		return item, err
	}
	for dir := filepath.Dir(path); ; dir = filepath.Dir(dir) {
		if pathsafe.IsGitRepo(dir) {
			if !gitinfo.UntrackedDirectory(ctx, path) {
				item.Reason = "Tracked files or Git state unavailable"
			}
			break
		}
		if filepath.Dir(dir) == dir {
			break
		}
	}
	item.digest = string(sum.Sum(nil))
	return item, nil
}

var ErrChanged = errors.New("storage changed or is in use, refresh and review again")

// Only a server-issued selection from the last inspection can be reclaimed.
func (p Pruner) Reclaim(ctx context.Context, item Item) error {
	name := filepath.Base(item.Path)
	checkout := item.revision.Head != ""
	if item.Token == "" || item.base == "" || !checkout && !legacyDirectory(item.base, item.Path) {
		return ErrChanged
	}
	rel, err := filepath.Rel(item.base, filepath.Dir(item.Path))
	if err != nil || !filepath.IsLocal(rel) {
		return ErrChanged
	}
	var parts []string
	if rel != "." {
		parts = strings.Split(rel, string(filepath.Separator))
	}
	parent, err := pathsafe.OpenDir(item.base, parts...)
	if err != nil {
		return err
	}
	defer parent.Close()
	sessions, err := allSessions(p.Store)
	if err != nil {
		return err
	}
	var ids []string
	for _, s := range sessions {
		if usingPath(s, item.Path) {
			ids = append(ids, s.ID)
		}
	}
	removed := false
	err = p.withStopped(ids, func() error {
		current, err := allSessions(p.Store)
		if err != nil {
			return err
		}
		for _, s := range current {
			if usingPath(s, item.Path) && !slices.Contains(ids, s.ID) {
				return ErrChanged
			}
		}
		defer LockCheckout(p.Workspace, item.Path)()
		fresh, err := inspectItem(ctx, item.base, item.Path, checkout, current)
		if err != nil || fresh.Reason != "" || fresh.revision != item.revision || fresh.digest != item.digest || !os.SameFile(item.identity, fresh.identity) {
			return ErrChanged
		}
		checked, err := parent.Lstat(name)
		if err != nil || !os.SameFile(item.identity, checked) {
			return ErrChanged
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if checkout {
			err = gitinfo.RemoveCleanWorktree(ctx, item.Path, item.revision)
		} else {
			err = parent.RemoveAll(name)
		}
		if err != nil {
			return err
		}
		removed = true
		return nil
	})
	if err == nil && !removed {
		return ErrChanged
	}
	return err
}

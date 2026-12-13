package worktrees

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/pathsafe"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

// A checkout name (slug or slug.N) locates a candidate. Only a matching
// working directory recorded on the bot's own worker authorizes the read.
func OpenWorkerFileRoot(workspace, botID, path string, load func(string) (storage.Session, error)) (*os.Root, string, error) {
	checkout := checkoutPath(workspace, path)
	if checkout == "" {
		return nil, "", fs.ErrNotExist
	}
	name := filepath.Base(checkout)
	slug, _, _ := strings.Cut(name, ".")
	worker, err := load(slug)
	if err != nil || worker.SourceType != storage.SourceBotWorker || worker.SourceID != botID || !ownsCheckout(worker, checkout) {
		return nil, "", fs.ErrNotExist
	}
	rel, err := filepath.Rel(checkout, path)
	if err != nil || !filepath.IsLocal(rel) || rel == "." {
		return nil, "", fs.ErrNotExist
	}
	root, err := pathsafe.OpenDir(workspace, ".worktrees", name)
	return root, rel, err
}

func ownsCheckout(worker storage.Session, checkout string) bool {
	ref := worker.RuntimeRef
	if ref == nil {
		return false
	}
	name := filepath.Base(checkout)
	if name == worker.Slug {
		return ref.Cwd == checkout && ref.ProjectPath != "" && ref.ProjectPath != checkout
	}
	for i, dir := range ref.AdditionalDirectories {
		if dir.Cwd == checkout && dir.ProjectPath != "" && name == AdditionalFolderName(worker.Slug, i) {
			return true
		}
	}
	return false
}

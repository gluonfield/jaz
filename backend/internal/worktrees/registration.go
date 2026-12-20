package worktrees

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/gluonfield/jaz/backend/internal/gitinfo"
)

const stateDir = ".jaz-storage"

var initMu sync.Mutex

func localName(name string) bool {
	return filepath.IsLocal(name) && filepath.Base(name) == name && name != "."
}

// Refuse to adopt an existing directory or follow a redirected cache root.
func managedDir(workspace string, parts ...string) (string, error) {
	initMu.Lock()
	defer initMu.Unlock()
	if workspace == "" {
		return "", errors.New("missing storage workspace")
	}
	dir, err := filepath.Abs(workspace)
	if err != nil {
		return "", err
	}
	for i, part := range append([]string{stateDir}, parts...) {
		if !localName(part) {
			return "", fmt.Errorf("invalid storage name %q", part)
		}
		dir = filepath.Join(dir, part)
		err = os.Mkdir(dir, 0700)
		if err != nil && !os.IsExist(err) {
			return "", err
		}
		info, statErr := os.Lstat(dir)
		if statErr != nil || !info.IsDir() {
			return "", fmt.Errorf("invalid storage directory %s", dir)
		}
		if i == 0 {
			marker := filepath.Join(dir, "owner")
			if err == nil {
				if err := os.WriteFile(marker, []byte("jaz\n"), 0600); err != nil {
					return "", err
				}
			} else if data, err := os.ReadFile(marker); err != nil || string(data) != "jaz\n" {
				return "", fmt.Errorf("unmanaged storage directory %s", dir)
			}
		}
	}
	return dir, nil
}

type registration struct {
	Owner    string
	Project  string
	Ticket   string
	Base     string
	Target   string
	Released string
	BoundAt  time.Time
}

func registrationPath(workspace, cwd string) string {
	return filepath.Join(workspace, stateDir, "checkouts", filepath.Base(cwd)+".json")
}

func readRegistration(workspace, cwd string) (registration, error) {
	var record registration
	data, err := os.ReadFile(registrationPath(workspace, cwd))
	if err != nil {
		return record, err
	}
	if err := json.Unmarshal(data, &record); err != nil {
		return record, err
	}
	if !localName(record.Ticket) || record.Owner == "" || record.Project == "" {
		return record, errors.New("invalid worktree registration")
	}
	return record, nil
}

func (r registration) save(workspace, cwd string) error {
	dir, err := managedDir(workspace, "checkouts")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".register-")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	err = json.NewEncoder(tmp).Encode(r)
	if err = errors.Join(err, tmp.Close()); err != nil {
		return err
	}
	path := registrationPath(workspace, cwd)
	if r.Base == "" {
		return os.Link(tmp.Name(), path)
	}
	return os.Rename(tmp.Name(), path)
}

func Create(ctx context.Context, workspace, dir, slug, base, owner string, register func(string, string) error) (string, string, error) {
	if !localName(slug) || owner == "" {
		return "", "", errors.New("missing worktree owner or invalid slug")
	}
	if err := checkRoot(workspace); err != nil {
		return "", "", err
	}
	record := registration{Owner: owner, Ticket: rand.Text()}
	cwd, project, err := gitinfo.AddRegisteredWorktree(ctx, workspace, dir, slug, base, func(cwd, project string) error {
		record.Project = project
		record.Target = gitinfo.CurrentRevision(ctx, project).Branch
		if err := record.save(workspace, cwd); err != nil {
			return err
		}
		if register != nil {
			return register(cwd, project)
		}
		return nil
	})
	if err != nil {
		return "", "", err
	}
	return cwd, project, record.bind(ctx, workspace, cwd)
}

func (r registration) bind(ctx context.Context, workspace, cwd string) error {
	rev := gitinfo.CurrentRevision(ctx, cwd)
	if rev.Branch != "jaz/"+filepath.Base(cwd) || rev.Head == "" {
		return errors.New("unexpected checkout revision")
	}
	if r.Released != "" && r.Released != rev.Head {
		return errors.New("checkout tip changed during restore")
	}
	r.Base = rev.Head
	r.Released = ""
	r.BoundAt = time.Now().UTC()
	if err := gitinfo.StampWorktreeAdoption(ctx, cwd, r.Ticket); err != nil {
		return err
	}
	return r.save(workspace, cwd)
}

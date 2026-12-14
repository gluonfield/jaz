package machinebridge

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/gluonfield/jaz-harness/executor"
)

type execDirectory struct {
	path string
	rel  string
	info os.FileInfo
}

type pairedExecPolicy struct {
	grant     grantEntry
	workspace grantEntry
	readOnly  []execDirectory
	ancestors map[string]os.FileInfo
}

func (g *PolicyGuard) pairedExecPolicy(req ExecStartRequest) (*pairedExecPolicy, error) {
	grant, err := g.entry(req.GrantID)
	if err != nil {
		return nil, err
	}
	cwd, err := grant.execDir(req.Cwd)
	if err != nil {
		return nil, err
	}
	p := &pairedExecPolicy{grant: grant, workspace: grant, ancestors: make(map[string]os.FileInfo)}
	for _, raw := range req.ReadOnlyDirs {
		if strings.TrimSpace(raw) == "" {
			return nil, fmt.Errorf("%w: empty read_only_dirs entry", ErrInvalidRequest)
		}
		dir, err := grant.execDir(raw)
		if err != nil {
			return nil, err
		}
		if slices.ContainsFunc(p.readOnly, func(existing execDirectory) bool { return existing.path == dir.path }) {
			continue
		}
		p.readOnly = append(p.readOnly, dir)
		if _, within := relWithin(dir.path, cwd.path); within {
			p.workspace.grant.Mode = AccessReadOnly
		}
		for parent := filepath.Dir(dir.rel); parent != "."; parent = filepath.Dir(parent) {
			absolute := filepath.Join(p.grant.realRoot, parent)
			if _, exists := p.ancestors[absolute]; exists {
				break
			}
			info, err := p.grant.root.Stat(parent)
			if err != nil {
				return nil, err
			}
			p.ancestors[absolute] = info
		}
	}
	p.workspace.root, err = grant.root.OpenRoot(cwd.rel)
	if err != nil {
		return nil, err
	}
	p.workspace.realRoot = cwd.path
	p.workspace.rawRoot = filepath.Join(grant.rawRoot, cwd.rel)
	p.workspace.grant.RootPath = cwd.path
	return p, nil
}

func (p *pairedExecPolicy) workspaceAccess() *executor.WorkspaceAccess {
	return &executor.WorkspaceAccess{Root: p.workspace.root, Resolve: p.resolvePath, Rename: pairedRename}
}

func (p *pairedExecPolicy) resolvePath(raw string, access executor.FileAccess) (string, error) {
	op := OpRead
	switch access {
	case executor.FileWrite:
		op = OpWrite
	case executor.FileDelete:
		op = OpDelete
	}
	path, err := p.workspace.resolve(strings.TrimSpace(raw), op)
	if err != nil {
		return "", fmt.Errorf("%w: %w", os.ErrPermission, err)
	}
	rel := filepath.FromSlash(path.RelPath)
	if access == executor.FileRead || len(p.readOnly) == 0 {
		return rel, nil
	}
	for name := rel; ; name = filepath.Dir(name) {
		info, err := p.workspace.root.Stat(name)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		if err == nil && slices.ContainsFunc(p.readOnly, func(dir execDirectory) bool { return os.SameFile(dir.info, info) }) {
			return "", fmt.Errorf("%w: %q is read-only", os.ErrPermission, raw)
		}
		if err == nil && name == rel && access == executor.FileDelete {
			for _, ancestor := range p.ancestors {
				if os.SameFile(ancestor, info) {
					return "", fmt.Errorf("%w: %q contains a read-only directory", os.ErrPermission, raw)
				}
			}
		}
		if name == "." {
			return rel, nil
		}
	}
}

func (grant grantEntry) execDir(raw string) (execDirectory, error) {
	resolved, err := grant.resolve(strings.TrimSpace(raw), OpRead)
	if err != nil {
		return execDirectory{}, err
	}
	rel, ok := relWithin(grant.realRoot, resolved.RealPath)
	if !ok {
		return execDirectory{}, ErrPathOutsideGrant
	}
	info, err := grant.root.Stat(rel)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return execDirectory{}, fmt.Errorf("%w: %v", ErrNotFound, err)
		}
		return execDirectory{}, err
	}
	if !info.IsDir() {
		return execDirectory{}, fmt.Errorf("%w: %q is not a directory", ErrInvalidRequest, raw)
	}
	return execDirectory{path: resolved.RealPath, rel: rel, info: info}, nil
}

// Shells reopen directories by name while file tools hold directory handles.
func (p *pairedExecPolicy) verifyCommandRoots() error {
	for _, entry := range []grantEntry{p.grant, p.workspace} {
		info, err := entry.root.Stat(".")
		if err != nil {
			return err
		}
		if err := verifyDirectory(entry.realRoot, info); err != nil {
			return err
		}
	}
	for _, dir := range p.readOnly {
		if err := verifyDirectory(dir.path, dir.info); err != nil {
			return err
		}
	}
	return nil
}

func verifyDirectory(path string, expected os.FileInfo) error {
	actual, err := os.Stat(path)
	if err != nil {
		return err
	}
	if !os.SameFile(actual, expected) {
		return fmt.Errorf("%w: paired directory changed", os.ErrPermission)
	}
	return nil
}

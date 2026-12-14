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

type readOnlyDir struct {
	path string
	info os.FileInfo
}

type pairedExecPolicy struct {
	guard     *PolicyGuard
	grant     grantEntry
	workspace grantEntry
	readOnly  []readOnlyDir
	ancestors map[string]os.FileInfo
}

func (g *PolicyGuard) pairedExecPolicy(req ExecStartRequest) (*pairedExecPolicy, error) {
	cwd, err := g.execDir(req.GrantID, req.Cwd)
	if err != nil {
		return nil, err
	}
	p := &pairedExecPolicy{guard: g, grant: g.grants[req.GrantID], ancestors: make(map[string]os.FileInfo)}
	p.workspace = p.grant
	for _, raw := range req.ReadOnlyDirs {
		if strings.TrimSpace(raw) == "" {
			return nil, fmt.Errorf("%w: empty read_only_dirs entry", ErrInvalidRequest)
		}
		dir, err := g.execDir(req.GrantID, raw)
		if err != nil {
			return nil, err
		}
		if slices.ContainsFunc(p.readOnly, func(existing readOnlyDir) bool { return existing.path == dir.RealPath }) {
			continue
		}
		info, err := p.grant.root.Stat(dir.RelPath)
		if err != nil {
			return nil, err
		}
		p.readOnly = append(p.readOnly, readOnlyDir{path: dir.RealPath, info: info})
		if _, containsWorkspace := relWithin(dir.RealPath, cwd.RealPath); containsWorkspace {
			p.workspace.grant.Mode = AccessReadOnly
		}
		rel, _ := relWithin(p.grant.realRoot, dir.RealPath)
		for parent := filepath.Dir(rel); parent != "."; parent = filepath.Dir(parent) {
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
	rel, _ := relWithin(p.grant.realRoot, cwd.RealPath)
	p.workspace.root, err = p.grant.root.OpenRoot(rel)
	if err != nil {
		return nil, err
	}
	p.workspace.realRoot = cwd.RealPath
	p.workspace.rawRoot = filepath.Join(p.grant.rawRoot, rel)
	p.workspace.grant.RootPath = cwd.RealPath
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
		if err == nil && slices.ContainsFunc(p.readOnly, func(dir readOnlyDir) bool { return os.SameFile(dir.info, info) }) {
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

func (g *PolicyGuard) execDir(grantID, raw string) (ResolvedPath, error) {
	resolved, err := g.Resolve(grantID, strings.TrimSpace(raw), OpRead)
	if err != nil {
		return ResolvedPath{}, err
	}
	info, err := resolved.Root.Stat(resolved.RelPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return ResolvedPath{}, fmt.Errorf("%w: %v", ErrNotFound, err)
		}
		return ResolvedPath{}, err
	}
	if !info.IsDir() {
		return ResolvedPath{}, fmt.Errorf("%w: %q is not a directory", ErrInvalidRequest, raw)
	}
	if _, ok := relWithin(resolved.Root.Name(), filepath.Clean(resolved.RealPath)); !ok {
		return ResolvedPath{}, ErrPathOutsideGrant
	}
	return resolved, nil
}

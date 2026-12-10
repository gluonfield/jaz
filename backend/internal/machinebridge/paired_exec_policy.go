package machinebridge

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/cambridgeadvancedsystems/jaz-harness/executor"
)

type pairedExecPolicy struct {
	guard     *PolicyGuard
	grant     grantEntry
	readOnly  []string
	protected []os.FileInfo
	ancestors []os.FileInfo
}

func (g *PolicyGuard) pairedExecPolicy(req ExecStartRequest) (*pairedExecPolicy, string, error) {
	cwd, err := g.execDir(req.GrantID, req.Cwd)
	if err != nil {
		return nil, "", err
	}
	p := &pairedExecPolicy{guard: g, grant: g.grants[req.GrantID]}
	for _, raw := range req.ReadOnlyDirs {
		if strings.TrimSpace(raw) == "" {
			return nil, "", fmt.Errorf("%w: empty read_only_dirs entry", ErrInvalidRequest)
		}
		dir, err := g.execDir(req.GrantID, raw)
		if err != nil {
			return nil, "", err
		}
		if slices.Contains(p.readOnly, dir.RealPath) {
			continue
		}
		p.readOnly = append(p.readOnly, dir.RealPath)
		info, err := p.grant.root.Stat(dir.RelPath)
		if err != nil {
			return nil, "", err
		}
		p.protected = append(p.protected, info)
		rel, _ := relWithin(p.grant.realRoot, dir.RealPath)
		for parent := filepath.Dir(rel); parent != "."; parent = filepath.Dir(parent) {
			info, err := p.grant.root.Stat(parent)
			if err != nil {
				return nil, "", err
			}
			p.ancestors = append(p.ancestors, info)
		}
	}
	return p, cwd.RealPath, nil
}

func (p *pairedExecPolicy) workspaceAccess() *executor.WorkspaceAccess {
	return &executor.WorkspaceAccess{Root: p.grant.root, Resolve: p.resolvePath, Rename: pairedRename}
}

func (p *pairedExecPolicy) resolvePath(raw string, access executor.FileAccess) (string, error) {
	op := OpRead
	switch access {
	case executor.FileWrite:
		op = OpWrite
	case executor.FileDelete:
		op = OpDelete
	}
	path, err := p.guard.Resolve(p.grant.grant.ID, strings.TrimSpace(raw), op)
	if err != nil {
		return "", fmt.Errorf("%w: %w", os.ErrPermission, err)
	}
	if access == executor.FileRead || len(p.protected) == 0 {
		return filepath.FromSlash(path.RelPath), nil
	}
	rel := filepath.FromSlash(path.RelPath)
	for name := rel; ; name = filepath.Dir(name) {
		info, err := p.grant.root.Stat(name)
		if err == nil && containsFile(p.protected, info) {
			return "", fmt.Errorf("%w: %q is read-only", os.ErrPermission, raw)
		}
		if err == nil && name == rel && access == executor.FileDelete && containsFile(p.ancestors, info) {
			return "", fmt.Errorf("%w: %q contains a read-only directory", os.ErrPermission, raw)
		}
		if name == "." {
			return rel, nil
		}
	}
}

func containsFile(list []os.FileInfo, info os.FileInfo) bool {
	return slices.ContainsFunc(list, func(other os.FileInfo) bool {
		return os.SameFile(info, other)
	})
}

//go:build linux || windows

package machinebridge

import (
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/cambridgeadvancedsystems/jaz-harness/executor/execserver"
	"github.com/google/uuid"
)

const pairedContainerWorkspace = "/workspace"

func (p *pairedExecPolicy) commandPolicy(ctx context.Context) (*execserver.CommandPolicy, func() error, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	root := p.grant.realRoot
	if runtime.GOOS == "windows" && len(filepath.VolumeName(root)) != 2 {
		return nil, nil, fmt.Errorf("%w: a local Windows drive is required", ErrUnsupportedCapability)
	}
	config, err := os.MkdirTemp("", "jaz-paired-shell-")
	if err != nil {
		return nil, nil, err
	}
	engine, err := findPairedContainerEngine(ctx, config)
	if err != nil {
		_ = os.RemoveAll(config)
		return nil, nil, fmt.Errorf("%w: %v", ErrUnsupportedCapability, err)
	}
	resolvedConfig, err := filepath.EvalSymlinks(config)
	if err != nil {
		_ = os.RemoveAll(config)
		return nil, nil, err
	}
	for _, protected := range []string{resolvedConfig, engine.path} {
		if _, within := relWithin(root, protected); within {
			_ = os.RemoveAll(config)
			return nil, nil, fmt.Errorf("%w: grant contains paired shell runtime files", ErrUnsupportedCapability)
		}
	}
	profilePath := filepath.Join(config, "seccomp.json")
	if err := writePairedSeccomp(profilePath, p.grant.grant.Mode.Allows(OpDelete) && len(p.readOnly) == 0); err != nil {
		_ = os.RemoveAll(config)
		return nil, nil, err
	}
	args := []string{
		"container", "create", "--pull=never", "--interactive",
		"--network=none", "--cap-drop=ALL", "--security-opt=no-new-privileges",
		"--security-opt", "seccomp=" + profilePath, "--read-only", "--no-healthcheck",
		"--init", "--log-driver=none", "--pids-limit=256",
		"--tmpfs", "/tmp:rw,nosuid,nodev,mode=1777",
		"--env", "HOME=" + pairedContainerWorkspace, "--env", "TMPDIR=/tmp",
		"--entrypoint", "/bin/sh",
	}
	rootReadOnly := slices.ContainsFunc(p.readOnly, func(dir readOnlyDir) bool { return dir.path == root })
	args = append(args, "--mount", pairedBindMount(root, pairedContainerWorkspace, rootReadOnly))
	if !rootReadOnly {
		for _, dir := range p.readOnly {
			rel, _ := relWithin(root, dir.path)
			args = append(args, "--mount", pairedBindMount(dir.path, path.Join(pairedContainerWorkspace, rel), true))
		}
	}

	session := &pairedContainerSession{engine: engine, args: args, containers: make(map[string]struct{})}
	return &execserver.CommandPolicy{
		Prepare: func(cmd *exec.Cmd, env map[string]string) error {
			cwd, err := p.containerWorkingDir(cmd.Dir)
			if err != nil {
				return err
			}
			return session.prepare(cmd, cwd, env)
		},
		Wait: session.wait,
	}, session.close, nil
}

func (p *pairedExecPolicy) containerWorkingDir(rawCwd string) (string, error) {
	if err := verifyPairedMount(p.grant.realRoot, p.grant.root, "."); err != nil {
		return "", err
	}
	for _, dir := range p.readOnly {
		info, err := os.Stat(dir.path)
		if err != nil {
			return "", err
		}
		if !os.SameFile(dir.info, info) {
			return "", fmt.Errorf("%w: read-only directory changed", os.ErrPermission)
		}
	}
	cwd, err := p.guard.execDir(p.grant.grant.ID, rawCwd)
	if err != nil {
		return "", err
	}
	rel, ok := relWithin(p.grant.realRoot, cwd.RealPath)
	if !ok {
		return "", ErrPathOutsideGrant
	}
	return path.Join(pairedContainerWorkspace, rel), nil
}

// The harness starts the prepared docker client after admitting the command.
// Keep created containers owned by the session in case admission never happens.
type pairedContainerSession struct {
	engine pairedContainerEngine
	args   []string

	mu         sync.Mutex
	closed     bool
	containers map[string]struct{}
}

func (s *pairedContainerSession) prepare(cmd *exec.Cmd, cwd string, env map[string]string) error {
	name := "jaz-paired-" + uuid.NewString()
	args := append(slices.Clone(s.args), "--name", name, "--workdir", cwd)
	for _, key := range []string{"LANG", "TERM"} {
		if value, ok := env[key]; ok && !strings.ContainsRune(value, 0) {
			args = append(args, "--env", key+"="+value)
		}
	}
	args = append(args, s.engine.image)
	if len(cmd.Args) == 3 && ((cmd.Args[0] == "/bin/sh" && cmd.Args[1] == "-lc") ||
		(cmd.Args[0] == "cmd.exe" && cmd.Args[1] == "/C")) {
		args = append(args, "-c", cmd.Args[2])
	} else {
		args = append(args, "-c", `exec "$@"`, "sh")
		args = append(args, cmd.Args...)
	}
	if err := s.create(name, args); err != nil {
		return err
	}
	wrapped := s.engine.command(context.Background(), "container", "start", "--attach", "--interactive", name)
	cmd.Path, cmd.Args, cmd.Env, cmd.Dir, cmd.Err = wrapped.Path, wrapped.Args, wrapped.Env, "", wrapped.Err
	return nil
}

func (s *pairedContainerSession) create(name string, args []string) error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return ErrDeviceOffline
	}
	if len(s.containers) >= execserver.DefaultMaxProcesses {
		s.mu.Unlock()
		return fmt.Errorf("%w: too many isolated paired commands", ErrConflict)
	}
	s.containers[name] = struct{}{}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	err := s.engine.command(ctx, args...).Run()
	cancel()
	s.mu.Unlock()
	if err != nil {
		return errors.Join(fmt.Errorf("create isolated paired command: %w", err), s.remove(name))
	}
	return nil
}

func (s *pairedContainerSession) wait(cmd *exec.Cmd) error {
	return errors.Join(cmd.Wait(), s.remove(cmd.Args[len(cmd.Args)-1]))
}

func (s *pairedContainerSession) remove(names ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := s.engine.command(ctx, append([]string{"container", "rm", "--force"}, names...)...).Run(); err != nil {
		args := []string{"container", "ls", "--all", "--quiet"}
		for _, name := range names {
			args = append(args, "--filter", "name=^/"+name+"$")
		}
		remaining, inspectErr := s.engine.command(ctx, args...).Output()
		if inspectErr != nil || len(remaining) != 0 {
			return fmt.Errorf("remove isolated paired command: %w", err)
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, name := range names {
		delete(s.containers, name)
	}
	return nil
}

func (s *pairedContainerSession) close() error {
	s.mu.Lock()
	s.closed = true
	names := slices.Collect(maps.Keys(s.containers))
	s.mu.Unlock()
	if len(names) > 0 {
		if err := s.remove(names...); err != nil {
			return err
		}
	}
	return os.RemoveAll(s.engine.config)
}

func pairedBindMount(source, target string, readOnly bool) string {
	fields := []string{"type=bind", "source=" + source, "target=" + target, "bind-recursive=disabled"}
	if readOnly {
		fields = append(fields, "readonly")
	}
	var value strings.Builder
	w := csv.NewWriter(&value)
	_ = w.Write(fields)
	w.Flush()
	return strings.TrimSuffix(value.String(), "\n")
}

func verifyPairedMount(hostPath string, root *os.Root, relative string) error {
	actual, err := os.Stat(hostPath)
	if err != nil {
		return err
	}
	expected, err := root.Stat(relative)
	if err != nil {
		return err
	}
	if !os.SameFile(actual, expected) {
		return fmt.Errorf("%w: grant directory changed", os.ErrPermission)
	}
	return nil
}

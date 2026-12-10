package machinebridge

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

const seatbelt = "/usr/bin/sandbox-exec"

func pairedExecAvailable() bool {
	info, err := os.Stat(seatbelt)
	return err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0o111 != 0
}

func (p *pairedExecPolicy) commandPreparer() (func(*exec.Cmd, map[string]string) error, error) {
	if !pairedExecAvailable() {
		return nil, fmt.Errorf("%w: macOS sandbox unavailable", ErrUnsupportedCapability)
	}
	root := p.grant.realRoot
	var profile strings.Builder
	profile.WriteString(`(version 1)
(deny default)
(allow process-exec process-fork)
(deny syscall-unix (syscall-number SYS_setsid SYS_setpgid SYS_posix_spawn))
(allow process-info* signal (target same-sandbox))
(allow file-read* (literal "/" "/dev/null" "/dev/urandom" "/private/var/select/sh"))
(allow file-read* (subpath "/bin") (subpath "/sbin") (subpath "/usr/bin") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/usr/local/bin") (subpath "/usr/local/lib") (subpath "/System/Library") (subpath "/Applications") (subpath "/Library/Developer/CommandLineTools") (subpath "/opt/homebrew/Cellar") (subpath "/opt/homebrew/bin") (subpath "/opt/homebrew/lib") (subpath "/opt/homebrew/opt"))
(allow file-write-data (literal "/dev/null") (vnode-type CHARACTER-DEVICE))
(allow file-read* file-write* (subpath (param "ROOT")))
(deny file-write-unlink (literal (param "ROOT")))
`)
	args := []string{"sandbox-exec", "-D", "ROOT=" + root}
	if !p.grant.grant.Mode.Allows(OpDelete) {
		profile.WriteString("(deny file-write-unlink)\n")
	}
	parents := make(map[string]bool)
	for i, dir := range p.readOnly {
		key := fmt.Sprintf("READ_ONLY_%d", i)
		args = append(args, "-D", key+"="+dir)
		fmt.Fprintf(&profile, "(deny file-write* (subpath (param %q)))\n", key)
		for parent := filepath.Dir(dir); parent != root; parent = filepath.Dir(parent) {
			if dir == root || parents[parent] {
				break
			}
			key = fmt.Sprintf("PARENT_%d", len(parents))
			parents[parent] = true
			args = append(args, "-D", key+"="+parent)
			fmt.Fprintf(&profile, "(deny file-write-unlink (literal (param %q)))\n", key)
		}
	}
	args = append(args, "-p", profile.String())
	env := allowedPairedEnv(os.Environ(), root)
	return func(cmd *exec.Cmd, overrides map[string]string) error {
		if cmd.Err != nil {
			return cmd.Err
		}
		grant, err := os.Stat(root)
		if err != nil {
			return err
		}
		opened, err := p.grant.root.Stat(".")
		if err != nil {
			return err
		}
		if !os.SameFile(grant, opened) {
			return fmt.Errorf("%w: grant directory changed", os.ErrPermission)
		}
		argv := append([]string{cmd.Path}, cmd.Args[1:]...)
		if cmd.Path == "/bin/sh" && len(argv) == 3 && argv[1] == "-lc" {
			argv[1] = "-c"
		}
		cmd.Path = seatbelt
		cmd.Args = append(append([]string(nil), args...), argv...)
		cmd.Env = append([]string(nil), env...)
		for key, value := range overrides {
			if pairedEnvKey(key) && !strings.ContainsRune(value, '\x00') {
				cmd.Env = append(cmd.Env, key+"="+value)
			}
		}
		return nil
	}, nil
}

func allowedPairedEnv(env []string, root string) []string {
	out := make([]string, 0, len(env))
	for _, entry := range env {
		key, _, _ := strings.Cut(entry, "=")
		if pairedEnvKey(key) {
			out = append(out, entry)
		}
	}
	return append(out, "HOME="+root, "TMPDIR="+root)
}

func pairedEnvKey(key string) bool {
	switch key {
	case "PATH", "TERM", "LANG":
		return true
	}
	return strings.HasPrefix(key, "LC_") && !strings.ContainsAny(key, "=\x00")
}

func pairedRename(oldDir *os.Root, oldName string, newDir *os.Root, newName string) error {
	oldFile, err := oldDir.Open(".")
	if err != nil {
		return err
	}
	defer oldFile.Close()
	newFile, err := newDir.Open(".")
	if err != nil {
		return err
	}
	defer newFile.Close()
	return unix.Renameat(int(oldFile.Fd()), oldName, int(newFile.Fd()), newName)
}

func waitPairedCommand(cmd *exec.Cmd) error {
	pid := cmd.Process.Pid
	err := waitForProcessExit(pid)
	// The unreaped group leader still owns this PID when descendants are killed.
	_ = unix.Kill(-pid, unix.SIGKILL)
	return errors.Join(err, cmd.Wait())
}

func waitForProcessExit(pid int) error {
	syscall.ForkLock.RLock()
	queue, err := unix.Kqueue()
	if err == nil {
		unix.CloseOnExec(queue)
	}
	syscall.ForkLock.RUnlock()
	if err != nil {
		return err
	}
	defer unix.Close(queue)
	change := unix.Kevent_t{Ident: uint64(pid), Filter: unix.EVFILT_PROC, Flags: unix.EV_ADD | unix.EV_ONESHOT, Fflags: unix.NOTE_EXIT}
	var events [1]unix.Kevent_t
	for {
		_, err := unix.Kevent(queue, []unix.Kevent_t{change}, events[:], nil)
		if errors.Is(err, unix.EINTR) {
			continue
		}
		if err != nil {
			return err
		}
		if events[0].Flags&unix.EV_ERROR == 0 || events[0].Data == int64(unix.ESRCH) {
			return nil
		}
		return unix.Errno(events[0].Data)
	}
}

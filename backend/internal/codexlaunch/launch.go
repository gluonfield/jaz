package codexlaunch

import (
	"context"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strings"
	"syscall"
)

const nativeExecutableEnv = "JAZ_CODEX_EXECUTABLE"

// skills/list reads the startup flags, while thread creation and resume replace
// the features table. Codex still accepts connectors as an alias for apps.
func DisabledFeatures() []string {
	return []string{"apps", "connectors", "plugins", "remote_plugin"}
}

func Wrap(env map[string]string) error {
	native := env["CODEX_PATH"]
	if native == "" {
		return nil
	}
	proxy, err := os.Executable()
	if err != nil {
		return err
	}
	env[nativeExecutableEnv] = native
	env["CODEX_PATH"] = proxy
	return nil
}

func AppServerArgs(overrides ...string) []string {
	args := append([]string{"app-server"}, overrides...)
	for _, name := range DisabledFeatures() {
		args = append(args, "-c", "features."+name+"=false")
	}
	return args
}

func Enabled(args []string) bool {
	if os.Getenv(nativeExecutableEnv) == "" || len(args) == 0 {
		return false
	}
	return args[0] == "app-server" || slices.Equal(args, []string{"debug", "models", "--bundled"})
}

func Run(ctx context.Context, args []string) error {
	appServer := args[0] == "app-server"
	if appServer {
		args = AppServerArgs(args[1:]...)
	}
	cmd := exec.CommandContext(ctx, os.Getenv(nativeExecutableEnv), args...)
	if cmd.Err != nil {
		return cmd.Err
	}
	cmd.Env = slices.DeleteFunc(os.Environ(), func(entry string) bool {
		name, _, _ := strings.Cut(entry, "=")
		switch name {
		case brokerURLEnv, brokerTokenEnv, nativeExecutableEnv, "CODEX_PATH":
			return true
		default:
			return false
		}
	})
	if appServer && os.Getenv(brokerURLEnv) != "" {
		return runWithBroker(ctx, cmd)
	}
	if runtime.GOOS != "windows" {
		return syscall.Exec(cmd.Path, cmd.Args, cmd.Env)
	}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	return cmd.Run()
}

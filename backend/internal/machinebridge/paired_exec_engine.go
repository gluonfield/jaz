//go:build linux || windows

package machinebridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"
)

type pairedContainerEngine struct {
	path, endpoint, config, image string
}

func pairedExecAvailable() bool {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	config, err := os.MkdirTemp("", "jaz-paired-probe-")
	if err != nil {
		return false
	}
	defer os.RemoveAll(config)
	_, err = findPairedContainerEngine(ctx, config)
	return err == nil
}

func findPairedContainerEngine(ctx context.Context, config string) (pairedContainerEngine, error) {
	image := os.Getenv("JAZ_PAIRED_SHELL_IMAGE")
	if image == "" {
		return pairedContainerEngine{}, errors.New("JAZ_PAIRED_SHELL_IMAGE is unset")
	}
	docker, err := exec.LookPath("docker")
	if err != nil {
		return pairedContainerEngine{}, err
	}
	docker, err = filepath.EvalSymlinks(docker)
	if err != nil {
		return pairedContainerEngine{}, err
	}
	engine := pairedContainerEngine{path: docker, config: config}
	engine.endpoint = "npipe:////./pipe/dockerDesktopLinuxEngine"
	if runtime.GOOS == "linux" {
		engine.endpoint = fmt.Sprintf("unix:///run/user/%d/docker.sock", os.Getuid())
	}
	var info struct {
		OSType          string
		OperatingSystem string
		SecurityOptions []string
	}
	err = engine.inspect(ctx, &info, "info", "--format", "{{json .}}")
	if err != nil {
		return pairedContainerEngine{}, fmt.Errorf("probe paired shell engine: %w", err)
	}
	if info.OSType != "linux" ||
		(runtime.GOOS == "windows" && info.OperatingSystem != "Docker Desktop") ||
		(runtime.GOOS == "linux" && !slices.Contains(info.SecurityOptions, "name=rootless")) ||
		!slices.ContainsFunc(info.SecurityOptions, func(s string) bool { return strings.HasPrefix(s, "name=seccomp,") }) {
		return pairedContainerEngine{}, errors.New("a local Linux engine with seccomp is required (rootless Docker on Linux or Docker Desktop on Windows)")
	}
	var imageInfo struct {
		ID     string
		Config struct {
			Volumes map[string]struct{}
		}
	}
	if err := engine.inspect(ctx, &imageInfo, "image", "inspect", "--format", "{{json .}}", "--", image); err != nil {
		return pairedContainerEngine{}, fmt.Errorf("inspect paired shell image: %w", err)
	}
	if !strings.HasPrefix(imageInfo.ID, "sha256:") || len(imageInfo.Config.Volumes) != 0 {
		return pairedContainerEngine{}, errors.New("paired shell image must be local and declare no Docker volumes")
	}
	engine.image = imageInfo.ID
	return engine, nil
}

func (e pairedContainerEngine) command(ctx context.Context, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, e.path, append([]string{"--host", e.endpoint, "--config", e.config}, args...)...)
	cmd.Env = []string{}
	return cmd
}

func (e pairedContainerEngine) inspect(ctx context.Context, result any, args ...string) error {
	body, err := e.command(ctx, args...).Output()
	if err != nil {
		return err
	}
	return json.Unmarshal(body, result)
}

package runtimefiles

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type Layout struct {
	Root     string
	Sessions string
	Chats    string
	Canvases string
	Atlases  string
	// ViewStates holds what each plugin view saved for a thread.
	ViewStates       string
	Workspaces       string
	DefaultWorkspace string
	// Bots holds each bot's own permanent directory, named after its id.
	Bots string
	// Projects holds each Local project's record, instructions, memory and files.
	Projects   string
	UserSkills string
	// Plugins holds installed plugins: folders of skills and the views they show.
	Plugins           string
	Automations       string
	Connections       string
	Ingest            string
	ACPCodexHome      string
	ACPClaudeConfig   string
	ACPKimiHome       string
	ACPOpenCodeConfig string
}

func New(root string) Layout {
	root = strings.TrimSpace(root)
	return Layout{
		Root:              root,
		Sessions:          filepath.Join(root, "sessions"),
		Chats:             filepath.Join(root, "chats"),
		Canvases:          filepath.Join(root, "canvases"),
		Atlases:           filepath.Join(root, "atlases"),
		ViewStates:        filepath.Join(root, "view-state"),
		Workspaces:        filepath.Join(root, "workspaces"),
		DefaultWorkspace:  filepath.Join(root, "workspaces", "default"),
		Bots:              filepath.Join(root, "bots"),
		Projects:          filepath.Join(root, "projects"),
		UserSkills:        filepath.Join(root, "skills"),
		Plugins:           filepath.Join(root, "plugins"),
		Automations:       filepath.Join(root, "automations"),
		Connections:       filepath.Join(root, "connections"),
		Ingest:            filepath.Join(root, "ingest"),
		ACPCodexHome:      filepath.Join(root, "acp", "codex-home"),
		ACPClaudeConfig:   filepath.Join(root, "acp", "claude"),
		ACPKimiHome:       filepath.Join(root, "acp", "kimi"),
		ACPOpenCodeConfig: filepath.Join(root, "acp", "opencode"),
	}
}

func Ensure(root string) (Layout, error) {
	layout := New(root)
	if layout.Root == "" {
		return Layout{}, fmt.Errorf("runtime root is empty")
	}
	for _, dir := range []string{
		layout.Root,
		layout.Sessions,
		layout.Chats,
		layout.Workspaces,
		layout.DefaultWorkspace,
		layout.UserSkills,
		layout.Automations,
	} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return Layout{}, err
		}
	}
	for _, dir := range []string{
		layout.ACPCodexHome,
		layout.ACPClaudeConfig,
		layout.ACPKimiHome,
		layout.ACPOpenCodeConfig,
		layout.Connections,
		layout.Ingest,
	} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return Layout{}, err
		}
	}
	return layout, nil
}

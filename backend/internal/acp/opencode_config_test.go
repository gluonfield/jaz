package acp

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func (m *Manager) openCodeTestEnv(t *testing.T, cfg AgentConfig) (map[string]string, error) {
	t.Helper()
	env, err := m.processEnvPrepared(AgentOpenCode, cfg)
	if err != nil {
		return nil, err
	}
	cleanup, err := m.configureOpenCode(env, cfg, "")
	t.Cleanup(cleanup)
	return env, err
}

func TestOpenCodeFailedLaunchRemovesOnlyItsOwnInstructions(t *testing.T) {
	root := t.TempDir()
	manager := NewManager(nil, Config{Root: root}, nil)
	cfg := AgentConfig{Command: filepath.Join(root, "missing-agent")}
	env, err := manager.processEnvPrepared(AgentOpenCode, cfg)
	if err != nil {
		t.Fatal(err)
	}
	profile := env["OPENCODE_CONFIG_DIR"]
	legacy := filepath.Join(profile, "jaz-instructions.md")
	if err := os.WriteFile(legacy, []byte("another process"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := manager.openConn(context.Background(), AgentOpenCode, cfg, env, root, "private instructions", nil); err == nil {
		t.Fatal("missing executable started")
	}
	files, err := os.ReadDir(profile)
	if err != nil || len(files) != 1 || files[0].Name() != "jaz-instructions.md" {
		t.Fatalf("files after failed launch = %v, %v", files, err)
	}
	data, err := os.ReadFile(legacy)
	if err != nil || string(data) != "another process" {
		t.Fatalf("another process's file changed: %q, %v", data, err)
	}
}

func TestOpenCodeExplicitConfigKeepsItsInstructions(t *testing.T) {
	root := t.TempDir()
	manager := NewManager(nil, Config{Root: root}, nil)
	custom := `{"instructions":["user.md"],"model":"native/model"}`
	cfg := AgentConfig{Env: map[string]string{"OPENCODE_CONFIG_CONTENT": custom}}
	env, err := manager.processEnvPrepared(AgentOpenCode, cfg)
	if err != nil {
		t.Fatal(err)
	}
	cleanup, err := manager.configureOpenCode(env, cfg, "Jaz instructions")
	if err != nil {
		t.Fatal(err)
	}
	defer cleanup()
	var configured openCodeConfigContent
	if err := json.Unmarshal([]byte(env["OPENCODE_CONFIG_CONTENT"]), &configured); err != nil {
		t.Fatal(err)
	}
	if configured.Model != "native/model" || len(configured.Instructions) != 2 || configured.Instructions[0] != "user.md" {
		t.Fatalf("explicit configuration lost original settings: %#v", configured)
	}
	if data, err := os.ReadFile(configured.Instructions[1]); err != nil || string(data) != "Jaz instructions\n" {
		t.Fatalf("startup instructions = %q, %v", data, err)
	}
	cleanup()
	files, err := os.ReadDir(env["OPENCODE_CONFIG_DIR"])
	if err != nil || len(files) != 0 {
		t.Fatalf("explicit configuration created unused files: %v, %v", files, err)
	}
}

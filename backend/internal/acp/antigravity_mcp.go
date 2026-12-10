package acp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"unicode/utf8"
)

// The native profile supplies always-on instructions and keeps MCP servers lazy.
func (m *Manager) antigravityLaunchProfile(ctx context.Context, cwd, policy, instructions string, env map[string]string, cfg *AgentConfig, auth *cloudLaunchAuth) (string, *cloudLaunchAuth, error) {
	if cfg.URL != "" || (runtime.GOOS == "windows" && instructions == "") {
		return "", auth, nil
	}
	const appDirDefault = "antigravity-cli"
	args := &cfg.Args
	if cfg.ManagedAdapter != "" {
		args = &cfg.ManagedAdapterArgs
	}
	appDir := antigravityFlagValue(*args, appDirDefault, "--app-data-dir", "--app_data_dir")
	cliDir := antigravityFlagValue(*args, "", "--cli_dir_name")
	// The cache and shared conversations must resolve to the same native
	// app-data directory. Keep the ACP path for unsupported profile layouts.
	if !filepath.IsLocal(appDir) || filepath.Base(appDir) != appDir || appDir == "config" ||
		cliDir != "" || auth != nil && appDir != appDirDefault {
		if instructions != "" {
			return "", nil, fmt.Errorf("Antigravity profile layout cannot carry Jaz startup instructions")
		}
		return "", auth, nil
	}
	servers, err := sessionHTTPMCPServers(ctx, m.cfg.MCPServers, policy)
	if err != nil {
		return "", auth, fmt.Errorf("load Antigravity MCP servers: %w", err)
	}
	if len(servers) == 0 && instructions == "" {
		return "", auth, nil
	}
	source := antigravityFlagValue(*args, filepath.Join(env["HOME"], ".gemini"), "--gemini-dir", "--gemini_dir")
	if !filepath.IsAbs(source) {
		source = filepath.Join(cwd, source)
	}
	if auth != nil {
		source, err = auth.antigravityProfile(m.cfg.Root)
		if err != nil {
			return "", auth, err
		}
	}
	view, err := writeAntigravityProfile(m.cfg.Root, source, appDir, servers, instructions)
	if err != nil {
		return "", auth, fmt.Errorf("prepare Antigravity session profile: %w", err)
	}
	if auth == nil {
		*args = append(slices.Clone(*args), "--gemini-dir", view)
	} else {
		scoped := *auth
		scoped.antigravityDir = view
		auth = &scoped
	}
	return view, auth, nil
}

func antigravityFlagValue(args []string, fallback string, names ...string) string {
	for i, arg := range args {
		flag, value, assigned := strings.Cut(arg, "=")
		if !slices.Contains(names, flag) {
			continue
		}
		if !assigned && i+1 < len(args) {
			value = args[i+1]
		}
		fallback = value
	}
	return fallback
}

func writeAntigravityProfile(root, source, appDir string, servers []httpMCPServer, instructions string) (_ string, err error) {
	source, err = filepath.Abs(source)
	if err != nil {
		return "", err
	}
	const configDir = "config"
	const catalog = "mcp_config.json"
	const rulesDir = "rules"
	parent := filepath.Join(root, "acp")
	if err := os.MkdirAll(parent, 0o700); err != nil {
		return "", err
	}
	view, err := os.MkdirTemp(parent, "antigravity-mcp-")
	if err != nil {
		return "", err
	}
	defer func() {
		if err != nil {
			removeAntigravityProfile(view)
		}
	}()
	// Keep native conversation storage shared across restarts and give each
	// process its own MCP schema cache.
	if err := os.MkdirAll(filepath.Join(source, appDir, "conversations"), 0o700); err != nil {
		return "", err
	}
	excludeConfig := []string{catalog}
	if instructions != "" {
		excludeConfig = append(excludeConfig, rulesDir)
	}
	for _, dir := range []struct {
		name    string
		exclude []string
	}{
		{"", []string{configDir, appDir}},
		{configDir, excludeConfig},
		{appDir, []string{"mcp"}},
	} {
		if err := linkAntigravityProfile(filepath.Join(source, dir.name), filepath.Join(view, dir.name), dir.exclude); err != nil {
			return "", err
		}
	}
	data, err := antigravityMCPConfig(filepath.Join(source, configDir, catalog), servers)
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(view, configDir, catalog), data, 0o600); err != nil {
		return "", err
	}
	if instructions != "" {
		rules := filepath.Join(configDir, rulesDir)
		if err := linkAntigravityProfile(filepath.Join(source, rules), filepath.Join(view, rules), nil); err != nil {
			return "", err
		}
		if err := writeAntigravitySessionRules(filepath.Join(view, rules), instructions); err != nil {
			return "", err
		}
	}
	return view, nil
}

func writeAntigravitySessionRules(dir, instructions string) error {
	const header = "---\ntrigger: always_on\ndescription: Jaz session context\n---\n\n"
	const ruleBodyLimit = 24000 - len(header)
	for part := 0; instructions != ""; part++ {
		end := min(len(instructions), ruleBodyLimit)
		if end < len(instructions) {
			if paragraph := strings.LastIndex(instructions[:end], "\n\n"); paragraph >= end/2 {
				end = paragraph + 2
			} else {
				for !utf8.RuneStart(instructions[end]) {
					end--
				}
			}
		}
		file, err := os.CreateTemp(dir, fmt.Sprintf("jaz-session-%03d-*.md", part))
		if err != nil {
			return err
		}
		_, err = file.WriteString(header + instructions[:end])
		if err := errors.Join(err, file.Close()); err != nil {
			return err
		}
		instructions = instructions[end:]
	}
	return nil
}

func removeAntigravityProfile(dir string) {
	if dir != "" {
		_ = os.RemoveAll(dir)
	}
}

func closeAntigravityProfile(cancel context.CancelFunc, exited <-chan struct{}, dir string) context.CancelFunc {
	remove := sync.OnceFunc(func() {
		<-exited
		removeAntigravityProfile(dir)
	})
	return func() {
		cancel()
		remove()
	}
}

func linkAntigravityProfile(source, target string, exclude []string) error {
	if err := os.MkdirAll(target, 0o700); err != nil {
		return err
	}
	entries, err := os.ReadDir(source)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if name := entry.Name(); !slices.Contains(exclude, name) {
			if err := os.Symlink(filepath.Join(source, name), filepath.Join(target, name)); err != nil {
				return err
			}
		}
	}
	return nil
}

func antigravityMCPConfig(path string, servers []httpMCPServer) ([]byte, error) {
	var config map[string]json.RawMessage
	var entries map[string]json.RawMessage
	data, err := os.ReadFile(path)
	switch {
	case err != nil && !errors.Is(err, os.ErrNotExist):
		return nil, err
	case len(bytes.TrimSpace(data)) > 0:
		if err := json.Unmarshal(data, &config); err != nil {
			return nil, fmt.Errorf("read Antigravity MCP config: %w", err)
		}
	}
	if config == nil {
		config = make(map[string]json.RawMessage)
	}
	if data := config["mcpServers"]; data != nil {
		if err := json.Unmarshal(data, &entries); err != nil {
			return nil, fmt.Errorf("read Antigravity MCP servers: %w", err)
		}
	}
	if entries == nil {
		entries = make(map[string]json.RawMessage)
	}
	for _, server := range servers {
		headers := make(map[string]string, len(server.Headers))
		for _, header := range server.Headers {
			headers[header.Name] = header.Value
		}
		data, err := json.Marshal(struct {
			URL     string            `json:"serverUrl"`
			Headers map[string]string `json:"headers,omitempty"`
		}{server.URL, headers})
		if err != nil {
			return nil, err
		}
		entries[server.Name] = data
	}
	if config["mcpServers"], err = json.Marshal(entries); err != nil {
		return nil, err
	}
	return json.Marshal(config)
}

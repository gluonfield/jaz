package acp

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/acp-transport/jsonrpc"
	"github.com/gluonfield/acp-transport/stdio"
	"github.com/gluonfield/acp-transport/streamhttp"
	"github.com/gluonfield/jaz/backend/internal/m365copilot"
	"github.com/gluonfield/jaz/backend/internal/processenv"
	"github.com/gluonfield/jaz/backend/internal/subprocess"
)

const processStderrTailLimit = 2000

type processStderrTail struct {
	mu      sync.Mutex
	text    string
	waitErr error
	exited  chan struct{}
	done    chan struct{}
}

func newProcessStderrTail() *processStderrTail {
	return &processStderrTail{exited: make(chan struct{}), done: make(chan struct{})}
}

func (t *processStderrTail) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.text += string(p)
	if len(t.text) > processStderrTailLimit {
		t.text = t.text[len(t.text)-processStderrTailLimit:]
	}
	return len(p), nil
}

func (t *processStderrTail) recordExit(waitErr error) {
	t.mu.Lock()
	t.waitErr = waitErr
	t.mu.Unlock()
	close(t.exited)
}

func (t *processStderrTail) close(waitErr error) {
	t.recordExit(waitErr)
	close(t.done)
}

func (t *processStderrTail) snapshot() (string, error) {
	if t == nil {
		return "", nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	return strings.TrimSpace(t.text), t.waitErr
}

func withProcessStderr(err error, stderr *processStderrTail) error {
	if stderr != nil {
		select {
		case <-stderr.exited:
		case <-time.After(100 * time.Millisecond):
		}
	}
	detail, waitErr := stderr.snapshot()
	if waitErr != nil && detail != "" {
		return fmt.Errorf("%w: process exited: %v: %s", err, waitErr, detail)
	}
	if waitErr != nil {
		return fmt.Errorf("%w: process exited: %v", err, waitErr)
	}
	if detail != "" {
		return fmt.Errorf("%w: %s", err, detail)
	}
	return err
}

func (m *Manager) openConn(ctx context.Context, name string, cfg AgentConfig, env map[string]string, cwd, systemPrompt string, auth *cloudLaunchAuth) (connection jsonrpc.MessageConn, tail *processStderrTail, err error) {
	if err := validateAgentLaunch(name, cfg); err != nil {
		return nil, nil, err
	}
	if cfg.URL != "" {
		opts := []streamhttp.ClientOption{}
		parsed, err := url.Parse(cfg.URL)
		if err != nil {
			return nil, nil, err
		}
		if parsed.Scheme == "http" {
			opts = append(opts, streamhttp.WithH2C())
		}
		if cfg.Token != "" {
			opts = append(opts, streamhttp.WithBearerToken(cfg.Token))
		}
		conn, err := streamhttp.Dial(cfg.URL, opts...)
		return conn, nil, err
	}
	if cfg.BuiltinBridge {
		return m.openBuiltinBridge(ctx, name, cfg, cwd, systemPrompt)
	}
	if strings.TrimSpace(cfg.ManagedAdapter) != "" {
		if m.cfg.Adapters == nil {
			return nil, nil, fmt.Errorf("acp agent %q managed adapter %q is not available", name, cfg.ManagedAdapter)
		}
		launch, err := m.cfg.Adapters.ResolveAdapter(ctx, cfg.ManagedAdapter)
		if err != nil {
			return nil, nil, err
		}
		cfg.Command = launch.Command
		cfg.Args = append(append([]string(nil), launch.Args...), cfg.ManagedAdapterArgs...)
		for key, value := range launch.Env {
			env[key] = value
		}
	}
	if cfg.Command == "" {
		return nil, nil, fmt.Errorf("acp agent %q has no command", name)
	}
	authCleanup, err := auth.prepare(ctx, name, m.cfg.Root, env, &cfg)
	if err != nil {
		return nil, nil, err
	}
	var configCleanup func()
	cleanup := func() {
		authCleanup()
		if configCleanup != nil {
			configCleanup()
		}
	}
	defer func() {
		if err != nil {
			cleanup()
		}
	}()
	switch CanonicalAgentName(name) {
	case AgentCodex:
		if cfg.Model, err = m.startingModel(name, cfg); err == nil {
			configCleanup, err = configureCodexEnv(env, cfg, m.providers(), systemPrompt)
		}
	case AgentClaude:
		env["ENABLE_CLAUDEAI_MCP_SERVERS"] = "false"
	case AgentMuse:
		configCleanup, err = configureMusePrompt(env, systemPrompt)
	case AgentCopilot:
		configCleanup, err = cfg.configureCopilotLaunch(m.cfg.Root, env, systemPrompt)
	case AgentOpenCode:
		configCleanup, err = m.configureOpenCode(env, cfg, systemPrompt)
	}
	if err != nil {
		return nil, nil, err
	}
	command, args := launchCommand(cfg.Command, cfg.Args)
	addCommandDirToPath(env, command)
	cmd := exec.CommandContext(ctx, command, args...)
	process := subprocess.New(cmd)
	cmd.Env = processenv.List(env)
	if cwd != "" {
		cmd.Dir = cwd
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, nil, err
	}
	stderr := newProcessStderrTail()
	cmd.Stderr = io.MultiWriter(os.Stderr, stderr)
	if auth != nil {
		cmd.Stderr = io.Discard
	}
	if err := cmd.Start(); err != nil {
		return nil, nil, fmt.Errorf("start acp agent %q (%s): %w", name, command, err)
	}
	if err := process.Started(); err != nil {
		_ = process.Terminate()
		stderr.close(cmd.Wait())
		return nil, stderr, fmt.Errorf("prepare acp agent %q process: %w", name, err)
	}
	conn := stdio.New(stdout, stdin)
	go func() {
		waitErr := cmd.Wait()
		stderr.recordExit(waitErr)
		_ = process.Terminate()
		cleanup()
		close(stderr.done)
		_ = conn.Close()
	}()
	return conn, stderr, nil
}

func validateAgentLaunch(name string, cfg AgentConfig) error {
	if name == AgentJaz && (!cfg.BuiltinBridge || cfg.URL != "") {
		return fmt.Errorf("Jaz requires the built-in harness")
	}
	if cfg.URL != "" {
		switch CanonicalAgentName(name) {
		case AgentCodex, AgentMuse, AgentCopilot:
			return fmt.Errorf("configured acp agent %q cannot use a URL: its model and Jaz system prompt require the local agent launch", name)
		}
	}
	return nil
}

func (m *Manager) openBuiltinBridge(ctx context.Context, name string, cfg AgentConfig, cwd, systemPrompt string) (jsonrpc.MessageConn, *processStderrTail, error) {
	switch CanonicalAgentName(name) {
	case AgentJaz:
		return m.openJaz(ctx, cfg, cwd, systemPrompt), nil, nil
	case AgentMicrosoftCopilot:
		auth := cfg.MicrosoftCopilot
		if auth == nil {
			auth = m.cfg.MicrosoftCopilot
		}
		if auth == nil {
			return nil, nil, fmt.Errorf("acp agent %q OAuth service is not configured", name)
		}
		return m365copilot.OpenACPConn(ctx, auth), nil, nil
	default:
		return nil, nil, fmt.Errorf("acp agent %q has no built-in ACP bridge", name)
	}
}

func launchCommand(command string, args []string) (string, []string) {
	resolved, err := ResolveExecutable(command)
	if err != nil {
		return command, args
	}
	return resolvedLaunchCommand(runtime.GOOS, command, resolved, args)
}

func resolvedLaunchCommand(goos, configured, resolved string, args []string) (string, []string) {
	if goos != "windows" || !isWindowsCommandScript(resolved) {
		return resolved, args
	}
	script := resolved
	if !filepath.IsAbs(configured) && !strings.ContainsAny(configured, `/\`) {
		script = configured
	}
	wrapped := append([]string{"/d", "/s", "/c", "call", script}, args...)
	return "cmd.exe", wrapped
}

func isWindowsCommandScript(path string) bool {
	ext := strings.ToLower(filepath.Ext(path))
	return ext == ".cmd" || ext == ".bat"
}

func addCommandDirToPath(env map[string]string, command string) {
	if env == nil || runtime.GOOS == "windows" || !filepath.IsAbs(command) {
		return
	}
	dir := filepath.Dir(command)
	if dir == "." || dir == string(filepath.Separator) || pathHasDir(env["PATH"], dir) {
		return
	}
	if env["PATH"] == "" {
		env["PATH"] = dir
		return
	}
	env["PATH"] = dir + string(os.PathListSeparator) + env["PATH"]
}

func addPathDirsToPath(env map[string]string, dirs string) {
	for _, dir := range filepath.SplitList(strings.TrimSpace(dirs)) {
		dir = strings.TrimSpace(dir)
		if dir != "" {
			prependDirToPath(env, dir)
		}
	}
}

func prependDirToPath(env map[string]string, dir string) {
	if env == nil || strings.TrimSpace(dir) == "" || pathHasDir(env["PATH"], dir) {
		return
	}
	if env["PATH"] == "" {
		env["PATH"] = dir
		return
	}
	env["PATH"] = dir + string(os.PathListSeparator) + env["PATH"]
}

func pathHasDir(pathList, dir string) bool {
	for _, part := range filepath.SplitList(pathList) {
		if part == dir {
			return true
		}
	}
	return false
}

func (m *Manager) processEnv(name string, agent AgentConfig) map[string]string {
	env, _ := m.buildProcessEnv(name, agent, true)
	return env
}

func (m *Manager) processEnvPrepared(name string, agent AgentConfig) (map[string]string, error) {
	return m.buildProcessEnv(name, agent, true)
}

func (m *Manager) probeEnv(name string, agent AgentConfig) map[string]string {
	env, _ := m.buildProcessEnv(name, agent, false)
	return env
}

func (m *Manager) buildProcessEnv(name string, agent AgentConfig, prepare bool) (map[string]string, error) {
	name = CanonicalAgentName(name)
	env := processenv.Base()
	var prepareErr error
	for key, value := range m.cfg.Env {
		env[key] = value
	}
	for key, value := range agent.Env {
		env[key] = value
	}
	delete(env, "HOME")
	preserveRuntimeHome(env)
	normalizeEnv(env, "OPENAI_API_KEY", "OPENAI_APIKEY")
	normalizeEnv(env, "ANTHROPIC_API_KEY", "ANTHROPIC_APIKEY")
	normalizeEnv(env, "OPENROUTER_API_KEY", "OPENROUTER_APIKEY")
	normalizeEnv(env, "XAI_API_KEY", "XAI_APIKEY")
	normalizeEnv(env, "GEMINI_API_KEY", "GEMINI_APIKEY")

	root := firstNonEmpty(m.cfg.Root, filepath.Join(os.TempDir(), "jaz"))
	if name == AgentCopilot {
		addPathDirsToPath(env, agent.LoginBinDir)
		prepareCopilotEnv(env)
	}
	if name == AgentMuse {
		addPathDirsToPath(env, agent.LoginBinDir)
		prepareMuseEnv(root, env)
	}
	if name == AgentCodex {
		delete(env, codexModelMetadataEnv)
		providers := m.providers()
		auth := resolveAgentAuthWithProviders(name, agent, root, env, providers)
		codexHome := auth.Config.Path
		if codexHome != "" {
			env["CODEX_HOME"] = codexHome
			if prepare && auth.Config.Mode == AuthModeJazProfile {
				if err := os.MkdirAll(codexHome, 0o700); err != nil {
					prepareErr = firstError(prepareErr, fmt.Errorf("prepare codex profile %s: %w", codexHome, err))
				}
			}
		}
		for key := range modelProviderSecretEnvNames(providers) {
			delete(env, key)
		}
		delete(env, "CODEX_API_KEY")
		delete(env, "CODEX_ACCESS_TOKEN")
		auth.BindAPIKeyEnv(env)
	}
	if name == AgentClaude {
		env["CLAUDE_AGENT_ACP_PROTOCOL"] = "v1"
		claudeHostEnv := []string{
			"ANTHROPIC_AUTH_TOKEN",
			"ANTHROPIC_BASE_URL",
			"CLAUDE_CODE_EXECUTABLE",
			"CLAUDE_CODE_OAUTH_TOKEN",
			"CLAUDE_CODE_USE_BEDROCK",
			"CLAUDE_CODE_USE_VERTEX",
			"LANG",
			"LC_ALL",
			"LC_CTYPE",
			"LOGNAME",
			"SHELL",
			"SSH_AUTH_SOCK",
			"USER",
		}
		processenv.PreserveHost(env, claudeHostEnv...)
		auth := resolveAgentAuthWithProviders(name, agent, root, env, m.providers())
		if auth.Config.Mode == AuthModeJazProfile {
			delete(env, "ANTHROPIC_AUTH_TOKEN")
			delete(env, "CLAUDE_CODE_OAUTH_TOKEN")
			env["ANTHROPIC_CONFIG_DIR"] = claudeSDKConfigDir(auth.Config.Path, env)
		}
		switch {
		case auth.Config.Mode == AuthModeExistingCLI && auth.Config.Path == "":
			delete(env, "CLAUDE_CONFIG_DIR")
		case auth.Config.Mode == AuthModeExistingCLI:
			env["CLAUDE_CONFIG_DIR"] = auth.Config.Path
		default:
			env["CLAUDE_CONFIG_DIR"] = auth.Config.Path
			if prepare && auth.Config.Mode == AuthModeJazProfile {
				if err := os.MkdirAll(env["CLAUDE_CONFIG_DIR"], 0o700); err != nil {
					prepareErr = firstError(prepareErr, fmt.Errorf("prepare claude profile %s: %w", env["CLAUDE_CONFIG_DIR"], err))
				}
			}
		}
		if env["CLAUDE_CODE_EXECUTABLE"] == "" {
			if cli, err := ResolveExecutable("claude"); err == nil {
				env["CLAUDE_CODE_EXECUTABLE"] = cli
			}
		}
		normalizeEnv(env, "ANTHROPIC_API_KEY", "ANTHROPIC_APIKEY")
		delete(env, "ANTHROPIC_API_KEY")
		auth.BindAPIKeyEnv(env)
	}
	if name == AgentKimi {
		prepareErr = firstError(prepareErr, m.prepareKimiProcessEnv(root, agent, env, prepare))
	}
	if name == AgentGrok {
		processenv.PreserveHost(env,
			"HTTP_PROXY",
			"HTTPS_PROXY",
			"LANG",
			"LC_ALL",
			"LC_CTYPE",
			"LOGNAME",
			"NO_PROXY",
			"SHELL",
			"SSH_AUTH_SOCK",
			"USER",
		)
		auth := resolveAgentAuthWithProviders(name, agent, root, env, m.providers())
		normalizeEnv(env, "XAI_API_KEY", "XAI_APIKEY")
		delete(env, "XAI_API_KEY")
		auth.BindAPIKeyEnv(env)
	}
	if name == AgentOpenCode {
		processenv.PreserveHost(env,
			"HTTP_PROXY",
			"HTTPS_PROXY",
			"LANG",
			"LC_ALL",
			"LC_CTYPE",
			"NO_PROXY",
		)
		providers := m.providers()
		auth := resolveAgentAuthWithProviders(name, agent, root, env, providers)
		for key := range modelProviderSecretEnvNames(providers) {
			delete(env, key)
		}
		if strings.TrimSpace(env["OPENCODE_CONFIG_DIR"]) == "" {
			env["OPENCODE_CONFIG_DIR"] = auth.Config.Path
		}
		auth.BindAPIKeyEnv(env)
		if prepare {
			if err := os.MkdirAll(env["OPENCODE_CONFIG_DIR"], 0o700); err != nil {
				prepareErr = firstError(prepareErr, fmt.Errorf("prepare opencode profile %s: %w", env["OPENCODE_CONFIG_DIR"], err))
			}
		}
	}
	if name == AgentAntigravity {
		// Antigravity authenticates through the agy CLI's own keyring, never an
		// API key env var, so there is nothing to resolve or bind here — only the
		// host/proxy env and the login bin dir on PATH.
		processenv.PreserveHost(env,
			"HTTP_PROXY",
			"HTTPS_PROXY",
			"LANG",
			"LC_ALL",
			"LC_CTYPE",
			"NO_PROXY",
		)
		addPathDirsToPath(env, loginBinDirs(agent))
		// agy replaces its own executable during CLI commands such as `models`,
		// which would carry Jaz's pinned copy past its pin.
		if agent.ManagedAdapter != "" {
			env["AGY_CLI_DISABLE_AUTO_UPDATE"] = "true"
		}
	}
	if prepare {
		if spec, ok := resolveAgentAPIKeySpec(name); ok {
			if spec.SourceEnv != spec.TargetEnv {
				delete(env, spec.SourceEnv)
			}
		}
	}
	return env, prepareErr
}

func preserveRuntimeHome(env map[string]string) {
	processenv.PreserveHost(env, "HOME")
	if env["HOME"] == "" {
		if home := defaultHomePath(""); home != "" {
			env["HOME"] = home
		}
	}
}

func firstError(current, next error) error {
	if current != nil {
		return current
	}
	return next
}

func normalizeEnv(env map[string]string, canonical, alias string) {
	if env[canonical] == "" {
		env[canonical] = env[alias]
	}
	delete(env, alias)
	if env[canonical] == "" {
		delete(env, canonical)
	}
}

func autoAuthMethod(agent string, raw json.RawMessage, env map[string]string, preferProfileKey bool) (acpschema.AuthMethodID, []string) {
	var init struct {
		AuthMethods []agentAuthMethod `json:"authMethods"`
	}
	if err := json.Unmarshal(raw, &init); err != nil {
		return "", nil
	}
	if agent == AgentGrok {
		for _, method := range init.AuthMethods {
			if method.ID == "cached_token" && !preferProfileKey && grokAuthAvailable(env) {
				return method.ID, nil
			}
		}
		for _, method := range init.AuthMethods {
			if method.ID == "xai.api_key" && env["XAI_API_KEY"] != "" {
				return method.ID, nil
			}
		}
	}
	if method := configuredEnvAuthMethod(init.AuthMethods, env); method != "" {
		return method, nil
	}
	if agent == AgentCodex {
		for _, method := range init.AuthMethods {
			if method.ID == "api-key" && firstNonEmpty(env["CODEX_API_KEY"], env["OPENAI_API_KEY"]) != "" {
				return method.ID, nil
			}
		}
		// codex-acp reads a stored login when a session opens and answers auth_required without one.
		// Its chat-gpt method forces a token refresh, then runs the interactive browser sign-in.
		return "", nil
	}
	var missing []string
	if agent == AgentGrok {
		for _, method := range init.AuthMethods {
			if method.ID == "cached_token" || method.ID == "xai.api_key" || method.ID == "grok.com" {
				missing = appendMissing(missing, grokAuthHint(env))
				break
			}
		}
	}
	for _, method := range init.AuthMethods {
		if method.Type == "env_var" || len(method.Vars) > 0 {
			for _, v := range method.Vars {
				if env[v.Name] == "" {
					missing = appendMissing(missing, authMissingEnvName(agent, v.Name))
					break
				}
			}
		}
	}
	return "", missing
}

type agentAuthMethod struct {
	Type string                 `json:"type"`
	ID   acpschema.AuthMethodID `json:"id"`
	Vars []struct {
		Name string `json:"name"`
	} `json:"vars"`
}

func configuredEnvAuthMethod(methods []agentAuthMethod, env map[string]string) acpschema.AuthMethodID {
	for _, method := range methods {
		if method.Type != "env_var" && len(method.Vars) == 0 {
			continue
		}
		allSet := len(method.Vars) > 0
		for _, v := range method.Vars {
			if env[v.Name] == "" {
				allSet = false
				break
			}
		}
		if allSet {
			return method.ID
		}
	}
	return ""
}

func grokAuthAvailable(env map[string]string) bool {
	home := env["HOME"]
	if home == "" {
		userHome, err := os.UserHomeDir()
		if err != nil {
			return false
		}
		home = userHome
	}
	return grokAuthFileAvailable(home)
}

func grokAuthHint(env map[string]string) string {
	apiKeyEnv := agentAPIKeySourceEnv(AgentGrok, "XAI_API_KEY")
	if env["HOME"] != "" {
		return "Grok login at " + filepath.Join(env["HOME"], ".grok", "auth.json") + " or " + apiKeyEnv
	}
	return "Grok login at ~/.grok/auth.json or " + apiKeyEnv
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func appendMissing(values []string, value string) []string {
	if value == "" {
		return values
	}
	for _, existing := range values {
		if existing == value {
			return values
		}
	}
	return append(values, value)
}

func authMissingEnvName(agent, targetEnv string) string {
	spec, ok := resolveAgentAPIKeySpec(agent)
	if ok && targetEnv == spec.TargetEnv {
		return spec.SourceEnv
	}
	return targetEnv
}

func agentAPIKeySourceEnv(agent, fallback string) string {
	spec, ok := resolveAgentAPIKeySpec(agent)
	if ok && spec.SourceEnv != "" {
		return spec.SourceEnv
	}
	return fallback
}

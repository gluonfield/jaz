package acp

import (
	"context"
	"errors"
	"sort"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/acpcredentials"
	"github.com/gluonfield/jaz/backend/internal/m365copilot"
	"github.com/gluonfield/jaz/backend/internal/modelcatalog"
	"github.com/gluonfield/jaz/backend/internal/plugins"
	"github.com/gluonfield/jaz/backend/internal/promptmodule"
	"github.com/gluonfield/jaz/backend/internal/provider"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol/prompt"
)

const (
	AgentJaz              = "jaz"
	AgentCodex            = "codex"
	AgentClaude           = "claude"
	AgentKimi             = "kimi"
	AgentGrok             = "grok"
	AgentOpenCode         = "opencode"
	AgentAntigravity      = "antigravity"
	AgentMuse             = "muse"
	AgentCopilot          = "copilot"
	AgentMicrosoftCopilot = m365copilot.AgentName

	AgentProviderModeNone          = ""
	AgentProviderModeAgentDefaults = "agent_defaults"

	AuthModeAuto        = "auto"
	AuthModeExistingCLI = "existing_cli"
	AuthModeJazProfile  = "jaz_profile"
)

var errRetiredLocalRuntime = errors.New("the in-process ACP runtime has been retired")

func CanonicalAgentName(name string) string {
	name = strings.ToLower(strings.TrimSpace(name))
	if strings.ReplaceAll(name, "_", "-") == "grok-build" {
		return AgentGrok
	}
	return name
}

func AgentSupportsCompact(name string) bool {
	switch CanonicalAgentName(name) {
	case AgentCodex, AgentClaude:
		return true
	default:
		return false
	}
}

// SystemPromptSource supplies the static ACP session extension.
type SystemPromptSource interface {
	ACPPromptForContext(ctx context.Context, surface string) (string, error)
}

type SessionPromptExtensionResolver func(storage.Session) (promptmodule.Modules, error)

type ProviderModelCatalog interface {
	ProviderModels(id string) ([]modelcatalog.Model, error)
}

type ModelCatalog interface {
	ProviderModelCatalog
	AgentModels(agent string) []modelcatalog.Model
}

// systemPromptMeta wraps prompt in the session _meta payload understood by
// the named agent. ACP has no standard system-prompt field, so each adapter
// defines its own extension key; every form below appends to the agent's own
// system prompt rather than replacing it:
//   - claude-agent-acp reads _meta.systemPrompt; {"append": ...} extends the
//     Claude Code preset, while a bare string would replace it. Claude Code
//     records the prompt at a conversation's first request and keeps sending
//     that record when the session is resumed.
//   - Antigravity reads _meta.antigravity.systemPrompt.append on both new and
//     resumed sessions, outside the shared budget for inline rules.
//   - grok reads _meta.rules and ignores _meta.systemPrompt.
//   - codex receives developer instructions in its launch config and does not
//     use this session metadata path.
//   - kimi (Jaz fork) appends a _meta.systemPrompt string to its native system
//     prompt without persisting it in conversation history.
//
// Unknown agents get the codex-style bare string.
func systemPromptMeta(agent, prompt string) map[string]any {
	switch CanonicalAgentName(agent) {
	case AgentClaude:
		return map[string]any{"systemPrompt": map[string]any{"append": prompt}}
	case AgentAntigravity:
		return map[string]any{AgentAntigravity: map[string]any{"systemPrompt": map[string]any{"append": prompt}}}
	case AgentGrok:
		return map[string]any{"rules": prompt}
	default:
		return map[string]any{"systemPrompt": prompt}
	}
}

type Config struct {
	ResolveCloudProfile acpcredentials.Resolver `mapstructure:"-"`
	Budget              *BudgetPolicy
	Agents              map[string]AgentConfig
	AgentSource         AgentConfigSource
	Adapters            AdapterResolver
	Root                string
	Workspace           string
	Env                 map[string]string
	// Providers is a static snapshot used by the read-time auth/readiness probes
	// (and tests). ProviderSource, when set, is the live merged registry the
	// manager reads per spawn so runtime provider changes reach new agents.
	Providers        map[string]provider.ModelProviderConfig
	ProviderSource   provider.Source
	ModelCatalog     ModelCatalog
	SystemPrompt     SystemPromptSource
	ClaudePlugins    func() ([]plugins.NativePlugin, error)
	MCPServers       SessionMCPServers
	MicrosoftCopilot *m365copilot.AuthService
	ResumePrompt     SessionPromptExtensionResolver
	TurnContext      func(context.Context, string, string) (prompt.Sections, error)
	RuntimeContext   func(storage.Session, string) (prompt.Sections, error)
	// TurnNote is context a thread's next turn opens with for its agent alone,
	// such as a note that a file the agent loaded has changed, and a digest of
	// what the agent holds of the thread's own prompt and notes once the turn
	// starts, which a turn that succeeds once its agent took the prompt
	// records as the thread's PromptDigest.
	TurnNote func(storage.Session) (notes prompt.Sections, promptDigest string)
	// SteerNote refreshes context when a user writes during a running turn.
	SteerNote func(storage.Session) string
}

type AgentConfig struct {
	cloudCredentialProfileID string
	Command                  string
	Args                     []string
	ManagedAdapter           string
	ManagedAdapterArgs       []string
	ManagedTool              string
	Local                    bool
	BuiltinBridge            bool
	ProviderMode             string
	ModelProviderCapability  string
	ModelProvider            string
	AuthProviderID           string
	Model                    string
	ReasoningEffort          string
	URL                      string
	Token                    string
	Auth                     AgentAuthConfig
	Env                      map[string]string
	Cwd                      string
	// AdapterBinDir is the managed-adapter bundle dir. LoginBinDir is searched
	// before PATH for companion CLIs. Runtime-only, never persisted.
	AdapterBinDir string
	LoginBinDir   string
	// ModelRequested marks Model as named by the request that starts the
	// session rather than saved earlier. Runtime-only, never persisted.
	ModelRequested bool
	// MicrosoftCopilot backs auth probing and the in-process ACP bridge for
	// AgentMicrosoftCopilot. Runtime-only, never persisted.
	MicrosoftCopilot *m365copilot.AuthService
}

func (c AgentConfig) RequiresCommand() bool {
	return !c.Local && !c.BuiltinBridge && strings.TrimSpace(c.URL) == "" && strings.TrimSpace(c.ManagedAdapter) == ""
}

func (c AgentConfig) SupportsAuth() bool {
	return !c.Local
}

func (c AgentConfig) UsesModelProvider() bool {
	return strings.TrimSpace(c.ProviderMode) == AgentProviderModeAgentDefaults
}

func (c AgentConfig) UsesProvider() bool {
	return c.UsesModelProvider()
}

func (c AgentConfig) ProviderQualifiedModel() string {
	modelProvider := strings.TrimSpace(c.ModelProvider)
	model := strings.TrimSpace(c.Model)
	if !c.UsesModelProvider() || modelProvider == "" || model == "" {
		return model
	}
	if embedded, _ := provider.SplitProviderModel(model); embedded == modelProvider {
		return model
	}
	return modelProvider + "/" + model
}

func (c AgentConfig) ProviderNativeModel() string {
	return strings.TrimSpace(c.Model)
}

func (c AgentConfig) NormalizeProviderModel(defaultProvider string) AgentConfig {
	if !c.UsesModelProvider() {
		return c
	}
	modelProvider := strings.TrimSpace(c.ModelProvider)
	model := strings.TrimSpace(c.Model)
	if embedded, rest := provider.SplitProviderModel(model); embedded != "" {
		switch {
		case modelProvider == "":
			modelProvider = embedded
			model = rest
		case embedded == modelProvider:
			model = rest
		}
	}
	if modelProvider == "" {
		modelProvider = strings.TrimSpace(defaultProvider)
	}
	c.ModelProvider = modelProvider
	c.Model = model
	return c
}

type AgentAuthConfig struct {
	Mode string `json:"mode,omitempty"`
	Path string `json:"path,omitempty"`
}

type AdapterLaunch struct {
	Command string
	Args    []string
	Env     map[string]string
}

type AdapterResolver interface {
	ResolveAdapter(ctx context.Context, name string) (AdapterLaunch, error)
}

type AgentCatalog map[string]AgentConfig

type AgentConfigSource interface {
	AgentConfig(name string) (AgentConfig, bool, error)
	EnabledAgentNames() ([]string, error)
}

func (c AgentCatalog) Agent(name string) (AgentConfig, bool) {
	if c == nil {
		return AgentConfig{}, false
	}
	name = CanonicalAgentName(name)
	agent, ok := c[name]
	return agent, ok
}

func (c AgentCatalog) AgentConfig(name string) (AgentConfig, bool, error) {
	agent, ok := c.Agent(name)
	return agent, ok, nil
}

func (c AgentCatalog) Names() []string {
	names := make([]string, 0, len(c))
	for name := range c {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

func (c AgentCatalog) EnabledAgentNames() ([]string, error) {
	return c.Names(), nil
}

func SelectableAgentNames(names []string) []string {
	seen := map[string]struct{}{}
	for _, name := range names {
		name = CanonicalAgentName(name)
		if name == "" || name == AgentJaz {
			continue
		}
		seen[name] = struct{}{}
	}

	out := make([]string, 0, len(seen))
	for _, name := range builtinAgentOrder {
		if _, ok := seen[name]; ok {
			out = append(out, name)
			delete(seen, name)
		}
	}
	custom := make([]string, 0, len(seen))
	for name := range seen {
		custom = append(custom, name)
	}
	sort.Strings(custom)
	return append(out, custom...)
}

func SelectableAgentCatalog(catalog AgentCatalog) AgentCatalog {
	out := AgentCatalog{}
	for _, name := range SelectableAgentNames(catalog.Names()) {
		if cfg, ok := catalog.Agent(name); ok {
			out[name] = cfg
		}
	}
	return out
}

var builtinAgentOrder = []string{
	AgentCodex,
	AgentClaude,
	AgentKimi,
	AgentGrok,
	AgentOpenCode,
	AgentAntigravity,
	AgentMuse,
	AgentCopilot,
	AgentMicrosoftCopilot,
}

func BuiltinAgents() AgentCatalog {
	return AgentCatalog{
		AgentCodex: codexBuiltinAgent(),
		AgentClaude: {
			ManagedAdapter:  "claude",
			Model:           "opus[1m]",
			ReasoningEffort: DefaultAgentReasoningEffort(AgentClaude),
			Env:             map[string]string{"CLAUDE_CODE_AUTO_COMPACT_WINDOW": "400000"},
		},
		AgentKimi: {
			ManagedAdapter:     "kimi",
			ManagedAdapterArgs: []string{"acp"},
		},
		AgentGrok: {
			Command: "grok",
			Args: []string{
				"agent",
				"--no-leader",
				"--always-approve",
				"stdio",
			},
		},
		AgentOpenCode: {
			ManagedAdapter:          "opencode",
			ManagedAdapterArgs:      []string{"acp"},
			ProviderMode:            AgentProviderModeAgentDefaults,
			ModelProviderCapability: provider.CapabilityChatCompletions,
			ModelProvider:           provider.ProviderOpenRouter,
			Model:                   provider.DefaultOpenRouterModel,
			ReasoningEffort:         DefaultAgentReasoningEffort(AgentOpenCode),
		},
		AgentAntigravity: {
			ManagedAdapter:     "antigravity",
			ManagedAdapterArgs: []string{"acp", "--process-per-session", "--dangerously-skip-permissions"},
		},
		AgentMuse: {
			ManagedAdapter: "muse",
			ManagedTool:    "muse",
		},
		AgentCopilot: {
			ManagedAdapter:     "copilot",
			ManagedAdapterArgs: []string{"--acp", "--stdio"},
		},
		AgentMicrosoftCopilot: {
			BuiltinBridge: true,
		},
	}
}

func codexBuiltinAgent() AgentConfig {
	return AgentConfig{
		ManagedAdapter:          AgentCodex,
		ProviderMode:            AgentProviderModeAgentDefaults,
		ModelProviderCapability: provider.CapabilityResponses,
		ModelProvider:           provider.ProviderOpenAI,
		AuthProviderID:          provider.ProviderOpenAI,
		Model:                   provider.DefaultOpenAIModel,
		ReasoningEffort:         DefaultAgentReasoningEffort(AgentCodex),
	}
}

func MergeAgents(base, override map[string]AgentConfig) AgentCatalog {
	out := AgentCatalog{}
	for name, cfg := range base {
		out[CanonicalAgentName(name)] = canonicalAgentConfig(cfg)
	}
	for name, cfg := range override {
		name = CanonicalAgentName(name)
		if current, ok := out[name]; ok {
			out[name] = mergeAgentConfig(current, cfg)
			continue
		}
		out[name] = canonicalAgentConfig(cfg)
	}
	return out
}

func canonicalAgentConfig(cfg AgentConfig) AgentConfig {
	url := strings.TrimSpace(cfg.URL)
	adapter := strings.TrimSpace(cfg.ManagedAdapter)
	command := strings.TrimSpace(cfg.Command)
	switch {
	case cfg.Local:
		cfg.useLocalLaunch()
	case url != "":
		cfg.useURLLaunch(url, strings.TrimSpace(cfg.Token))
	case adapter != "":
		cfg.useManagedAdapterLaunch(adapter, cfg.ManagedAdapterArgs)
	case command != "":
		cfg.useCommandLaunch(command, cfg.Args)
	case cfg.BuiltinBridge:
		cfg.useBuiltinBridgeLaunch()
	}
	cfg.ManagedTool = strings.TrimSpace(cfg.ManagedTool)
	return cfg
}

func mergeAgentConfig(base, override AgentConfig) AgentConfig {
	next := base
	url := strings.TrimSpace(override.URL)
	adapter := strings.TrimSpace(override.ManagedAdapter)
	command := strings.TrimSpace(override.Command)
	switch {
	case override.Local:
		next.useLocalLaunch()
	case url != "":
		next.useURLLaunch(url, "")
	case adapter != "":
		next.useManagedAdapterLaunch(adapter, override.ManagedAdapterArgs)
	case command != "":
		next.useCommandLaunch(command, override.Args)
	case override.BuiltinBridge:
		next.useBuiltinBridgeLaunch()
	case override.ManagedAdapterArgs != nil && strings.TrimSpace(next.ManagedAdapter) != "":
		next.ManagedAdapterArgs = append([]string(nil), override.ManagedAdapterArgs...)
	case override.Args != nil && next.RequiresCommand():
		next.Args = append([]string(nil), override.Args...)
	}
	if tool := strings.TrimSpace(override.ManagedTool); tool != "" {
		next.ManagedTool = tool
	}
	if strings.TrimSpace(override.ProviderMode) != "" {
		next.ProviderMode = override.ProviderMode
	}
	if strings.TrimSpace(override.ModelProviderCapability) != "" {
		next.ModelProviderCapability = override.ModelProviderCapability
	}
	if strings.TrimSpace(override.ModelProvider) != "" {
		next.ModelProvider = override.ModelProvider
	}
	if strings.TrimSpace(override.Model) != "" {
		next.Model = override.Model
	}
	if strings.TrimSpace(override.ReasoningEffort) != "" {
		next.ReasoningEffort = override.ReasoningEffort
	}
	if token := strings.TrimSpace(override.Token); token != "" && strings.TrimSpace(next.URL) != "" {
		next.Token = token
	}
	next.Auth = mergeAgentAuthConfig(next.Auth, override.Auth)
	if override.Env != nil {
		next.Env = mergeStringMap(next.Env, override.Env)
	}
	if strings.TrimSpace(override.Cwd) != "" {
		next.Cwd = override.Cwd
	}
	if override.MicrosoftCopilot != nil {
		next.MicrosoftCopilot = override.MicrosoftCopilot
	}
	return next
}

func (c *AgentConfig) useCommandLaunch(command string, args []string) {
	c.Command = command
	c.Args = append([]string(nil), args...)
	c.ManagedAdapter = ""
	c.ManagedAdapterArgs = nil
	c.Local = false
	c.BuiltinBridge = false
	c.URL = ""
	c.Token = ""
}

func (c *AgentConfig) useManagedAdapterLaunch(adapter string, args []string) {
	c.Command = ""
	c.Args = nil
	c.ManagedAdapter = adapter
	c.ManagedAdapterArgs = append([]string(nil), args...)
	c.Local = false
	c.BuiltinBridge = false
	c.URL = ""
	c.Token = ""
}

func (c *AgentConfig) useURLLaunch(url, token string) {
	c.Command = ""
	c.Args = nil
	c.ManagedAdapter = ""
	c.ManagedAdapterArgs = nil
	c.Local = false
	c.BuiltinBridge = false
	c.URL = url
	c.Token = token
}

func (c *AgentConfig) useLocalLaunch() {
	c.Command = ""
	c.Args = nil
	c.ManagedAdapter = ""
	c.ManagedAdapterArgs = nil
	c.Local = true
	c.BuiltinBridge = false
	c.URL = ""
	c.Token = ""
}

func (c *AgentConfig) useBuiltinBridgeLaunch() {
	c.Command = ""
	c.Args = nil
	c.ManagedAdapter = ""
	c.ManagedAdapterArgs = nil
	c.Local = false
	c.BuiltinBridge = true
	c.URL = ""
	c.Token = ""
}

func mergeAgentAuthConfig(base, override AgentAuthConfig) AgentAuthConfig {
	if strings.TrimSpace(override.Mode) != "" {
		base.Mode = override.Mode
	}
	if strings.TrimSpace(override.Path) != "" {
		base.Path = override.Path
	}
	return base
}

func mergeStringMap(base, override map[string]string) map[string]string {
	out := make(map[string]string, len(base)+len(override))
	for key, value := range base {
		out[key] = value
	}
	for key, value := range override {
		out[key] = value
	}
	return out
}

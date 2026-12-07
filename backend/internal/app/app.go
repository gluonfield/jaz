package app

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/acpadapter"
	"github.com/gluonfield/jaz/backend/internal/acpcredentials"
	"github.com/gluonfield/jaz/backend/internal/agent"
	"github.com/gluonfield/jaz/backend/internal/boards"
	"github.com/gluonfield/jaz/backend/internal/bots"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/connections"
	"github.com/gluonfield/jaz/backend/internal/coordinator"
	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/jazagent"
	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/m365copilot"
	"github.com/gluonfield/jaz/backend/internal/machinebridge"
	"github.com/gluonfield/jaz/backend/internal/managedtool"
	mcpruntime "github.com/gluonfield/jaz/backend/internal/mcp"
	mcpconfig "github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/memoryservice"
	"github.com/gluonfield/jaz/backend/internal/mobilepush"
	"github.com/gluonfield/jaz/backend/internal/modelcatalog"
	"github.com/gluonfield/jaz/backend/internal/oauthbroker"
	"github.com/gluonfield/jaz/backend/internal/plugins"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/promptmodule"
	"github.com/gluonfield/jaz/backend/internal/provider"
	mockprovider "github.com/gluonfield/jaz/backend/internal/provider/mock"
	openaiprovider "github.com/gluonfield/jaz/backend/internal/provider/openai"
	"github.com/gluonfield/jaz/backend/internal/providerstore"
	"github.com/gluonfield/jaz/backend/internal/runtimeenv"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	agentsettings "github.com/gluonfield/jaz/backend/internal/settings"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/threads"
	"github.com/gluonfield/jaz/backend/internal/tools"
	agentspawn "github.com/gluonfield/jaz/backend/internal/tools/agent/spawn"
	applypatch "github.com/gluonfield/jaz/backend/internal/tools/applypatch"
	"github.com/gluonfield/jaz/backend/internal/tools/boardapp"
	exectool "github.com/gluonfield/jaz/backend/internal/tools/exec"
	viewimagetool "github.com/gluonfield/jaz/backend/internal/tools/viewimage"
	visualizetool "github.com/gluonfield/jaz/backend/internal/tools/visualize"
	"github.com/gluonfield/jaz/backend/internal/visualize"
	"github.com/gluonfield/jaz/backend/internal/voice"
	mistralvoice "github.com/gluonfield/jaz/backend/internal/voice/mistral"
	"github.com/gluonfield/jazmem/pkg/jazmem"
	"go.uber.org/fx"
)

type Config struct {
	Root             string
	Workspace        string
	ModelProviders   map[string]provider.ModelProviderConfig
	Skills           SkillsConfig
	Cloud            CloudConfig
	Voice            VoiceConfig
	ACP              acp.Config
	MicrosoftCopilot m365copilot.OAuthConfig
	Memory           MemoryConfig
	Connections      ConnectionsConfig
	Push             mobilepush.Config
	Bots             []bots.Config
	// MCPServers declares MCP servers as a JSON array of server inputs
	// (JAZ_MCP_SERVERS), which each start applies.
	MCPServers string
}

type SkillsConfig struct {
	DisableSync bool
}

type CloudConfig struct {
	DisableMachineBridge bool
}

type VoiceConfig struct {
	TTS     SpeechConfig
	STT     SpeechConfig
	Mistral MistralConfig
}

type SpeechConfig struct {
	Provider string
	Model    string
	Voice    string
}

type MistralConfig struct {
	APIKey  string
	BaseURL string
}

type MemoryConfig struct {
	Root      string
	DBPath    string
	Scheduler bool
}

type ConnectionsConfig struct {
	MCP      map[string]mcpconfig.OAuthConfig
	Calendar GoogleConnectionConfig
	Drive    GoogleConnectionConfig
	Gmail    GoogleConnectionConfig
	Slack    SlackConnectionConfig
	Chat     ChatConnectionConfig
	// OAuthRedirectBrokerURL overrides the hosted broker for providers that
	// reject loopback redirects and for MCP client metadata documents; defaults
	// to oauthbroker.DefaultURL.
	OAuthRedirectBrokerURL string
}

type GoogleConnectionConfig struct {
	OAuthClientID     string
	OAuthClientSecret string
}

type SlackConnectionConfig struct {
	OAuthClientID string
}

type ChatConnectionConfig struct {
	GroupHistoryLimit int
}

const DefaultChatGroupHistoryLimit = 500

type Workspace string

type Stores struct {
	fx.Out

	Store            *sqlitestore.Store
	ACPStore         acp.Store
	StorageStore     storage.Store
	SessionStore     storage.SessionStore
	SessionEvents    storage.SessionEventAppender
	UsageEventStore  storage.UsageEventStore
	FeedStore        storage.FeedStore
	PluginStore      storage.PluginStore
	PluginSessions   plugins.SessionStore
	CloudMirrorStore storage.CloudMirrorStore
	ProjectStore     projects.Store
}

func NewRuntimeLayout(cfg Config) (runtimefiles.Layout, error) {
	root := strings.TrimSpace(cfg.Root)
	if root == "" {
		root = sqlitestore.DefaultRoot()
	}
	// Agents run in other directories, so every runtime path must be absolute.
	root, err := filepath.Abs(root)
	if err != nil {
		return runtimefiles.Layout{}, err
	}
	layout, err := runtimefiles.Ensure(root)
	if err != nil {
		return runtimefiles.Layout{}, err
	}
	return layout, nil
}

func NewStore(layout runtimefiles.Layout, catalog acp.AgentCatalog) (Stores, error) {
	store, err := sqlitestore.New(layout.Root)
	if err != nil {
		return Stores{}, err
	}
	if err := agentsettings.EnsureAgentDefaults(store, agentDefaultsSeed(catalog)); err != nil {
		_ = store.Close()
		return Stores{}, err
	}
	return Stores{
		Store:            store,
		ACPStore:         store,
		StorageStore:     store,
		SessionStore:     store,
		SessionEvents:    store,
		UsageEventStore:  store,
		FeedStore:        store,
		PluginStore:      store,
		PluginSessions:   store,
		CloudMirrorStore: store,
		ProjectStore:     store,
	}, nil
}

func NewWorkspace(cfg Config, layout runtimefiles.Layout) (Workspace, error) {
	workspace := cfg.Workspace
	if workspace == "" {
		workspace = layout.DefaultWorkspace
	}
	return Workspace(workspace), os.MkdirAll(workspace, 0o755)
}

func NewMemory(cfg Config, layout runtimefiles.Layout) (*jazmem.Memory, error) {
	memoryRoot := strings.TrimSpace(cfg.Memory.Root)
	dbPath := strings.TrimSpace(cfg.Memory.DBPath)
	if memoryRoot == "" {
		memoryRoot = filepath.Join(layout.Root, "memory")
		if dbPath == "" {
			dbPath = filepath.Join(layout.Root, "jazmem.sqlite")
		}
	}
	return jazmem.Open(jazmem.Config{Root: memoryRoot, DBPath: dbPath, DisableProviderDreams: true})
}

func NewInstructionsStore(layout runtimefiles.Layout, store *sqlitestore.Store, cloud *cloudsync.Service, localProjects *projects.Service) instructions.Store {
	fsStore := instructions.NewLocalFSStore(
		layout.Root,
		instructions.WithBotsRoot(layout.Bots),
		instructions.WithBotHomeResolver(bots.HomeResolver(store)),
		instructions.WithProjectHomeResolver(localProjects.Dir),
	)
	local := instructions.NewDBStore(store, layout.Root, fsStore)
	return cloudsync.NewInstructionsStore(cloud, local)
}

func NewPromptBuilder(store *sqlitestore.Store, inst instructions.Store, cloud *cloudsync.Service, workspace Workspace, memory *memoryservice.Service, connections *connections.Service, agents acp.AgentConfigSource, installed *plugins.Store) *coordinator.Builder {
	return coordinator.NewBuilder(store.RootDir(), string(workspace), memory.Root(), memory.Enabled).
		WithInstructions(inst).
		WithCloudScopeProvider(cloud.CloudScope).
		WithConnections(connections).
		WithAgents(agents).
		WithBrowserEnabled(func() bool { return agentsettings.BrowserEnabled(store) }).
		WithPluginFilter(func(id string) bool { return installed.IsEnabled(context.Background(), id) }).
		WithPluginsDir(installed.ActivePluginsDir)
}

type machineBridgeDeps struct {
	fx.In

	Lifecycle fx.Lifecycle
	Config    Config
	Store     *sqlitestore.Store
	Workspace Workspace          `optional:"true"`
	Cloud     *cloudsync.Service `optional:"true"`
	Logger    *log.Logger        `optional:"true"`
}

type machineBridgeOut struct {
	fx.Out

	Supervisor        *MachineBridgeSupervisor
	Controller        machinebridge.Controller
	ResolveACPProfile acpcredentials.Resolver
}

func NewMachineBridge(deps machineBridgeDeps) machineBridgeOut {
	if deps.Config.Cloud.DisableMachineBridge || deps.Cloud == nil {
		return machineBridgeOut{}
	}
	sup := NewMachineBridgeSupervisor(deps.Cloud, deps.Store, string(deps.Workspace), deps.Logger)
	localMCP := mcpruntime.NewManager(deps.Store, deps.Store, tools.NewRegistry(), deps.Logger)
	sup.callMCP = func(ctx context.Context, serverID, tool string, args json.RawMessage) (any, error) {
		return localMCP.CallDeviceTool(ctx, serverID, tool, args)
	}
	deps.Lifecycle.Append(fx.StopHook(localMCP.Close))
	return machineBridgeOut{
		Supervisor:        sup,
		Controller:        sup,
		ResolveACPProfile: sup.ResolveACPProfile,
	}
}

type cloudSyncDeps struct {
	fx.In

	Lifecycle fx.Lifecycle
	Cloud     *cloudsync.Service
	MCP       *mcpruntime.Manager
	Bridge    *MachineBridgeSupervisor `optional:"true"`
}

func StartCloudSync(deps cloudSyncDeps) {
	deps.Cloud.AddOnAccountChanged(func(ctx context.Context) {
		deps.MCP.Refresh(ctx)
	})
	if deps.Bridge != nil {
		deps.Cloud.AddOnAccountChanged(deps.Bridge.Reconcile)
	}
	var cancel context.CancelFunc
	deps.Lifecycle.Append(fx.Hook{
		OnStart: func(context.Context) error {
			ctx, stop := context.WithCancel(context.Background())
			cancel = stop
			go deps.Cloud.Run(ctx)
			if deps.Bridge != nil {
				deps.Bridge.Start(ctx)
			}
			return nil
		},
		OnStop: func(stopCtx context.Context) error {
			if cancel != nil {
				cancel()
			}
			if deps.Bridge != nil {
				deps.Bridge.Stop(stopCtx)
			}
			return nil
		},
	})
}

func NewACPAgentCatalog(cfg Config) acp.AgentCatalog {
	return acp.MergeAgents(acp.BuiltinAgents(), cfg.ACP.Agents)
}

func NewACPAgentConfigSource(store *sqlitestore.Store, catalog acp.AgentCatalog, tools *managedtool.Manager, adapters *acpadapter.Manager) acp.AgentConfigSource {
	source := agentsettings.NewACPConfigSource(store, catalog)
	return managedAgentConfigSource{source: source, tools: tools, adapters: adapters}
}

type managedAgentConfigSource struct {
	source   *agentsettings.ACPConfigSource
	tools    *managedtool.Manager
	adapters *acpadapter.Manager
}

func (s managedAgentConfigSource) AgentConfig(name string) (acp.AgentConfig, bool, error) {
	cfg, ok, err := s.source.AgentConfig(name)
	if err != nil || !ok {
		return cfg, ok, err
	}
	return s.withManagedExecutables(cfg), true, nil
}

func (s managedAgentConfigSource) MetadataConfig(name string) (acp.AgentConfig, bool, error) {
	cfg, ok, err := s.source.MetadataConfig(name)
	if err != nil || !ok {
		return cfg, ok, err
	}
	return s.withManagedExecutables(cfg), true, nil
}

func (s managedAgentConfigSource) withManagedExecutables(cfg acp.AgentConfig) acp.AgentConfig {
	if adapter := s.adapters.Status(cfg.ManagedAdapter); adapter.State == acpadapter.StateReady {
		cfg.AdapterBinDir = filepath.Dir(adapter.Path)
		for _, dir := range filepath.SplitList(adapter.BinDirs) {
			cfg.LoginBinDir = appendPathList(cfg.LoginBinDir, dir)
		}
	}
	if tool := s.tools.Status(cfg.ManagedTool, cfg.Env); tool.State == managedtool.StateReady && strings.TrimSpace(tool.Path) != "" {
		cfg.LoginBinDir = appendPathList(cfg.LoginBinDir, filepath.Dir(tool.Path))
	}
	return cfg
}

func (s managedAgentConfigSource) EnabledAgentNames() ([]string, error) {
	return s.source.EnabledAgentNames()
}

func NewACPAdapterManager(layout runtimefiles.Layout) *acpadapter.Manager {
	return acpadapter.New(layout.Root)
}

func NewManagedToolManager(layout runtimefiles.Layout) *managedtool.Manager {
	return managedtool.New(layout.Root)
}

func NewMicrosoftCopilotAuth(store *sqlitestore.Store, cfg Config, broker oauthbroker.Broker) *m365copilot.AuthService {
	return m365copilot.NewAuthService(store, cfg.MicrosoftCopilot, broker)
}

func appendPathList(current, dir string) string {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		return strings.TrimSpace(current)
	}
	parts := filepath.SplitList(strings.TrimSpace(current))
	for _, part := range parts {
		if part == dir {
			return strings.TrimSpace(current)
		}
	}
	parts = append(parts, dir)
	return strings.Join(parts, string(os.PathListSeparator))
}

// NewProviderSource builds the live, thread-safe registry of effective model
// providers (application.yaml + native keys base, overlaid with DB-backed
// customs). It's the single instance the server, ACP manager, and runtime read
// through, so a runtime add/edit/delete propagates without a restart.
func NewProviderSource(cfg Config, store *sqlitestore.Store) (provider.Source, error) {
	return provider.NewSource(cfg.ModelProviders, providerstore.Loader{Store: store})
}

func NewModelCatalog(providerSource provider.Source, store *sqlitestore.Store) *modelcatalog.Service {
	envPath := runtimeenv.Path(store.RootDir())
	return modelcatalog.NewServiceWithAPIKeyLookup(providerSource, func(keyEnv string) string {
		value, _ := runtimeenv.Lookup(envPath, keyEnv)
		return value
	})
}

func StartModelCatalogWarmup(lc fx.Lifecycle, catalog *modelcatalog.Service, logger *log.Logger) {
	ctx, cancel := context.WithCancel(context.Background())
	lc.Append(fx.Hook{
		OnStart: func(context.Context) error {
			go func() {
				for delay := time.Second; ; delay = min(delay*2, time.Minute) {
					err := catalog.Warm(ctx)
					if err == nil || ctx.Err() != nil {
						return
					}
					logger.WithPrefix("models").Warn("model provider catalog warmup failed", "error", err, "retry_in", delay)
					select {
					case <-ctx.Done():
						return
					case <-time.After(delay):
					}
				}
			}()
			return nil
		},
		OnStop: func(context.Context) error {
			cancel()
			return nil
		},
	})
}

func NewACPConfig(cfg Config, store *sqlitestore.Store, inst instructions.Store, workspace Workspace, prompts *coordinator.Builder, catalog acp.AgentCatalog, source acp.AgentConfigSource, adapters *acpadapter.Manager, mcpServers acp.SessionMCPServers, providerSource provider.Source, modelCatalog *modelcatalog.Service, boardService *boards.Service, installed *plugins.Store, msCopilot *m365copilot.AuthService, resolveCloudProfile acpcredentials.Resolver) (acp.Config, error) {
	if err := bots.MigrateHomes(store); err != nil {
		return acp.Config{}, err
	}
	cfg.ACP.Agents = catalog
	cfg.ACP.AgentSource = source
	cfg.ACP.Adapters = adapters
	cfg.ACP.Root = store.RootDir()
	cfg.ACP.Workspace = string(workspace)
	cfg.ACP.Providers = cfg.ModelProviders
	cfg.ACP.ProviderSource = providerSource
	cfg.ACP.ModelCatalog = modelCatalog
	cfg.ACP.SystemPrompt = prompts
	cfg.ACP.ClaudePlugins = installed.ClaudePlugins
	cfg.ACP.MCPServers = mcpServers
	cfg.ACP.MicrosoftCopilot = msCopilot
	cfg.ACP.ResolveCloudProfile = resolveCloudProfile
	promptBuilder := loops.RuntimePromptBuilder{Repo: store, PromptExtras: []func(loops.Loop, loops.Run) string{bots.RoutineInstructions(store)}}
	if boardService != nil {
		promptBuilder.PromptExtras = append(promptBuilder.PromptExtras, boardService.LoopPromptExtra)
	}
	cfg.ACP.TurnNote = bots.TurnNote(store, inst)
	cfg.ACP.SteerNote = bots.SteerNote(store)
	cfg.ACP.ResumePrompt = func(session storage.Session) (promptmodule.Modules, error) {
		switch session.SourceType {
		case storage.SourceLoopRun:
			if session.SourceID == "" {
				return nil, nil
			}
			return promptBuilder.ForRun(session.SourceID, time.Now().UTC())
		case storage.SourceBot, storage.SourceBotMember:
			return bots.Prompt(store, inst, session)
		case storage.SourceBotWorker:
			return bots.WorkerPrompt(store, session)
		default:
			return nil, nil
		}
	}
	return cfg.ACP, nil
}

func agentDefaultsSeed(catalog acp.AgentCatalog) agentsettings.AgentDefaults {
	return agentsettings.AgentDefaultsFromCatalog(catalog)
}

func NewBoardService(store *sqlitestore.Store, cloud *cloudsync.Service, logger *log.Logger) *boards.Service {
	return boards.NewService(store, cloud.ActiveWorkspaceID, logger)
}

func NewBoardSessionPublisher(service *boards.Service, store *sqlitestore.Store) *boards.SessionPublisher {
	return &boards.SessionPublisher{Service: service, Sessions: store, Loops: store}
}

func NewThreadService(store *sqlitestore.Store, cloud *cloudsync.Service) *threads.Service {
	return threads.NewService(sqlitestore.NewSearchQueries(store), store).WithWorkspace(cloud.ActiveWorkspaceID)
}

func NewToolRegistry(commandManager *exectool.CommandManager, workspace Workspace, manager *acp.Manager, store *sqlitestore.Store, events *sessionevents.Bus, boardPublisher *boards.SessionPublisher, visualizations *visualize.Service) *tools.Registry {
	return tools.NewRegistry(
		&exectool.ExecCommandTool{Manager: commandManager, Workspace: string(workspace)},
		&exectool.WriteStdinTool{Manager: commandManager},
		&applypatch.Tool{
			Workspace:  string(workspace),
			ExtraRoots: []string{loops.AutomationsDir(store.RootDir())},
			PathScope:  applypatch.AbsolutePaths,
		},
		&visualizetool.GuideTool{Visualize: visualizations},
		&visualizetool.ShowCanvasTool{Visualize: visualizations},
		&visualizetool.ShowArtifactTool{},
		&boardapp.PublishTool{Publisher: boardPublisher},
		&viewimagetool.Tool{Workspace: string(workspace)},
		&agentspawn.Tool{Service: manager},
	)
}

func StartPluginRefresh(lc fx.Lifecycle, cfg Config, service *plugins.Service, logger *log.Logger) {
	if cfg.Skills.DisableSync {
		return
	}
	var cancel context.CancelFunc
	lc.Append(fx.Hook{
		OnStart: func(context.Context) error {
			ctx, stop := context.WithCancel(context.Background())
			cancel = stop
			go func() {
				sync := func() {
					if err := service.SyncSources(ctx); err != nil && ctx.Err() == nil {
						logger.WithPrefix("plugins").Warn("plugin source sync failed", "error", err)
					}
				}
				sync()
				ticker := time.NewTicker(plugins.DefaultRefreshWait)
				defer ticker.Stop()
				for {
					select {
					case <-ctx.Done():
						return
					case <-ticker.C:
						sync()
					}
				}
			}()
			return nil
		},
		OnStop: func(context.Context) error {
			if cancel != nil {
				cancel()
			}
			return nil
		},
	})
}

func CloseMemory(lc fx.Lifecycle, memory *jazmem.Memory) {
	lc.Append(fx.Hook{
		OnStop: func(context.Context) error {
			return memory.Close()
		},
	})
}

func StartMemoryScheduler(lc fx.Lifecycle, memory *memoryservice.Service) {
	lc.Append(fx.Hook{
		OnStart: func(context.Context) error {
			if memory.Enabled() {
				memory.Scheduler.Start()
			}
			return nil
		},
		OnStop: func(context.Context) error {
			memory.Scheduler.Stop()
			return nil
		},
	})
}

func NewProvider(cfg Config) (provider.Provider, error) {
	reloadable := &ReloadableProvider{
		cfg:     cfg,
		envPath: runtimeenv.Path(runtimeRoot(cfg.Root)),
	}
	return reloadable, reloadable.Reload()
}

type ReloadableProvider struct {
	mu      sync.RWMutex
	cfg     Config
	envPath string
	current provider.Provider
}

func (p *ReloadableProvider) Reload() error {
	next := buildProvider(p.cfg, p.envPath)
	p.mu.Lock()
	p.current = next
	p.mu.Unlock()
	return nil
}

func (p *ReloadableProvider) APIKeyConfigured(id string) bool {
	cfg := providerConfigWithRuntimeEnv(p.cfg.ModelProviders[id], id, p.envPath)
	return strings.TrimSpace(cfg.APIKey) != ""
}

func (p *ReloadableProvider) APIKeyEnvPath() string {
	return p.envPath
}

func (p *ReloadableProvider) Complete(ctx context.Context, req provider.Request) (provider.Response, error) {
	current := p.currentProvider()
	return current.Complete(ctx, req)
}

func (p *ReloadableProvider) StreamComplete(ctx context.Context, req provider.Request) (<-chan provider.Event, error) {
	current := p.currentProvider()
	return current.StreamComplete(ctx, req)
}

func (p *ReloadableProvider) currentProvider() provider.Provider {
	p.mu.RLock()
	current := p.current
	p.mu.RUnlock()
	if current == nil {
		return provider.UnavailableProvider{ID: "model", Reason: "provider has not loaded"}
	}
	return current
}

func buildProvider(cfg Config, envPath string) provider.Provider {
	clients := map[string]provider.Provider{}
	for _, meta := range provider.RunnableModelProviders() {
		id := meta.ID
		config := providerConfigWithRuntimeEnv(cfg.ModelProviders[id], id, envPath)
		config.Type = id
		if strings.TrimSpace(config.BaseURL) == "" {
			config.BaseURL = meta.BaseURL
		}
		client, err := modelProviderClient(id, config)
		if err != nil {
			clients[id] = provider.UnavailableProvider{ID: id, Reason: err.Error()}
			continue
		}
		clients[id] = client
	}
	if _, ok := cfg.ModelProviders[provider.ProviderMock]; ok {
		clients[provider.ProviderMock] = mockprovider.New()
	}
	return provider.NewRouter("", clients)
}

func providerConfigWithRuntimeEnv(cfg provider.ModelProviderConfig, id, envPath string) provider.ModelProviderConfig {
	if strings.TrimSpace(cfg.APIKey) != "" {
		return cfg
	}
	meta, ok := provider.RunnableModelProviderByID(id)
	if !ok || strings.TrimSpace(meta.APIKeyEnv) == "" {
		return cfg
	}
	if value, ok := runtimeenv.Lookup(envPath, meta.APIKeyEnv); ok {
		cfg.APIKey = value
	}
	return cfg
}

func runtimeRoot(root string) string {
	root = strings.TrimSpace(root)
	if root != "" {
		return root
	}
	return sqlitestore.DefaultRoot()
}

func modelProviderClient(id string, cfg provider.ModelProviderConfig) (provider.Provider, error) {
	switch id {
	case provider.ProviderOpenAI, provider.ProviderOpenRouter:
		if cfg.APIKey == "" {
			meta, _ := provider.RunnableModelProviderByID(id)
			keyEnv := meta.APIKeyEnv
			if keyEnv == "" {
				keyEnv = strings.ToUpper(id) + "_API_KEY"
			}
			return nil, fmt.Errorf("set %s or %s.apikey", keyEnv, id)
		}
		baseURL := strings.TrimSpace(cfg.BaseURL)
		if baseURL == "" {
			meta, _ := provider.RunnableModelProviderByID(id)
			baseURL = meta.BaseURL
		}
		return openaiprovider.New(baseURL, cfg.APIKey, ""), nil
	case provider.ProviderMock:
		return mockprovider.New(), nil
	default:
		return nil, fmt.Errorf("unknown provider %q; valid providers are openai, openrouter, mock", id)
	}
}

type VoiceProviders struct {
	fx.Out

	STT voice.STT
	TTS voice.TTS
}

// NewVoice returns nil providers (voice endpoints disabled) when the selected
// provider has no API key configured, rather than failing startup.
func NewVoice(cfg Config) (VoiceProviders, error) {
	stt, err := newSTT(cfg.Voice)
	if err != nil {
		return VoiceProviders{}, err
	}
	tts, err := newTTS(cfg.Voice)
	if err != nil {
		return VoiceProviders{}, err
	}
	return VoiceProviders{STT: stt, TTS: tts}, nil
}

func newSTT(cfg VoiceConfig) (voice.STT, error) {
	switch strings.ToLower(cfg.STT.Provider) {
	case "", "mistral":
		if cfg.Mistral.APIKey == "" {
			return nil, nil
		}
		return mistralvoice.New(mistralvoice.Config{
			APIKey:   cfg.Mistral.APIKey,
			BaseURL:  cfg.Mistral.BaseURL,
			STTModel: cfg.STT.Model,
		}), nil
	default:
		return nil, fmt.Errorf("unknown stt provider %q; valid providers are mistral", cfg.STT.Provider)
	}
}

func newTTS(cfg VoiceConfig) (voice.TTS, error) {
	switch strings.ToLower(cfg.TTS.Provider) {
	case "", "mistral":
		if cfg.Mistral.APIKey == "" {
			return nil, nil
		}
		return mistralvoice.New(mistralvoice.Config{
			APIKey:   cfg.Mistral.APIKey,
			BaseURL:  cfg.Mistral.BaseURL,
			TTSModel: cfg.TTS.Model,
			Voice:    cfg.TTS.Voice,
		}), nil
	default:
		return nil, fmt.Errorf("unknown tts provider %q; valid providers are mistral", cfg.TTS.Provider)
	}
}

func NewAgent(cfg Config, modelProvider provider.Provider, registry *tools.Registry) *agent.Agent {
	return &agent.Agent{
		Provider: modelProvider,
		Tools:    registry,
		DeferTools: func(name string) bool {
			return registry.InGroup(mcpruntime.RegistryGroup, name) ||
				registry.InGroup(mcpruntime.BuiltinRegistryGroup, name)
		},
		MaxTurns: agent.DefaultMaxTurns,
	}
}

func ConnectACPCompletion(manager *acp.Manager, a *agent.Agent, store *sqlitestore.Store, locks *sessionlock.Locks, events *sessionevents.Bus, prompts *coordinator.Builder, logger *log.Logger) {
	manager.Events = events
	manager.Done = func(ctx context.Context, job acp.Job) {
		completeACP(ctx, a, store, locks, events, prompts, logger.WithPrefix("coordinator"), job)
	}
}

func completeACP(ctx context.Context, a *agent.Agent, store *sqlitestore.Store, locks *sessionlock.Locks, events *sessionevents.Bus, prompts *coordinator.Builder, logger *log.Logger, job acp.Job) {
	if job.ParentID == "" {
		return
	}
	logger.Info("acp child finished, handling parent completion", "child", job.ID, "parent", job.ParentID, "state", job.State)
	unlock := locks.Lock(job.ParentID)

	parent, err := store.LoadSession(job.ParentID)
	if err != nil {
		unlock()
		logger.Error("loading parent session failed", "parent", job.ParentID, "error", err)
		setStoredSessionError(store, job.ParentID, err.Error())
		return
	}
	if usesExternalACPAgent(parent) {
		unlock()
		return
	}
	defer unlock()
	messages, err := store.LoadMessages(job.ParentID)
	if err != nil {
		logger.Error("loading parent messages failed", "parent", job.ParentID, "error", err)
		setStoredSessionError(store, job.ParentID, err.Error())
		return
	}
	// Append-only: a full-list save would clobber rows persisted after our load.
	completion := provider.DeveloperMessage(acp.CompletionPrompt(job, "the user"))
	if err := store.AppendMessages(job.ParentID, completion); err != nil {
		logger.Error("appending completion note failed", "parent", job.ParentID, "error", err)
		setStoredSessionError(store, job.ParentID, err.Error())
		return
	}
	messages = append(messages, completion)
	// Same per-turn prompt rules as Jaz turns: derive fresh, never persist
	// (older sessions stored it as their first message; skip that copy).
	for len(messages) > 0 && messages[0].OfSystem != nil {
		messages = messages[1:]
	}
	prompt, err := prompts.SystemPrompt()
	if err != nil {
		logger.Error("building system prompt failed", "parent", job.ParentID, "error", err)
		setStoredSessionError(store, job.ParentID, err.Error())
		return
	}
	if prompt := strings.TrimSpace(prompt); prompt != "" {
		messages = append([]provider.Message{provider.SystemMessage(prompt)}, messages...)
	}
	ctx = sessioncontext.WithSessionID(ctx, job.ParentID)
	result, err := a.Complete(ctx, provider.Request{
		Provider:        parent.ModelProvider,
		Model:           parent.Model,
		ReasoningEffort: parent.ReasoningEffort,
		Messages:        messages,
		Tools:           jazagent.ToolDefinitionsForSurface(a.Tools, ""),
	})
	if err != nil {
		logger.Error("coordinator follow-up failed", "parent", job.ParentID, "error", err)
		content := fmt.Sprintf("ACP session %s finished, but coordinator follow-up failed: %v", job.Slug, err)
		_ = store.AppendMessages(job.ParentID, provider.AssistantMessage(content, nil))
		setStoredSessionError(store, job.ParentID, err.Error())
		events.Publish(sessionevents.Event{SessionID: job.ParentID, Type: "assistant", Content: content, ACP: acp.EventFromJob(job)})
		return
	}
	if len(result.Messages) > len(messages) {
		_ = store.AppendMessages(job.ParentID, result.Messages[len(messages):]...)
	}
	_ = store.AddUsage(job.ParentID, storage.Usage{
		InputTokens:           result.Usage.InputTokens,
		CachedInputTokens:     result.Usage.CachedInputTokens,
		CachedWriteTokens:     result.Usage.CachedWriteTokens,
		OutputTokens:          result.Usage.OutputTokens,
		ReasoningOutputTokens: result.Usage.ReasoningOutputTokens,
		TotalTokens:           result.Usage.TotalTokens,
	})
	if content := provider.MessageContent(result.Message); content != "" {
		events.Publish(sessionevents.Event{SessionID: job.ParentID, Type: "assistant", Content: content, ACP: acp.EventFromJob(job)})
	}
	setStoredSessionStatus(store, job.ParentID, storage.StatusIdle)
}

func setStoredSessionStatus(store *sqlitestore.Store, sessionID, status string) {
	if status == "" {
		return
	}
	session, err := store.LoadSession(sessionID)
	if err != nil {
		return
	}
	session.Status = status
	if status != storage.StatusError {
		session.Error = ""
	}
	_ = store.SaveSession(session)
}

func setStoredSessionError(store *sqlitestore.Store, sessionID, message string) {
	session, err := store.LoadSession(sessionID)
	if err != nil {
		return
	}
	session.Status = storage.StatusError
	session.Error = firstNonEmpty(message, session.Error, "Unknown error.")
	_ = store.SaveSession(session)
}

func usesExternalACPAgent(session storage.Session) bool {
	if session.RuntimeRef == nil {
		return false
	}
	agentName := acp.CanonicalAgentName(session.RuntimeRef.Agent)
	return agentName != "" && agentName != acp.AgentJaz
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

package acp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"strings"
	"sync"
	"time"

	"github.com/charmbracelet/log"
	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/acp-transport/jsonrpc"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/promptmodule"
	"github.com/gluonfield/jaz/backend/internal/provider"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/worktrees"
	"github.com/gluonfield/jaz/protocol"
)

const (
	StateStarting = "starting"
	StateRunning  = "running"
	StateIdle     = "idle"
	StateFailed   = "failed"
	// StateInterrupted ends a turn whose delivery is unknown; storage interruption is resumable.
	StateInterrupted = "interrupted"
	StateCancelled   = "cancelled"
	StateNotRunning  = "not_running"
)

const (
	StopReasonEndTurn        = "end_turn"
	StopReasonCancelled      = "cancelled"
	StopReasonParked         = "parked"
	StopReasonServerShutdown = "server_shutdown"
)

const (
	MCPServerPolicyAll                = ""
	MCPServerPolicyWidget             = "widget"
	MCPServerPolicyBot                = "bot"
	MCPServerPolicyMemorySearchWorker = "memory_search_worker"
	MCPServerPolicyMemorySourceWorker = "memory_source_worker"
	MCPServerPolicyRetiredWorker      = "retired_worker"
)

type Store interface {
	storage.SessionGoalStore
	CreateSession(storage.CreateSession) (storage.Session, error)
	LoadSession(string) (storage.Session, error)
	CheckTaskAdmission(string) error
	LinkCommitmentThread(bot, thread string, commitment int64) error
	ListSessions(storage.SessionFilter) ([]storage.Session, error)
	SaveSession(storage.Session) error
	StartSessionTurn(string, storage.Turn, ...storage.Message) error
	ClaimTurn(string, storage.Turn) (bool, error)
	OweTurn(string, storage.Turn) error
	UpdateTurn(id string, update storage.TurnUpdate, messages ...storage.Message) error
	KeepTurnSteers(id string, n int) error
	SetTurnRetries(id string, retries int) error
	SetTurnPromptState(id, agentSessionID string, startedAt time.Time, state storage.PromptState) error
	UpdateSessionModel(id, model, effort string) error
	UpdateSessionStatus(id, status, errorMessage string, attentionAt time.Time) error
	ClaimQueuedTurn(storage.Session, storage.QueuedMessage) error
	UpdateSessionTitleFromRuntime(id, title string) (storage.Session, bool, error)
	ReplaceRuntimeSessionID(id, oldID, newID string) (bool, error)
	TouchSessionAttention(string) error
	SetBackgroundWork(id string, live bool) error
	storage.SessionTranscriptReader
	storage.MessageAppender
	storage.SessionEventStore
	LoadLatestACPTurn(context.Context, string) ([]sessionevents.Event, error)
}

type Manager struct {
	cfg          Config
	agents       AgentConfigSource
	store        Store
	log          *log.Logger
	TurnFinished func(context.Context, Job)
	// TurnEnding delivers final output before publishing a successful turn's end.
	TurnEnding func(Job)
	Projects   *projects.Service
	// ThreadStarted hears of each thread an agent starts, with its first
	// prompt.
	ThreadStarted func(storage.Session, string)

	Events     *sessionevents.Bus
	MCPCatalog MCPCatalog
	// PublishWidget backs the _jaz.dev/widget/publish extension method; the
	// session id is the jaz session linked to the calling agent's ACP session.
	PublishWidget func(WidgetPublishRequest) (WidgetPublishResult, error)

	mu             sync.RWMutex
	budgetMu       sync.Mutex
	jobsByID       map[string]*jobState
	jobsBySlug     map[string]*jobState
	jobsByACP      map[string]*jobState
	processes      map[string]*agentProcess
	turnReaders    map[string]int
	pendingDiscard map[string]*jobState

	pendingPermission map[string]*pendingPermission
	permissionMu      sync.Mutex

	transcriptBuffers acpTranscriptBuffers
	projectionMu      sync.Mutex
	projections       map[string]*eventProjection

	// serialize a thread's resumes so concurrent sends can't start two agent
	// processes for it
	resumeLocks *sessionlock.Locks
	inputLocks  *sessionlock.Locks

	// admission orders new work against Close: what is admitted under its
	// read lock is in place before Close stops work, and nothing is once
	// closed.
	admission    sync.RWMutex
	closed       bool
	launches     sync.WaitGroup
	launchCtx    context.Context
	stopLaunches context.CancelFunc

	advertisedModels sync.Map
}

type SpawnRequest struct {
	ParentID string
	ACPAgent string
	Slug     string
	Title    string
	// TitleLocked keeps Title over generated and runtime-reported titles.
	TitleLocked bool
	// Directory selects a project on the server. Relative paths are resolved
	// inside the Jaz workspace; omitted paths use a permanent per-chat home.
	Directory string
	// Home gives the session a permanent directory of its own instead: one
	// under this root named after the session's id, created if missing.
	Home string
	// Worktree runs the session on a disposable git worktree of Directory.
	Worktree bool
	// Folders are further directories the session works in beside Directory.
	Folders []Folder
	// Branch selects the base branch/ref for Worktree. Empty means Directory's HEAD.
	Branch string
	// Model overrides the agent's configured model for this session (empty
	// keeps the agent default).
	Model string
	// StoredModel marks Model as saved earlier, as a bot's, a routine's or a
	// Settings worker's is, rather than named by this request.
	StoredModel bool
	// ModelProvider selects the model provider for agents that support a choice.
	ModelProvider string
	// ReasoningEffort overrides the agent's configured reasoning effort for this
	// session (empty keeps the agent default).
	ReasoningEffort string
	// SourceType/SourceID tag sessions created by backend automation such as loops.
	SourceType  string
	SourceID    string
	WorkspaceID string
	// SpaceID files the thread in a project, whose instructions and memory
	// its agent then receives.
	SpaceID                  string
	projectSelector          string
	CloudCredentialProfileID string
	ArtifactSurface          string
	MCPServerPolicy          string
	// TurnContextExtensions is appended to newly admitted turns.
	TurnContextExtensions promptmodule.Modules
	// Commitment is the bot's commitment a thread it starts serves.
	Commitment int64
}

type SendRequest struct {
	ExpectedTurnID  string
	Receipt         *storage.TurnReceipt
	QueuedSteer     *storage.QueuedMessage
	questionAnswer  string
	ClientRequestID string
	Session         string
	Message         string
	Contexts        []storage.MessageContext
	Attachments     []storage.Attachment
	Completion      CompletionMode
	PlanRequested   bool
	GoalRequested   bool
	ParentVisible   bool
	// FromUser is set only at a human input boundary.
	FromUser bool
	// From is the thread whose agent sent Message, when known.
	From string
	// Commitment is the task of the bot From that Message continues the
	// thread for.
	Commitment int64
	// ParentOutput is what the parent turn that sent Message was answering;
	// the result goes on to answer it.
	ParentOutput *storage.TurnOutput
	transcript   sendTranscriptMode
}

type CompactRequest struct {
	Session string
}

const (
	ActiveOperationCompact = "compact"
	CompactCommand         = "/compact"
)

type SteerRequest = SendRequest

type InteractiveAnswer struct {
	Session       string
	RequestID     string
	OptionID      string
	Text          string
	Answers       map[string]InteractiveAnswerValue
	PlanRequested bool
	ParentVisible bool
}

type WaitRequest struct {
	Session string
	Timeout time.Duration
}

type SpawnResult struct {
	Status    string `json:"status"`
	SessionID string `json:"session_id"`
	Slug      string `json:"slug"`
	ACPAgent  string `json:"acp_agent"`
	Cwd       string `json:"cwd,omitempty"`
	State     string `json:"state"`
	// Session is the persisted row, handed to in-process callers (the HTTP
	// create handler) so they don't re-read what Spawn just wrote. Excluded from
	// the tool-facing JSON above.
	Session storage.Session `json:"-"`
}

func NewManager(store Store, cfg Config, logger *log.Logger) *Manager {
	agents := cfg.AgentSource
	if agents == nil {
		agents = MergeAgents(nil, cfg.Agents)
	}
	if logger == nil {
		logger = log.Default()
	}
	launchCtx, stopLaunches := context.WithCancel(context.Background())
	m := &Manager{
		launchCtx:         launchCtx,
		stopLaunches:      stopLaunches,
		cfg:               cfg,
		agents:            agents,
		store:             store,
		log:               logger.WithPrefix("acp"),
		jobsByID:          make(map[string]*jobState),
		jobsBySlug:        make(map[string]*jobState),
		jobsByACP:         make(map[string]*jobState),
		processes:         make(map[string]*agentProcess),
		turnReaders:       make(map[string]int),
		pendingDiscard:    make(map[string]*jobState),
		pendingPermission: make(map[string]*pendingPermission),
		projections:       make(map[string]*eventProjection),
		resumeLocks:       sessionlock.New(),
		inputLocks:        sessionlock.New(),
	}
	return m
}

// providers returns the current effective provider set. It reads the live
// ProviderSource (so a runtime add/edit/delete reaches the next spawn) when one
// is configured, falling back to the static Providers snapshot used by tests and
// the read-time auth/readiness probes.
func (m *Manager) providers() map[string]provider.ModelProviderConfig {
	if m.cfg.ProviderSource != nil {
		return m.cfg.ProviderSource.Providers()
	}
	return m.cfg.Providers
}

type agentConn struct {
	mcpProcess
	cloudOAuth     cloudOAuthLease
	state          *connectionState
	conn           jsonrpc.MessageConn
	peer           *jsonrpc.Peer
	cancel         context.CancelFunc
	closed         <-chan struct{}
	initRaw        json.RawMessage
	startupContext string
	mcpServers     []json.RawMessage
	stderr         *processStderrTail
	promptTracker  *promptTrackingConn
}

func (c *agentConn) close() {
	_ = c.peer.Close()
	c.cancel()
	if c.stderr != nil {
		<-c.stderr.done
	}
}

func (c *agentConn) withProcessStderr(err error) error {
	return withProcessStderr(err, c.stderr)
}

func (m *Manager) trackPromptSends(c *agentConn, job *jobState) {
	if c.promptTracker != nil {
		c.promptTracker.trackPrompts(func(id string) error {
			return m.promptSending(job, id)
		}, func() {
			m.promptSent(job)
			m.publishSessionChanged(job.ID)
		}, func(id string) {
			m.promptAnswered(job, id)
		})
	}
}

func (m *Manager) connect(ctx context.Context, name string, cfg AgentConfig, cwd string, session storage.Session, extensions string, auth *cloudLaunchAuth) (*agentConn, error) {
	startup, err := m.startupContext(ctx, name, cwd, session, extensions)
	if err != nil {
		return nil, err
	}
	tools := &mcpProcess{mcpPolicy: effectiveMCPServerPolicy(session), mcpRevision: m.mcpRevision()}
	return m.connectWithHandler(ctx, name, cfg, cwd, session.RuntimeRef.ArtifactSurface, startup, tools, auth, jsonrpc.HandlerFunc(m.handleJSONRPC))
}

func (m *Manager) connectWithHandler(ctx context.Context, name string, cfg AgentConfig, cwd, artifactSurface, startupContext string, tools *mcpProcess, launchAuth *cloudLaunchAuth, handler jsonrpc.Handler) (_ *agentConn, err error) {
	modelMetadata, err := m.resolveCodexCustomProviderModelMetadata(name, cfg)
	if err != nil {
		return nil, err
	}
	env, err := m.processEnvPrepared(name, cfg)
	if err != nil {
		return nil, err
	}
	if tools != nil && cfg.URL == "" && !cfg.BuiltinBridge && m.cfg.Workspace != "" {
		paths, err := worktrees.Environment(m.cfg.Workspace, mcpsession.ID(ctx))
		if err != nil {
			return nil, err
		}
		maps.Copy(env, paths)
	}
	if modelMetadata != "" {
		env[codexModelMetadataEnv] = modelMetadata
	}
	// Codex ACP predicts each next prompt with an extra model call; skip it
	// where nobody writes one. The adapter reads this as each session opens.
	if CanonicalAgentName(name) == AgentCodex && !watchedSourceType(sessioncontext.SourceType(ctx)) {
		env["CODEX_ACP_PROMPT_SUGGESTIONS"] = "false"
	}
	launchPrompt := ""
	policy := MCPServerPolicyAll
	if tools != nil {
		policy = tools.mcpPolicy
	}
	if cfg.URL == "" && agentPolicyForAgent(name).systemPromptAtLaunch {
		launchPrompt, err = m.systemPrompt(ctx, artifactSurface, policy)
		if err != nil {
			return nil, err
		}
		launchPrompt = promptmodule.New(launchPrompt, startupContext).Text()
		startupContext = ""
	}
	var profile string
	antigravitySession := tools != nil && CanonicalAgentName(name) == AgentAntigravity
	if antigravitySession {
		profile, launchAuth, err = m.antigravityLaunchProfile(ctx, cwd, policy, env, &cfg, launchAuth)
		if err != nil {
			return nil, err
		}
	}
	runCtx, cancel := context.WithCancel(context.Background())
	conn, stderr, err := m.openConn(runCtx, name, cfg, env, cwd, launchPrompt, launchAuth)
	if err != nil {
		cancel()
		removeAntigravityProfile(profile)
		return nil, err
	}
	if profile != "" {
		cancel = closeAntigravityProfile(cancel, stderr.done, profile)
	}
	promptTracker := newPromptTrackingConn(conn)
	state := newConnectionState()
	peer := jsonrpc.NewPeer(promptTracker, state.handler(m, handler))
	ac := &agentConn{state: state, conn: promptTracker, peer: peer, cancel: cancel, closed: runCtx.Done(), stderr: stderr, promptTracker: promptTracker}
	if launchAuth != nil && launchAuth.initial.OAuth != nil {
		ac.cloudOAuth = cloudOAuthLease{
			workspaceID: launchAuth.workspaceID,
			profileID:   launchAuth.initial.ID,
			version:     launchAuth.initial.Version,
			expiresAt:   launchAuth.initial.OAuth.ExpiresAt,
		}
	}
	defer func() {
		if err != nil {
			ac.close()
		}
	}()
	go func() {
		defer cancel()
		err := peer.Serve(runCtx)
		if err != nil && !errors.Is(err, context.Canceled) {
			m.setServeErr(peer, err)
		}
	}()

	initRaw, err := peer.Call(ctx, acpschema.AgentMethodInitialize, acpschema.InitializeRequest{
		ProtocolVersion: acpschema.ProtocolVersion(acpschema.ProtocolVersionNumber),
		ClientInfo: &acpschema.Implementation{
			Name:    "jaz",
			Title:   "Jaz",
			Version: "0.1.0",
		},
		ClientCapabilities: &acpschema.ClientCapabilities{
			Meta: map[string]any{
				protocol.ACPTurnContextMeta: true,
				protocol.ACPAssistantMeta:   true,
				"terminal-auth":             true,
				"terminal_output_delta":     true,
				"jetbrains":                 map[string]any{"air": map[string]any{"version": 1, "capabilities": []string{"asyncTasks", "recommendedValue", "sessionFailure"}}},
				"jaz.dev/widget":            map[string]any{"version": 1},
			},
			FS: &acpschema.FileSystemCapabilities{
				ReadTextFile:  true,
				WriteTextFile: true,
			},
			Elicitation: &acpschema.ElicitationCapabilities{Form: &acpschema.ElicitationFormCapabilities{}},
		},
	})
	if err != nil {
		return nil, fmt.Errorf("initialize acp agent: %w", withProcessStderr(err, stderr))
	}
	var initialized acpschema.InitializeResponse
	if err := json.Unmarshal(initRaw, &initialized); err != nil {
		return nil, fmt.Errorf("decode acp initialization: %w", err)
	}
	if initialized.ProtocolVersion != acpschema.ProtocolVersion(acpschema.ProtocolVersionNumber) {
		return nil, fmt.Errorf("unsupported acp protocol version %d", initialized.ProtocolVersion)
	}
	state.initialized(initRaw)
	if antigravitySession && (startupContext != "" || m.cfg.SystemPrompt != nil) && !supportsAntigravityPrompt(initialized.AgentCapabilities) {
		return nil, errors.New("Antigravity does not advertise systemPrompt.append and would drop Jaz startup instructions")
	}
	if !boolMeta(initialized.Meta, protocol.ACPTurnContextMeta) {
		if startupContext != "" && agentPolicyForAgent(name).systemPromptAtLaunch {
			return nil, fmt.Errorf("remote ACP agent %q lacks a context field for Jaz startup instructions", name)
		}
		ac.startupContext = startupContext
	}
	methodID, missingAuth := autoAuthMethod(name, initRaw, env, launchAuth != nil)
	if methodID != "" {
		if _, err := peer.Call(ctx, acpschema.AgentMethodAuthenticate, acpschema.AuthenticateRequest{MethodID: methodID}); err != nil {
			return nil, fmt.Errorf("authenticate acp agent: %w", withProcessStderr(err, stderr))
		}
	} else if len(missingAuth) > 0 {
		return nil, fmt.Errorf("authenticate acp agent %q: missing %s", name, strings.Join(missingAuth, " or "))
	}
	if err := state.awaitAdvertisedModel(ctx, runCtx.Done(), name, cfg); err != nil {
		return nil, err
	}
	ac.initRaw = initRaw
	if tools != nil {
		ac.mcpProcess = *tools
		ac.mcpServers = []json.RawMessage{}
		if profile == "" {
			ac.mcpServers = m.mcpServersForAgent(ctx, initRaw, policy)
			ac.mcpRefresh = supportedMCPRefresh(initRaw, policy)
		}
		ac.mcpAttached = fullMCPPolicy(policy) && (profile != "" || m.cfg.MCPServers != nil && supportsHTTPMCP(initRaw))
	}
	return ac, nil
}

// sessionMeta builds the session _meta payload for prompt and agent-specific
// options.
func (m *Manager) sessionMeta(ctx context.Context, agent string, cfg AgentConfig, artifactSurface, mcpServerPolicy, sourceType, startupContext string) (map[string]any, error) {
	var native []map[string]any
	if CanonicalAgentName(agent) == AgentClaude && cfg.ManagedAdapter == AgentClaude && m.cfg.ClaudePlugins != nil {
		selected, err := m.cfg.ClaudePlugins()
		if err != nil {
			return nil, err
		}
		for _, plugin := range selected {
			native = append(native, map[string]any{"type": "local", "path": plugin.Path, "skipMcpDiscovery": true})
		}
	}
	meta, err := m.sessionPromptMeta(ctx, agent, artifactSurface, mcpServerPolicy, startupContext)
	if err != nil {
		return nil, err
	}
	meta = agentPolicyForAgent(agent).mergeSessionMeta(meta, cfg, sourceType)
	if len(native) > 0 {
		if meta == nil {
			meta = map[string]any{}
		}
		nestedMap(nestedMap(meta, "claudeCode"), "options")["plugins"] = native
	}
	return meta, nil
}

// An adapter that persists the system prompt in provider history must not
// receive it again when restoring a session. Restore still carries non-prompt options.
func (m *Manager) sessionRestoreMeta(ctx context.Context, agent string, cfg AgentConfig, artifactSurface, mcpServerPolicy, sourceType, startupContext string) (map[string]any, error) {
	policy := agentPolicyForAgent(agent)
	if policy.promptPersistsOnRestore {
		return policy.mergeSessionMeta(nil, cfg, sourceType), nil
	}
	return m.sessionMeta(ctx, agent, cfg, artifactSurface, mcpServerPolicy, sourceType, startupContext)
}

func (m *Manager) sessionPromptMeta(ctx context.Context, agent, artifactSurface, mcpServerPolicy, startupContext string) (map[string]any, error) {
	if agentPolicyForAgent(agent).systemPromptAtLaunch {
		return nil, nil
	}
	prompt, err := m.systemPrompt(ctx, artifactSurface, mcpServerPolicy)
	if err != nil {
		return nil, err
	}
	prompt = promptmodule.New(prompt, startupContext).Text()
	if prompt == "" {
		return nil, nil
	}
	return systemPromptMeta(agent, prompt), nil
}

// Folder is a further working directory of a session; Worktree runs the
// session on a worktree of it, as SpawnRequest.Worktree does for Directory.
type Folder struct {
	Path     string
	Worktree bool
}

type newSessionRequest struct {
	Meta                  map[string]any    `json:"_meta,omitempty"`
	Cwd                   string            `json:"cwd"`
	AdditionalDirectories []string          `json:"additionalDirectories,omitempty"`
	MCPServers            []json.RawMessage `json:"mcpServers"`
}

func (m *Manager) newACPProtocolSession(ctx context.Context, ac *agentConn, label string, req newSessionRequest) (acpSessionInfo, error) {
	sessionRaw, err := ac.peer.Call(ctx, acpschema.AgentMethodSessionNew, req)
	if err != nil {
		return acpSessionInfo{}, withSignInHint(fmt.Errorf("create acp %s session: %w", label, ac.withProcessStderr(err)))
	}
	var acpSession acpschema.NewSessionResponse
	if err := json.Unmarshal(sessionRaw, &acpSession); err != nil {
		return acpSessionInfo{}, err
	}
	if acpSession.SessionID == "" {
		return acpSessionInfo{}, fmt.Errorf("acp session/new returned empty session id")
	}
	ac.state.initial = sessionRaw
	return newACPSessionInfo(sessionRaw, acpSession), nil
}

// An agent answers ACP auth_required when its stored sign-in no longer works.
const signInHint = "sign in again in Settings → Agents"

func withSignInHint(err error) error {
	var rpcErr *jsonrpc.Error
	if errors.As(err, &rpcErr) && rpcErr.Code == int(acpschema.ErrorCode32000) {
		return fmt.Errorf("%s: %w", signInHint, err)
	}
	return err
}

func (m *Manager) newACPSession(ctx context.Context, ac *agentConn, agent string, cfg AgentConfig, cwd string, session storage.Session) (acpSessionInfo, error) {
	meta, err := m.sessionMeta(ctx, agent, cfg, session.RuntimeRef.ArtifactSurface, effectiveMCPServerPolicy(session), session.SourceType, ac.startupContext)
	if err != nil {
		return acpSessionInfo{}, err
	}
	return m.newACPProtocolSession(ctx, ac, "agent", newSessionRequest{
		Meta:                  meta,
		Cwd:                   cwd,
		AdditionalDirectories: m.additionalDirectories(ac.initRaw, session),
		MCPServers:            ac.mcpServers,
	})
}

type createdSession struct {
	Request SpawnRequest
	Config  AgentConfig
	Session storage.Session
}

func (m *Manager) CreateSession(ctx context.Context, req SpawnRequest) (storage.Session, error) {
	created, err := m.createSession(ctx, req, nil)
	if err != nil {
		return storage.Session{}, err
	}
	return created.Session, nil
}

// Store the opening with the directory so a restart can claim it if we stop before publication.
func (m *Manager) createSession(ctx context.Context, req SpawnRequest, queue []storage.QueuedMessage) (createdSession, error) {
	req, cfg, effort, err := m.prepareSessionConfig(ctx, req)
	if err != nil {
		return createdSession{}, err
	}
	session, err := m.store.CreateSession(m.storedSessionInput(req, cfg, effort))
	if err != nil {
		return createdSession{}, err
	}
	if req.SourceType == storage.SourceBotWorker && m.cfg.ResumePrompt != nil {
		modules, err := m.cfg.ResumePrompt(session)
		if err != nil {
			return createdSession{}, m.abandonSession(session, err)
		}
		req.TurnContextExtensions = req.TurnContextExtensions.Append(modules...)
	}
	recordDirectory := func(cwd, project string) error {
		defer worktrees.LockCheckout(m.cfg.Workspace, cwd)()
		session.RuntimeRef.Cwd = cwd
		session.RuntimeRef.ProjectPath = project
		return m.store.SaveSession(session)
	}
	absCwd, projectPath, err := m.prepareSessionDir(ctx, req, cfg, session.Slug, session.ID, recordDirectory)
	if err != nil {
		return createdSession{}, m.abandonSession(session, err)
	}
	if session.RuntimeRef.AdditionalDirectories, err = m.prepareFolders(ctx, req.Folders, session.Slug, session.ID); err != nil {
		return createdSession{}, m.abandonSession(session, err)
	}
	session.QueuedMessages = queue
	if err := recordDirectory(absCwd, projectPath); err != nil {
		return createdSession{}, m.abandonSession(session, err)
	}
	if len(queue) > 0 {
		session.QueuedMessages = nil
		if err := m.store.ClaimQueuedTurn(session, queue[0]); err != nil {
			return createdSession{}, m.abandonSession(session, err)
		}
	}
	m.publishSessionChanged(session.ID)
	return createdSession{Request: req, Config: cfg, Session: session}, nil
}

func (m *Manager) prepareSessionConfig(ctx context.Context, req SpawnRequest) (SpawnRequest, AgentConfig, string, error) {
	req, err := m.botThread(req)
	if err != nil {
		return req, AgentConfig{}, "", err
	}
	configured, cfg, effort, err := m.spawnConfig(ctx, req)
	if errors.Is(err, errNoSelectableAgent) && req.SourceType == storage.SourceBot {
		req.ACPAgent = AgentCodex
	} else if err != nil {
		return configured, AgentConfig{}, "", err
	} else {
		req = configured
	}
	req.WorkspaceID = m.spawnWorkspace(req)
	if err := m.placeDelegatedThread(ctx, &req); err != nil {
		return req, AgentConfig{}, "", err
	}
	if req.SourceType == storage.SourceBotWorker && m.cfg.Workspace != "" && req.createsWorktree() {
		if err := worktrees.CheckSpace(ctx, m.cfg.Workspace); err != nil {
			return req, cfg, effort, err
		}
	}
	if req.Directory == "" && req.Home == "" && !req.Worktree {
		req.Home = runtimefiles.New(m.cfg.Root).Chats
	}
	return req, cfg, effort, nil
}

// abandonSession records why a session never started and archives it, so a
// request that failed leaves no thread behind in the sidebar.
func (m *Manager) abandonSession(session storage.Session, err error) error {
	session.Status = storage.StatusError
	session.Error = err.Error()
	session.Archived = true
	session.QueuedMessages = nil
	_ = m.store.SaveSession(session)
	return err
}

func (m *Manager) Spawn(ctx context.Context, req SpawnRequest) (SpawnResult, error) {
	ctx, finish, err := m.beginLaunch(ctx)
	if err != nil {
		return SpawnResult{}, err
	}
	defer finish()
	created, err := m.createSession(ctx, req, nil)
	if err != nil {
		return SpawnResult{}, err
	}
	job, err := m.startSession(ctx, created, StateIdle)
	if err != nil {
		return SpawnResult{}, m.abandonSession(created.Session, err)
	}
	return SpawnResult{
		Status:    "created",
		SessionID: job.ID,
		Slug:      job.Slug,
		ACPAgent:  job.ACPAgent,
		Cwd:       job.Cwd,
		State:     StateIdle,
		Session:   created.Session,
	}, nil
}

// startSession starts the agent of a session createSession stored, as the
// request that created it asked, and registers its job in state.
func (m *Manager) startSession(ctx context.Context, created createdSession, state string) (*jobState, error) {
	req := created.Request
	cfg := created.Config
	session := created.Session
	absCwd := session.RuntimeRef.Cwd
	ctx = m.scopedSessionContext(ctx, session)
	auth, err := m.cloudLaunchAuth(ctx, cfg.cloudCredentialProfileID, 0)
	if err != nil {
		return nil, err
	}
	ac, err := m.connect(ctx, req.ACPAgent, cfg, absCwd, session, req.TurnContextExtensions.Text(), auth)
	if err != nil {
		return nil, err
	}
	if err := validateProcessLifecycle(req.ACPAgent, cfg, ac.initRaw); err != nil {
		ac.close()
		return nil, err
	}
	acpSession, err := m.newACPSession(ctx, ac, req.ACPAgent, cfg, absCwd, session)
	if err != nil {
		ac.close()
		return nil, err
	}
	modes, err := m.configuredModeState(ctx, ac, req.ACPAgent, acpSession, cfg)
	if err != nil {
		ac.close()
		return nil, err
	}
	acpSessionID := string(acpSession.response.SessionID)
	materializesOnPrompt := sessionMaterializesOnPrompt(req.ACPAgent, cfg)
	if !materializesOnPrompt {
		session.RuntimeRef.SessionID = acpSessionID
		if updated, err := m.store.ReplaceRuntimeSessionID(session.ID, "", acpSessionID); !updated {
			ac.close()
			return nil, errors.Join(err, fmt.Errorf("record provider session %s of %s", acpSessionID, session.ID))
		}
	}
	process := newAgentProcess(ac)
	job := newIdleJob(session, req.ACPAgent, acpSessionID, absCwd, modes)
	job.turnContextExtensions = req.TurnContextExtensions.Strings()
	job.State = state
	job.setPromptCapabilities(ac.initRaw)
	if err := m.register(job, process); err != nil {
		ac.close()
		return nil, err
	}
	ac.state.attach(m, job, cfg)
	m.trackPromptSends(ac, job)
	m.log.Info("spawned agent session", "agent", job.ACPAgent, "session", job.ID, "acp_session", job.ACPSession)
	return job, nil
}

func (m *Manager) initializeModeState(ctx context.Context, peer *jsonrpc.Peer, agentName string, session acpSessionInfo) (ModeState, error) {
	acpModes := session.response.Modes
	modes := modeStateFromACP(acpModes)
	if session.configOptions.planConfigID != "" {
		modes.PlanModeID = "plan"
		modes.planConfigID = session.configOptions.planConfigID
	}
	if acpModes == nil {
		return modes, nil
	}
	target := preferredBaselineModeID(agentName, acpModes.AvailableModes)
	if target == "" {
		target = baselineModeID(agentName, modes)
	}
	if target != "" && modes.CurrentModeID != target {
		if err := m.setSessionMode(ctx, peer, session.response.SessionID, target); err != nil {
			return modes, err
		}
		modes.CurrentModeID = target
	}
	return modes, nil
}

func (m *Manager) configuredAgent(name string) (AgentConfig, bool, error) {
	return m.agents.AgentConfig(CanonicalAgentName(name))
}

// Agents lists the names of configured ACP agents for session runtimes.
func (m *Manager) Agents() []string {
	names, err := m.agents.EnabledAgentNames()
	if err != nil {
		m.log.Warn("loading configured acp agents failed", "error", err)
		return []string{}
	}
	return SelectableAgentNames(names)
}

func (m *Manager) projectOf(session storage.Session) string {
	if m.Projects == nil {
		return session.SpaceID
	}
	id, err := m.Projects.ProjectOf(session)
	if err != nil {
		m.log.Warn("project unavailable", "session", session.ID, "error", err)
		return session.SpaceID
	}
	return id
}

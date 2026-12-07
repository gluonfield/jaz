package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/acpadapter"
	"github.com/gluonfield/jaz/backend/internal/agent"
	"github.com/gluonfield/jaz/backend/internal/boards"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/coordinator"
	"github.com/gluonfield/jaz/backend/internal/gitinfo"
	repoapi "github.com/gluonfield/jaz/backend/internal/httpapi/repo"
	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/jaztools"
	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/m365copilot"
	"github.com/gluonfield/jaz/backend/internal/managedtool"
	mcpconfig "github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/media"
	"github.com/gluonfield/jaz/backend/internal/memoryservice"
	"github.com/gluonfield/jaz/backend/internal/modelcatalog"
	"github.com/gluonfield/jaz/backend/internal/pathsafe"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/provider"
	"github.com/gluonfield/jaz/backend/internal/serverconfig"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/backend/internal/skills"
	"github.com/gluonfield/jaz/backend/internal/sourcequeue"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/terminal"
	"github.com/gluonfield/jaz/backend/internal/threads"
	"github.com/gluonfield/jaz/backend/internal/voice"
)

type ACPManager interface {
	CreateSession(context.Context, acp.SpawnRequest) (storage.Session, error)
	Spawn(context.Context, acp.SpawnRequest) (acp.SpawnResult, error)
	CheckSpawn(acp.SpawnRequest) error
	Send(context.Context, acp.SendRequest) (acp.Job, error)
	SendNow(context.Context, acp.SendRequest) (acp.Job, error)
	ResumeInterruptedTurn(context.Context, string) error
	StartInternalTurn(context.Context, acp.InternalTurnRequest) (acp.Job, error)
	ContinueGoal(context.Context, string) (acp.Job, error)
	Compact(context.Context, acp.CompactRequest) (acp.Job, error)
	Steer(context.Context, acp.SteerRequest) (acp.Job, error)
	SendSideChat(context.Context, acp.SideChatRequest) error
	Status(string) (acp.Job, error)
	StreamStatus(string) (acp.StreamView, error)
	RetainStream(string) func()
	WithStoppedSessions([]string, func() error) error
	RunUtilityPrompt(context.Context, acp.UtilityPromptRequest) (string, error)
	Agents() []string
	AnswerInteractive(context.Context, acp.InteractiveAnswer) error
	Cancel(context.Context, string) (acp.Job, error)
	Stop(context.Context, string) (acp.Job, error)
}

type MCPRuntime interface {
	mcpconfig.ServerReader
	Refresh(context.Context)
	RefreshServer(context.Context, string) mcpconfig.ServerStatus
	Status(string) mcpconfig.ServerStatus
	Test(context.Context, mcpconfig.Server) mcpconfig.ServerStatus
	Authorize(context.Context, mcpconfig.Server, mcpconfig.AuthorizeOptions) mcpconfig.ServerStatus
}

type ModelCatalog interface {
	AgentModels(agent string) []modelcatalog.Model
	ProviderModels(id string) ([]modelcatalog.Model, error)
}

type ACPAdapterStatusReader interface {
	Status(name string) acpadapter.Status
	Prepare(context.Context, string) error
}

type ManagedToolStatusReader interface {
	Status(name string, env map[string]string) managedtool.Status
	Prepare(context.Context, string, map[string]string) error
}

type CloudBridge interface {
	ActiveWorkspaceID() string
	GetSession(context.Context, string) (storage.Session, bool, error)
	CreateThread(context.Context, cloudsync.CreateThreadRequest) (storage.Session, error)
	StreamEvents(context.Context, string, int64, func(sessionevents.Event)) error
	UpdateUserState(context.Context, string, string, storage.CloudThreadUserStatePatch) (storage.Session, json.RawMessage, error)
	CancelThread(context.Context, string, string) (json.RawMessage, int, error)
}

type Server struct {
	Agent                *agent.Agent
	Store                storage.Store
	Cloud                CloudBridge
	Routes               Routes
	ThreadRoutes         ThreadRoutes
	PublicRoutes         PublicRoutes
	ACP                  ACPManager
	ACPAdapters          ACPAdapterStatusReader
	ManagedTools         ManagedToolStatusReader
	MicrosoftCopilot     *m365copilot.AuthService
	MCP                  MCPRuntime
	Locks                *sessionlock.Locks
	Events               *sessionevents.Bus
	Loops                *loops.Service
	RoutineOwner         loops.OwnerFunc
	Threads              *threads.Service
	Projects             *projects.Service
	Boards               *boards.Service
	STT                  voice.STT
	TTS                  voice.TTS
	ModelProviderRuntime provider.ReloadableProvider
	ModelCatalog         ModelCatalog
	// Providers is the live registry of effective model providers (catalog +
	// application.yaml + DB customs). Read it through modelProviders().
	Providers    provider.Source
	AgentCatalog acp.AgentCatalog
	AuthKey      string
	ServerConfig serverconfig.Config
	Instructions instructions.Store
	// Prompts derives the system prompt fresh per turn from disk, so skill
	// and prompt-file edits apply without a restart.
	Prompts    *coordinator.Builder
	PluginsDir func() string
	Root       string
	// Workspace is the directory sessions run within; the new-thread directory
	// picker browses it (confined by pathsafe).
	Workspace string
	Log       *log.Logger

	// Memory owns the embedded jazmem instance, its enabled gate, scheduler,
	// and MCP surface.
	Memory                *memoryservice.Service
	JazTools              *jaztools.Service
	SourceProjectionQueue sourceQueueStatsReader
	MemorySourceQueue     sourceQueueStatsReader

	Terminal     *terminal.Manager
	terminalOnce sync.Once

	acpAuthLoginJobs      sync.Map
	activeLocalTurns      sync.Map
	cloudLocalQueueDrains sync.Map
	acpAuthProbes         acpAuthProbeCache
	antigravityAuth       atomic.Pointer[acpAuthTurn]
	worktreePruneMu       sync.Mutex
	assetKeyOnce          sync.Once
	assetKey              []byte
	sseKeepaliveInterval  time.Duration
}

type sourceQueueStatsReader interface {
	Stats(context.Context) (sourcequeue.Stats, error)
}

type Route struct {
	Pattern string
	Handler http.Handler
}

type Routes []Route

// ThreadRoute serves a thread of the active workspace. A thread that lives in
// Cloud is forwarded there.
type ThreadRoute struct {
	Pattern string
	Handle  func(http.ResponseWriter, *http.Request, storage.Session)
}

type ThreadRoutes []ThreadRoute

type PublicRoute struct {
	Match   func(*http.Request) bool
	Handler http.Handler
}

type PublicRoutes []PublicRoute

func (s *Server) logger() *log.Logger {
	if s.Log != nil {
		return s.Log
	}
	return log.Default()
}

type messageRecordStore interface {
	LoadMessageRecords(string) ([]storage.Message, error)
}

type reasoningMessageStore interface {
	SaveMessagesWithReasoning(string, []provider.Message, map[int]string) error
}

type mediaReasoningMessageStore interface {
	SaveMessagesWithReasoningAndMedia(string, []provider.Message, map[int]string, map[string][]media.Ref) error
}

type usageStore interface {
	AddUsage(string, storage.Usage) error
}

func (s *Server) resolveWorkspaceDir(directory string) (string, error) {
	if strings.TrimSpace(s.Workspace) == "" {
		return "", fmt.Errorf("workspace is not configured")
	}
	cwd, err := pathsafe.Resolve(s.Workspace, directory)
	if err != nil {
		return "", err
	}
	return cwd, os.MkdirAll(cwd, 0o755)
}

func (s *Server) handleListACPAgents(w http.ResponseWriter, r *http.Request) {
	agents := []string{}
	if s.ACP != nil {
		agents = s.ACP.Agents()
	}
	writeJSON(w, http.StatusOK, map[string]any{"agents": agents})
}

// Caps for the @-mention file index: enough to cover a working tree's
// surface without shipping a monorepo over the wire.
const workspaceFileIndexMaxEntries = 5000
const workspaceFileIndexMaxDepth = 8

// handleListWorkspaceFiles returns a file/directory index of a session working
// directory for the composer's @-mention picker. Relative paths stay confined
// to the workspace; absolute paths are server-side project directories. Inside
// a git repository the index follows .gitignore (tracked + untracked files via
// git ls-files); elsewhere it falls back to a breadth-first walk that skips
// dotfiles and dependency/build directories. The echoed absolute root lets the
// client expand tagged entries to full paths.
func (s *Server) handleListWorkspaceFiles(w http.ResponseWriter, r *http.Request) {
	abs, err := s.resolveWorkspaceFileRoot(r.URL.Query().Get("path"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	var entries []pathsafe.Entry
	var truncated bool
	if files, gitErr := gitinfo.ListFiles(r.Context(), abs); gitErr == nil {
		entries, truncated = pathsafe.EntriesFromFiles(files, workspaceFileIndexMaxEntries)
	} else if entries, truncated, err = pathsafe.Tree(abs, workspaceFileIndexMaxDepth, workspaceFileIndexMaxEntries); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"root": abs, "entries": entries, "truncated": truncated})
}

func (s *Server) activeWorkspaceID() string {
	if s.Cloud != nil {
		if ws := s.Cloud.ActiveWorkspaceID(); ws != "" {
			return ws
		}
	}
	return storage.LocalWorkspaceID
}

func (s *Server) activePluginsDir() string {
	if s.PluginsDir != nil {
		return s.PluginsDir()
	}
	return ""
}

func (s *Server) proxyCloud(w http.ResponseWriter, r *http.Request) bool {
	p, ok := s.Cloud.(interface {
		ProxyActiveWorkspace(http.ResponseWriter, *http.Request) bool
	})
	return ok && p.ProxyActiveWorkspace(w, r)
}

// handleListSkills lists the skill catalog for the composer's $-mention picker.
func (s *Server) handleListSkills(w http.ResponseWriter, r *http.Request) {
	if s.proxyCloud(w, r) {
		return
	}
	var (
		catalog skills.Catalog
		err     error
	)
	if r.URL.Query().Has("path") {
		cwd, resolveErr := s.resolveWorkspaceFileRoot(r.URL.Query().Get("path"))
		if resolveErr != nil {
			writeError(w, http.StatusBadRequest, resolveErr)
			return
		}
		catalog, err = skills.LoadForWorkspaceWithPluginsDir(s.Root, cwd, s.activePluginsDir(), nil)
	} else {
		catalog, err = skills.LoadFromPluginsDir(s.Root, s.activePluginsDir(), nil)
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"skills": catalog.Skills})
}

func (s *Server) handleGetSession(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/v1/sessions/")
	sessionRef, action, hasAction := strings.Cut(rest, "/")
	if sessionRef == "" {
		writeError(w, http.StatusNotFound, fmt.Errorf("not found"))
		return
	}
	session, err := s.Store.LoadSession(sessionRef)
	if err == nil && (s.activeWorkspaceID() != storage.LocalWorkspaceID || storage.NormalizeWorkspaceID(session.WorkspaceID) != storage.LocalWorkspaceID) {
		err = storage.ErrSessionNotFound
	}
	if err != nil {
		if s.Cloud != nil {
			cloudSession, found, cloudErr := s.Cloud.GetSession(r.Context(), sessionRef)
			if cloudErr == nil && found {
				if !hasAction {
					writeJSON(w, http.StatusOK, sessionview.Public(cloudSession))
					return
				}
				if action == "events" {
					s.streamCloudSessionEvents(w, r, cloudSession.ID)
					return
				}
				writeError(w, http.StatusNotFound, fmt.Errorf("not found"))
				return
			}
		}
		writeError(w, http.StatusNotFound, err)
		return
	}
	if !hasAction {
		writeJSON(w, http.StatusOK, sessionview.Public(session))
		return
	}
	if id, ok := strings.CutPrefix(action, "attachments/"); ok {
		s.handleAttachmentContent(w, r, session, id)
		return
	}
	switch action {
	case "events":
		s.streamSessionEvents(w, r, session.ID)
	case "transcript":
		s.writeSessionTranscript(w, r, session)
	case "repo":
		s.handleSessionRepo(w, r, session)
	case "repo/merge-branches":
		repoapi.MergeBranches(w, r, optionalCwd(session))
	case "repo/changes":
		s.handleSessionRepoChanges(w, r, session)
	case "repo/diff":
		s.handleSessionRepoDiff(w, r, session)
	case "file":
		s.handleSessionFile(w, r, session)
	case "terminal":
		s.handleSessionTerminal(w, r, session)
	default:
		writeError(w, http.StatusNotFound, fmt.Errorf("not found"))
	}
}

func (s *Server) handleSessionAction(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/v1/sessions/")
	sessionRef, action, ok := strings.Cut(rest, "/")
	if !ok || !knownSessionAction(action) {
		writeError(w, http.StatusNotFound, fmt.Errorf("not found"))
		return
	}
	if sessionRef == "" {
		writeError(w, http.StatusBadRequest, fmt.Errorf("session id is required"))
		return
	}
	session, err := s.Store.LoadSession(sessionRef)
	if err == nil && (s.activeWorkspaceID() != storage.LocalWorkspaceID || storage.NormalizeWorkspaceID(session.WorkspaceID) != storage.LocalWorkspaceID) {
		err = storage.ErrSessionNotFound
	}
	if err != nil {
		if s.Cloud != nil {
			cloudSession, found, cloudErr := s.Cloud.GetSession(r.Context(), sessionRef)
			if cloudErr == nil && found {
				s.handleCloudSessionAction(w, r, cloudSession, action)
				return
			}
		}
		writeError(w, http.StatusNotFound, err)
		return
	}

	if action == "archive" || action == "unarchive" {
		archived := action == "archive"
		unlock := s.lockSession(session.ID)
		session, err = s.setSessionArchivedState(session.ID, archived)
		unlock()
		if err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		if archived {
			s.pruneManagedWorktreesSoon()
		}
		s.publishSessionChanged(session.ID)
		writeJSON(w, http.StatusOK, sessionview.Public(session))
		return
	}
	if action == "pin" || action == "unpin" {
		unlock := s.lockSession(session.ID)
		err := s.Store.SetPinned(session.ID, action == "pin")
		unlock()
		if err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		session, err = s.Store.LoadSession(session.ID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		s.publishSessionChanged(session.ID)
		writeJSON(w, http.StatusOK, sessionview.Public(session))
		return
	}
	if action == "seen" {
		if !session.Unread {
			writeJSON(w, http.StatusOK, sessionview.Public(session))
			return
		}
		if err := s.Store.SetThreadUnread(session.ID, false); err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		session, err = s.Store.LoadSession(session.ID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		s.publishSessionChanged(session.ID)
		writeJSON(w, http.StatusOK, sessionview.Public(session))
		return
	}
	if action == "rename" {
		var req renameSessionRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		title := strings.TrimSpace(req.Title)
		if title == "" {
			writeError(w, http.StatusBadRequest, fmt.Errorf("title is required"))
			return
		}
		if err := s.Store.UpdateSessionTitle(session.ID, title); err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		session, err = s.Store.LoadSession(session.ID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		s.publishSessionChanged(session.ID)
		writeJSON(w, http.StatusOK, sessionview.Public(session))
		return
	}
	if action == "attachments" {
		if r.Method != http.MethodPost {
			writeError(w, http.StatusNotFound, fmt.Errorf("not found"))
			return
		}
		s.handleUploadAttachment(w, r, session)
		return
	}
	if action == "queue" {
		s.handleQueueAction(w, r, session)
		return
	}
	if action == "repo/push" {
		s.handleSessionRepoPush(w, r, session)
		return
	}
	if action == "repo/commit" {
		s.handleSessionRepoCommit(w, r, session)
		return
	}
	if action == "repo/merge" {
		s.handleSessionRepoMerge(w, r, session)
		return
	}
	if action == "repo/merge-branches" {
		repoapi.MergeBranches(w, r, optionalCwd(session))
		return
	}
	if action == "repo/merge-from-main" {
		s.handleSessionRepoMergeFromMain(w, r, session)
		return
	}
	if action == "repo/restore-worktree" {
		s.handleSessionRepoRestoreWorktree(w, r, session)
		return
	}
	if action == "cancel" {
		logger := s.logger().With("session", session.ID, "runtime", session.Runtime)
		logger.Info("cancel requested", "status", session.Status)
		if session.Runtime == storage.RuntimeACP && s.ACP != nil {
			ctx, cancel := serverActionContext()
			defer cancel()
			if _, err := s.ACP.Stop(ctx, session.ID); err != nil {
				logger.Error("acp cancel failed", "error", err)
				writeError(w, http.StatusInternalServerError, err)
				return
			}
		} else if session.Status == storage.StatusRunning {
			// No live turn to stop (server restarted mid-turn) — unstick it.
			logger.Info("no live turn, forcing status idle")
			s.setSessionStatus(session, storage.StatusIdle)
			s.publishMessagesChanged(session.ID)
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}
	if action == "compact" {
		s.handleSessionCompact(w, r, session)
		return
	}
	if action == "interactive-response" || action == "permission" {
		if s.ACP == nil {
			writeError(w, http.StatusInternalServerError, fmt.Errorf("acp manager is not configured"))
			return
		}
		var req interactiveResponseRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		ctx, cancel := serverActionContext()
		defer cancel()
		if err := s.ACP.AnswerInteractive(ctx, acp.InteractiveAnswer{
			Session:       session.ID,
			RequestID:     req.RequestID,
			OptionID:      req.OptionID,
			Text:          req.Text,
			Answers:       req.Answers,
			PlanRequested: req.PlanRequested,
			ParentVisible: req.ParentVisible,
		}); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}
	var req streamRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	input := acp.SendRequest{
		Session:       session.ID,
		Message:       req.Message,
		FromUser:      true,
		PlanRequested: req.PlanRequested,
		GoalRequested: req.GoalRequested,
	}
	if isACPCompactCommand(input.Message) {
		if !sessionview.SupportsCompact(session) {
			writeError(w, http.StatusBadRequest, fmt.Errorf("compact is not available for this session"))
			return
		}
	} else {
		attachments, err := s.ResolveAttachments(session.ID, req.AttachmentIDs)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		input.Attachments = attachments
		input.Contexts = storage.NormalizeMessageContexts(append(storage.SelectionContexts(req.Quotes), req.Contexts...))
		if !storage.HasMessageContent(req.Message, input.Contexts, attachments) {
			writeError(w, http.StatusBadRequest, fmt.Errorf("message is required"))
			return
		}
		if err := s.validateGoalRequest(session, req.GoalRequested); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, fmt.Errorf("streaming unsupported"))
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()

	switch session.Runtime {
	case storage.RuntimeACP:
		s.streamACPSession(w, flusher, r.Context(), session, input)
	default:
		writeSSE(w, flusher, agent.StreamEvent{Type: agent.StreamError, Error: fmt.Sprintf("unknown session runtime %q", session.Runtime)})
		writeSSE(w, flusher, agent.StreamEvent{Type: agent.StreamDone})
	}
}

// Tells subscribed pages (including ones opened mid-turn) to refetch messages.
func (s *Server) publishMessagesChanged(sessionID string) {
	if s.Events == nil {
		return
	}
	s.Events.Publish(sessionevents.Event{SessionID: sessionID, Type: "assistant"})
}

func (s *Server) publishSessionChanged(sessionID string) {
	if s.Events == nil {
		return
	}
	s.Events.Publish(sessionevents.Event{SessionID: sessionID, Type: sessionevents.TypeSession})
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

func (s *Server) setSessionStatus(session storage.Session, status string) {
	s.setSessionStatusWithError(session, status, "")
}

func (s *Server) setSessionError(session storage.Session, message string) {
	s.setSessionStatusWithError(session, storage.StatusError, message)
}

func (s *Server) setSessionStatusWithError(session storage.Session, status, message string) {
	if status == "" {
		return
	}
	errorMessage := ""
	if status == storage.StatusError {
		errorMessage = message
		if errorMessage == "" {
			if current, err := s.Store.LoadSession(session.ID); err == nil {
				errorMessage = current.Error
			}
		}
		errorMessage = firstNonEmpty(errorMessage, "Unknown error.")
	}
	var attentionAt time.Time
	if status == storage.StatusIdle || status == storage.StatusError {
		attentionAt = time.Now().UTC()
	}
	if s.Store.UpdateSessionStatus(session.ID, status, errorMessage, attentionAt) == nil {
		s.publishSessionChanged(session.ID)
	}
}

func (s *Server) addUsage(sessionID string, usage *provider.Usage) {
	if usage == nil {
		return
	}
	if usageStore, ok := s.Store.(usageStore); ok {
		_ = usageStore.AddUsage(sessionID, storage.Usage{
			InputTokens:           usage.InputTokens,
			CachedInputTokens:     usage.CachedInputTokens,
			CachedWriteTokens:     usage.CachedWriteTokens,
			OutputTokens:          usage.OutputTokens,
			ReasoningOutputTokens: usage.ReasoningOutputTokens,
			TotalTokens:           usage.TotalTokens,
		})
	}
}

func titleFromMessage(message string) string {
	words := strings.Fields(message)
	if len(words) == 0 {
		return ""
	}
	if len(words) > 6 {
		words = words[:6]
	}
	title := strings.Join(words, " ")
	title = strings.Trim(title, " \t\r\n.,!?;:")
	if len(title) > 64 {
		title = strings.TrimSpace(title[:64])
	}
	return title
}

func (s *Server) lockSession(ids ...string) func() {
	if s.Locks == nil {
		return func() {}
	}
	return s.Locks.Lock(ids...)
}

func writeSSE(w http.ResponseWriter, flusher http.Flusher, event agent.StreamEvent) {
	writeStreamFrame(w, flusher, event.Type, event)
}

func writeStreamFrame(w http.ResponseWriter, flusher http.Flusher, kind string, event any) {
	data, err := json.Marshal(event)
	if err != nil {
		return
	}
	_, _ = fmt.Fprintf(w, "event: %s\n", kind)
	_, _ = fmt.Fprintf(w, "data: %s\n\n", data)
	flusher.Flush()
}

type messageRequest struct {
	Message       string                   `json:"message"`
	Contexts      []storage.MessageContext `json:"contexts,omitempty"`
	Quotes        []string                 `json:"quotes,omitempty"`
	AttachmentIDs []string                 `json:"attachment_ids,omitempty"`
}

type streamRequest struct {
	messageRequest
	PlanRequested bool `json:"plan_requested,omitempty"`
	GoalRequested bool `json:"goal_requested,omitempty"`
	Voice         bool `json:"voice,omitempty"`
}

type renameSessionRequest struct {
	Title string `json:"title"`
}

type interactiveResponseRequest struct {
	RequestID     string                                `json:"request_id"`
	OptionID      string                                `json:"option_id"`
	Text          string                                `json:"text,omitempty"`
	Answers       map[string]acp.InteractiveAnswerValue `json:"answers,omitempty"`
	PlanRequested bool                                  `json:"plan_requested,omitempty"`
	ParentVisible bool                                  `json:"parent_visible,omitempty"`
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]any{"error": err.Error()})
}

package jaztools

import (
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/apps"
	"github.com/gluonfield/jaz/backend/internal/atlas"
	"github.com/gluonfield/jaz/backend/internal/boards"
	"github.com/gluonfield/jaz/backend/internal/bots"
	"github.com/gluonfield/jaz/backend/internal/browsercontrol"
	"github.com/gluonfield/jaz/backend/internal/computercontrol"
	"github.com/gluonfield/jaz/backend/internal/connections"
	"github.com/gluonfield/jaz/backend/internal/loops"
	mcpconfig "github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/mcpdeferred"
	"github.com/gluonfield/jaz/backend/internal/mcpschema"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/memoryservice"
	"github.com/gluonfield/jaz/backend/internal/places"
	"github.com/gluonfield/jaz/backend/internal/plugins"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/serverconfig"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessiongoal"
	jazsettings "github.com/gluonfield/jaz/backend/internal/settings"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/threads"
	"github.com/gluonfield/jaz/backend/internal/vault"
	"github.com/gluonfield/jaz/backend/internal/visualize"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	ServerID   = "jaztools"
	ServerName = "jaztools"
	Version    = "0.1.0"
)

const (
	surfaceQueryParam        = "jaztools_surface"
	widgetSurfaceName        = "widget"
	botSurfaceName           = "bot"
	memorySearchSurfaceName  = "memory_search_worker"
	memorySourceSurfaceName  = "memory_source_worker"
	retiredWorkerSurfaceName = "retired_worker"
)

func ServerConfig(url string) mcpconfig.Server {
	return mcpconfig.Server{
		ID:        ServerID,
		Name:      ServerName,
		Transport: mcpconfig.TransportStreamableHTTP,
		URL:       strings.TrimSpace(url),
		Enabled:   true,
		Headers: []mcpconfig.Header{{
			Name:  mcpsession.HeaderName,
			Value: mcpsession.HeaderPlaceholder,
		}},
	}
}

type Service struct {
	swarm            *swarmTools
	Memory           *memoryservice.Service
	browserSettings  storage.SettingsStorage
	browserBackend   browsercontrol.Backend
	vaultService     *vault.Service
	vaultBrowser     vault.BrowserFiller
	vaultBroker      vault.InteractionBroker
	computerSettings storage.SettingsStorage
	computerBackend  computercontrol.Backend

	loopTools      *loops.MCPTools
	botTools       *bots.MCPTools
	agentTools     *acp.MCPTools
	threadTools    *threads.Service
	titleTools     *threads.TitleTools
	goalTools      *sessiongoal.MCPTools
	calendarTools  *connections.CalendarMCPTools
	gmailTools     *connections.GmailMCPTools
	whatsAppTools  *connections.WhatsAppMCPTools
	telegramTools  *connections.TelegramMCPTools
	connections    *connections.Service
	pluginStore    *plugins.Store
	visualizeTools *visualize.Service
	pluginTools    *plugins.MCPTools
	mapTools       *places.MCPTools
	boardPublisher *boards.SessionPublisher
	appsService    *apps.Service
	atlas          *atlas.Service
	projectTools   *projects.MCPTools
	sessions       sessionSource

	url string

	mu          sync.Mutex
	thread      serverSlot
	cloudThread serverSlot
	widget      serverSlot
	bot         serverSlot
	search      serverSlot
	source      serverSlot
	retired     serverSlot
	canvas      serverSlot
	handlerOnce sync.Once
	handler     http.Handler
	responses   toolResponses
}

type toolSurface int

const (
	threadSurface toolSurface = iota
	cloudThreadSurface
	widgetSurface
	botSurface
	searchWorkerSurface
	sourceWorkerSurface
	retiredWorkerSurface
	canvasSurface
)

type surfaceSlot struct {
	surface toolSurface
	slot    *serverSlot
}

type serverSlot struct {
	swarmTools    bool
	once          sync.Once
	server        *mcp.Server
	memoryTools   bool
	agentTools    bool
	browserTools  bool
	vaultTools    bool
	computerTools bool
	threadTools   bool
	appsTools     bool
	projectTools  bool
}

type sessionSource interface {
	LoadSession(id string) (storage.Session, error)
}

type goalStoreAdapter struct {
	storage.SessionStore
	storage.UsageEventStore
}

func New(
	memory *memoryservice.Service,
	urls serverconfig.URLs,
	events *sessionevents.Bus,
	sessions storage.SessionStore,
	usage storage.UsageEventStore,
	boardPublisher *boards.SessionPublisher,
	calendarTools *connections.CalendarMCPTools,
	gmailTools *connections.GmailMCPTools,
	whatsAppTools *connections.WhatsAppMCPTools,
	telegramTools *connections.TelegramMCPTools,
	connectionService *connections.Service,
	installed *plugins.Store,
	visualizeTools *visualize.Service,
	atlas *atlas.Service,
) *Service {
	return &Service{
		Memory:         memory,
		calendarTools:  calendarTools,
		gmailTools:     gmailTools,
		whatsAppTools:  whatsAppTools,
		telegramTools:  telegramTools,
		connections:    connectionService,
		pluginStore:    installed,
		visualizeTools: visualizeTools,
		atlas:          atlas,
		pluginTools:    &plugins.MCPTools{Plugins: installed, Presenter: visualizeTools},
		mapTools:       &places.MCPTools{Presenter: visualizeTools, Client: &http.Client{Timeout: 10 * time.Second}},
		goalTools:      newGoalTools(events, sessions, usage),
		titleTools:     &threads.TitleTools{Store: sessions, Events: events},
		boardPublisher: boardPublisher,
		sessions:       sessions,
		url:            strings.TrimSpace(urls.JazToolsMCP),
	}
}

func newGoalTools(events *sessionevents.Bus, sessions storage.SessionStore, usage storage.UsageEventStore) *sessiongoal.MCPTools {
	store := goalStoreAdapter{
		SessionStore:    sessions,
		UsageEventStore: usage,
	}
	return sessiongoal.NewMCPTools(sessiongoal.New(store, events))
}

func (s *Service) URL() string {
	return s.url
}

func (s *Service) SetLoops(service loops.MCPService, opts ...loops.MCPOption) {
	s.loopTools = loops.NewMCPTools(service, opts...)
}

func (s *Service) SetBots(tools *bots.MCPTools) {
	s.botTools = tools
}

func (s *Service) SetApps(service *apps.Service) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.appsService = service
	s.syncAppsTools()
}

func (s *Service) SetAgents(service acp.MCPService) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.agentTools = acp.NewMCPTools(service)
	s.syncAgentTools()
}

func (s *Service) SetBrowser(store storage.SettingsStorage, backend browsercontrol.Backend) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.browserSettings = store
	s.browserBackend = backend
	for _, current := range s.slots() {
		if current.slot.server != nil && current.slot.browserTools {
			browsercontrol.RemoveMCPTools(current.slot.server)
			current.slot.browserTools = false
		}
	}
	s.syncBrowserTools()
}

func (s *Service) SetVault(service *vault.Service, browser vault.BrowserFiller, broker vault.InteractionBroker) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.vaultService = service
	s.vaultBrowser = browser
	s.vaultBroker = broker
	for _, current := range s.slots() {
		if current.slot.server != nil && current.slot.vaultTools {
			vault.RemoveMCPTools(current.slot.server)
			current.slot.vaultTools = false
		}
	}
	s.syncVaultTools()
}

func (s *Service) SetThreads(service *threads.Service) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.threadTools = service
	s.syncThreadTools()
}

// SetProjects gives chats the tools that read their project's files.
func (s *Service) SetProjects(tools *projects.MCPTools) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.projectTools = tools
	for _, current := range s.slots() {
		s.syncProjectToolsFor(current.slot, current.surface)
	}
}

func (s *Service) syncProjectToolsFor(slot *serverSlot, surface toolSurface) {
	if surface.workerOnly() || surface == widgetSurface || slot.server == nil || slot.projectTools || s.projectTools == nil {
		return
	}
	s.projectTools.AddTo(slot.server)
	slot.projectTools = true
}

func (s *Service) Server() *mcp.Server {
	return s.server(threadSurface)
}

func (s *Service) server(surface toolSurface) *mcp.Server {
	slot := s.slot(surface)
	slot.once.Do(func() {
		server := s.newServer(surface)
		s.mu.Lock()
		slot.server = server
		s.syncAgentToolsFor(slot, surface)
		s.syncThreadToolsFor(slot, surface)
		s.syncSwarmTools(slot, surface)
		s.syncAppsToolsFor(slot, surface)
		s.syncProjectToolsFor(slot, surface)
		s.syncMemoryToolsFor(slot, surface)
		s.syncBrowserToolsFor(slot, surface)
		s.syncVaultToolsFor(slot, surface)
		s.syncComputerToolsFor(slot, surface)
		s.mu.Unlock()
	})
	return slot.server
}

func (s *Service) slots() []surfaceSlot {
	return []surfaceSlot{
		{surface: threadSurface, slot: &s.thread},
		{surface: cloudThreadSurface, slot: &s.cloudThread},
		{surface: widgetSurface, slot: &s.widget},
		{surface: botSurface, slot: &s.bot},
		{surface: searchWorkerSurface, slot: &s.search},
		{surface: sourceWorkerSurface, slot: &s.source},
		{surface: retiredWorkerSurface, slot: &s.retired},
		{surface: canvasSurface, slot: &s.canvas},
	}
}

func (s *Service) slot(surface toolSurface) *serverSlot {
	switch surface {
	case cloudThreadSurface:
		return &s.cloudThread
	case searchWorkerSurface:
		return &s.search
	case sourceWorkerSurface:
		return &s.source
	case widgetSurface:
		return &s.widget
	case botSurface:
		return &s.bot
	case retiredWorkerSurface:
		return &s.retired
	case canvasSurface:
		return &s.canvas
	default:
		return &s.thread
	}
}

func (s *Service) newServer(surface toolSurface) *mcp.Server {
	server := mcp.NewServer(&mcp.Implementation{
		Name:    ServerName,
		Title:   "Jaz Tools",
		Version: Version,
	}, &mcp.ServerOptions{
		Instructions: "Use get_turn_context to read a reply or selection attached to the turn, or to refresh Jaz context after the session started.",
	})
	server.AddReceivingMiddleware(mcpschema.GeminiParameters(nil))
	if surface == retiredWorkerSurface {
		return server
	}
	mcp.AddTool(server, &mcp.Tool{
		Name:        "get_turn_context",
		Description: "Read the current thread's Jaz instructions and turn context, including project or bot context and attached replies, selections, or voice transcripts.",
	}, s.turnContext)
	if surface.workerOnly() {
		return server
	}
	s.titleTools.AddTo(server)
	if surface != cloudThreadSurface && surface != widgetSurface {
		s.atlas.AddTo(server, s.sessions)
	}
	if surface != cloudThreadSurface {
		s.loopTools.AddTo(server)
		if s.botTools != nil {
			s.botTools.AddTo(server)
			if surface == botSurface {
				s.botTools.AddBotTo(server)
			}
		}
	}
	if (surface == threadSurface || surface == cloudThreadSurface || surface == botSurface || surface == canvasSurface) && s.goalTools != nil {
		s.goalTools.AddTo(server)
	}
	if surface != cloudThreadSurface {
		s.calendarTools.AddTo(server)
		s.gmailTools.AddTo(server)
		s.whatsAppTools.AddTo(server)
		s.telegramTools.AddTo(server)
		plugins.AddSearchTools(server, s.pluginStore, s.connections)
	}
	switch surface {
	case widgetSurface:
		s.visualizeTools.AddGuideTo(server)
		boards.AddMCPTools(server, s.boardPublisher)
	case canvasSurface:
		// A canvas thread's visuals belong on its board, not in the narrow chat
		// beside it.
		s.visualizeTools.AddCanvasTo(server)
	default:
		s.visualizeTools.AddGuideTo(server)
		s.visualizeTools.AddShowWidgetTo(server)
		s.visualizeTools.AddCanvasTo(server)
		s.mapTools.AddTo(server)
		if surface != cloudThreadSurface {
			s.pluginTools.AddTo(server)
		}
	}
	return server
}

func (s *Service) Sync() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.syncThreadTools()
	s.syncAgentTools()
	s.syncAppsTools()
	s.syncMemoryTools()
	s.syncBrowserTools()
	s.syncVaultTools()
	for _, current := range s.slots() {
		s.syncComputerToolsFor(current.slot, current.surface)
	}
}

func (s *Service) Handler() http.Handler {
	s.handlerOnce.Do(func() {
		s.handler = s.responses.wrap(mcpdeferred.Wrap(mcp.NewStreamableHTTPHandler(func(r *http.Request) *mcp.Server {
			return s.server(s.surface(r))
		}, &mcp.StreamableHTTPOptions{
			JSONResponse:   true,
			SessionTimeout: 30 * time.Minute,
		})))
	})
	return s.handler
}

func (s *Service) surface(r *http.Request) toolSurface {
	requested := strings.ToLower(strings.TrimSpace(r.URL.Query().Get(surfaceQueryParam)))
	switch requested {
	case memorySearchSurfaceName:
		return searchWorkerSurface
	case memorySourceSurfaceName:
		return sourceWorkerSurface
	case retiredWorkerSurfaceName:
		return retiredWorkerSurface
	case widgetSurfaceName:
		return widgetSurface
	case botSurfaceName:
		return botSurface
	}
	if requested != "" {
		return retiredWorkerSurface
	}
	session, _ := s.sessionFromRequest(r)
	if sourced, found := surfaceBySourceType[session.SourceType]; found {
		return sourced
	}
	if session.RuntimeRef != nil && visualize.NormalizeSurface(session.RuntimeRef.ArtifactSurface) == visualize.SurfaceCanvas {
		return canvasSurface
	}
	widget := s.isWidgetSession(session.ID)
	// A bot's routine run speaks through the bot, with the bot's tools.
	if session.SourceType == storage.SourceLoopRun && session.ParentID != "" && !widget {
		return botSurface
	}
	if session.WorkspaceID != "" && session.WorkspaceID != storage.LocalWorkspaceID {
		return cloudThreadSurface
	}
	if widget {
		return widgetSurface
	}
	return threadSurface
}

// surfaceBySourceType routes a session identified by its source type to its
// tool surface: a backend worker to its restricted one, a bot to its own.
var surfaceBySourceType = map[string]toolSurface{
	storage.SourceBot:               botSurface,
	storage.SourceBotMember:         botSurface,
	storage.SourceMemorySearch:      searchWorkerSurface,
	storage.SourceMemorySource:      sourceWorkerSurface,
	storage.SourceMemoryDream:       sourceWorkerSurface,
	storage.LegacySourceBrowserTask: retiredWorkerSurface,
}

func (s *Service) isWidgetSession(id string) bool {
	return id != "" && s.boardPublisher != nil && s.boardPublisher.WidgetSurfaceForSession(id)
}

func (s *Service) sessionFromRequest(r *http.Request) (storage.Session, bool) {
	sessionID := strings.TrimSpace(r.Header.Get(mcpsession.HeaderName))
	if sessionID == "" || s.sessions == nil {
		return storage.Session{}, false
	}
	session, err := s.sessions.LoadSession(sessionID)
	if err != nil {
		return storage.Session{}, false
	}
	return session, true
}

func (s *Service) syncMemoryTools() {
	for _, current := range s.slots() {
		s.syncMemoryToolsFor(current.slot, current.surface)
	}
}

func (s *Service) syncAgentTools() {
	for _, current := range s.slots() {
		s.syncAgentToolsFor(current.slot, current.surface)
	}
}

func (s *Service) syncBrowserTools() {
	for _, current := range s.slots() {
		s.syncBrowserToolsFor(current.slot, current.surface)
	}
}

func (s *Service) syncVaultTools() {
	for _, current := range s.slots() {
		s.syncVaultToolsFor(current.slot, current.surface)
	}
}

func (s *Service) syncThreadTools() {
	s.syncThreadToolsFor(&s.thread, threadSurface)
	s.syncThreadToolsFor(&s.cloudThread, cloudThreadSurface)
	s.syncThreadToolsFor(&s.widget, widgetSurface)
	s.syncThreadToolsFor(&s.canvas, canvasSurface)
}

func (s *Service) syncAppsTools() {
	s.syncAppsToolsFor(&s.thread, threadSurface)
	s.syncAppsToolsFor(&s.bot, botSurface)
}

func (s *Service) syncAppsToolsFor(slot *serverSlot, surface toolSurface) {
	if (surface != threadSurface && surface != botSurface) || slot.server == nil || slot.appsTools || s.appsService == nil {
		return
	}
	apps.AddMCPTools(slot.server, s.appsService, s.sessions)
	slot.appsTools = true
}

func (s *Service) syncAgentToolsFor(slot *serverSlot, surface toolSurface) {
	if surface.workerOnly() || slot.server == nil || slot.agentTools || s.agentTools == nil {
		return
	}
	s.agentTools.AddTo(slot.server)
	slot.agentTools = true
}

func (s *Service) syncThreadToolsFor(slot *serverSlot, surface toolSurface) {
	if surface.workerOnly() || slot.server == nil || slot.threadTools || s.threadTools == nil {
		return
	}
	s.threadTools.AddMCPTools(slot.server)
	slot.threadTools = true
}

func (s *Service) syncMemoryToolsFor(slot *serverSlot, surface toolSurface) {
	if slot.server == nil || surface == retiredWorkerSurface || surface == cloudThreadSurface {
		return
	}
	if s.Memory.MCPToolsEnabled() {
		if !slot.memoryTools {
			s.addMemoryTools(slot.server, surface)
			slot.memoryTools = true
		}
		return
	}
	if slot.memoryTools {
		s.removeMemoryTools(slot.server, surface)
		slot.memoryTools = false
	}
}

func (s *Service) syncBrowserToolsFor(slot *serverSlot, surface toolSurface) {
	if surface.workerOnly() || slot.server == nil || s.browserSettings == nil {
		return
	}
	if jazsettings.BrowserEnabled(s.browserSettings) {
		if !slot.browserTools {
			browsercontrol.AddMCPTools(slot.server, s.browserBackend)
			slot.browserTools = true
		}
		return
	}
	if slot.browserTools {
		browsercontrol.RemoveMCPTools(slot.server)
		slot.browserTools = false
	}
}

func (s *Service) syncVaultToolsFor(slot *serverSlot, surface toolSurface) {
	if surface.workerOnly() || surface == cloudThreadSurface || slot.server == nil || s.vaultService == nil {
		return
	}
	if !slot.vaultTools {
		vault.AddMCPTools(slot.server, s.vaultService, s.vaultBrowser, s.vaultBroker)
		slot.vaultTools = true
	}
}

func (s *Service) addMemoryTools(server *mcp.Server, surface toolSurface) {
	if surface == searchWorkerSurface || surface == sourceWorkerSurface {
		s.Memory.AddWorkerMCPTools(server)
		return
	}
	s.Memory.AddMCPTools(server)
}

func (s *Service) removeMemoryTools(server *mcp.Server, surface toolSurface) {
	if surface == searchWorkerSurface || surface == sourceWorkerSurface {
		s.Memory.RemoveWorkerMCPTools(server)
		return
	}
	s.Memory.RemoveMCPTools(server)
}

func (surface toolSurface) workerOnly() bool {
	return surface == searchWorkerSurface || surface == sourceWorkerSurface || surface == retiredWorkerSurface
}

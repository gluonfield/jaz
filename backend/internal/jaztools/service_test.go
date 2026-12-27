package jaztools

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/atlas"
	"github.com/gluonfield/jaz/backend/internal/boards"
	"github.com/gluonfield/jaz/backend/internal/bots"
	"github.com/gluonfield/jaz/backend/internal/browsercontrol"
	"github.com/gluonfield/jaz/backend/internal/canvas"
	"github.com/gluonfield/jaz/backend/internal/computercontrol"
	"github.com/gluonfield/jaz/backend/internal/connections"
	"github.com/gluonfield/jaz/backend/internal/connectors/telegram"
	"github.com/gluonfield/jaz/backend/internal/connectors/whatsapp"
	"github.com/gluonfield/jaz/backend/internal/integrationingest"
	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/memoryservice"
	"github.com/gluonfield/jaz/backend/internal/plugins"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/serverconfig"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	jazsettings "github.com/gluonfield/jaz/backend/internal/settings"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/threads"
	"github.com/gluonfield/jaz/backend/internal/visualize"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jazmem/pkg/jazmem"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type fakeScheduler struct{}

func (fakeScheduler) Start()        {}
func (fakeScheduler) Stop()         {}
func (fakeScheduler) Running() bool { return true }

func testGmailTools(t *testing.T, store connections.GmailToolStore) *connections.GmailMCPTools {
	t.Helper()
	return connections.NewGmailMCPTools(store, integrationingest.RawWriter{Root: t.TempDir()})
}

func testCalendarTools(_ *testing.T, store connections.CalendarToolStore) *connections.CalendarMCPTools {
	return connections.NewCalendarMCPTools(store)
}

type fakeExecutor struct {
	started chan loops.Run
}

func (f *fakeExecutor) StartLoopRun(_ context.Context, execution loops.Execution) {
	f.started <- execution.Run
}

type fakeComputerBackend struct{}

func (fakeComputerBackend) Call(context.Context, computercontrol.ActionInput) (computercontrol.ActionOutput, error) {
	return computercontrol.ActionOutput{Status: "ok"}, nil
}

type fakeBrowserBackend struct{}

type fakeWhatsAppSender struct{}
type fakeWhatsAppProvider struct{}
type fakeTelegramProvider struct{}

func (fakeBrowserBackend) Call(context.Context, browsercontrol.ActionInput) (browsercontrol.ActionOutput, error) {
	return browsercontrol.ActionOutput{Status: "ok", Text: "fake browser"}, nil
}

func (fakeWhatsAppSender) SendMessage(context.Context, whatsapp.SendMessageRequest) (whatsapp.SendMessageResult, error) {
	return whatsapp.SendMessageResult{}, nil
}

func (fakeWhatsAppProvider) SendMessage(context.Context, whatsapp.SendMessageRequest) (whatsapp.SendMessageResult, error) {
	return whatsapp.SendMessageResult{}, nil
}

func (fakeWhatsAppProvider) Search(context.Context, whatsapp.SearchRequest) (whatsapp.SearchResult, error) {
	return whatsapp.SearchResult{}, nil
}

func (fakeTelegramProvider) SendMessage(context.Context, telegram.SendMessageRequest) (telegram.SendMessageResult, error) {
	return telegram.SendMessageResult{}, nil
}

func (fakeTelegramProvider) Search(context.Context, telegram.SearchRequest) (telegram.SearchResult, error) {
	return telegram.SearchResult{}, nil
}

func TestUnifiedServerMemoryAndLoopTools(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	memory, err := jazmem.Open(jazmem.Config{Root: t.TempDir(), DBPath: filepath.Join(t.TempDir(), "memory.sqlite")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = memory.Close() })
	if err := os.MkdirAll(filepath.Join(memory.Root(), "people"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(memory.Root(), "people", "alice.md"), []byte("# Alice\n\nAlice works on Jaz tools.\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := memory.Reindex(context.Background(), jazmem.ReindexOptions{}); err != nil {
		t.Fatal(err)
	}

	boardService := newTestBoards(store)
	events := sessionevents.New()
	service := New(
		memoryservice.New(memory, store, fakeScheduler{}, "http://127.0.0.1:5299/mcp/jaztools"),
		serverconfig.URLs{JazToolsMCP: "http://127.0.0.1:5299/mcp/jaztools"},
		events,
		store,
		store,
		&boards.SessionPublisher{Service: boardService, Sessions: store, Loops: store},
		testCalendarTools(t, store),
		testGmailTools(t, store),
		connections.NewWhatsAppMCPTools(store, fakeWhatsAppProvider{}, fakeWhatsAppProvider{}),
		connections.NewTelegramMCPTools(store, fakeTelegramProvider{}, fakeTelegramProvider{}),
		connections.NewService(connections.NewCatalog(nil), store),
		plugins.New(runtimefiles.New(t.TempDir())),
		visualize.NewService(store, store, events, canvas.NewService(runtimefiles.New(store.RootDir()))),
		atlas.New(runtimefiles.New(store.RootDir()), events),
	)
	executor := &fakeExecutor{started: make(chan loops.Run, 1)}
	service.SetLoops(loops.NewService(store, executor, nil))
	service.SetThreads(threads.NewService(sqlitestore.NewSearchQueries(store), store))
	service.SetAgents(fakeACPService{spawned: make(chan acp.SpawnRequest, 1)})

	session, closeSession := connectClient(t, service.Server())
	defer closeSession()

	tools, err := session.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]bool{}
	for _, tool := range tools.Tools {
		names[tool.Name] = true
	}
	for _, name := range []string{
		"memory_search", "memory_get_page",
		"read_thread", "list_threads", "search_threads", "archive_thread",
		"google_calendar_get_events", "google_calendar_create_event",
		"gmail_get_profile", "gmail_search_threads", "gmail_read_thread", "gmail_create_draft", "gmail_create_reply_draft", "gmail_send_draft", "gmail_update_draft", "gmail_list_drafts", "gmail_read_attachment",
		"whatsapp_search", "whatsapp_send_message", "telegram_search", "telegram_send_message",
		"loop_list", "loop_get", "loop_create", "loop_update", "loop_run", "loop_delete",
		"create_thread", "send_message_to_thread", "wait_threads", "stop_thread", "list_agent_options",
		"create_goal", "get_goal", "update_goal",
		"widget_guide", "show_widget", "show_map",
	} {
		if !names[name] {
			t.Fatalf("missing tool %s in %#v", name, names)
		}
	}
	for _, name := range []string{
		"agent_spawn", "agent_send", "agent_status", "agent_wait", "agent_cancel", "agent_options", "agent_list",
		"acp_session_create", "acp_session_send", "acp_session_status", "acp_session_wait", "acp_session_cancel", "acp_agent_options", "acp_session_list",
	} {
		if names[name] {
			t.Fatalf("legacy external-agent tool %s still advertised", name)
		}
	}

	readMeCall, err := session.CallTool(context.Background(), &mcp.CallToolParams{
		Name:      "widget_guide",
		Arguments: map[string]any{"modules": []string{"mockup"}, "platform": "desktop"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if readMeCall.IsError || len(readMeCall.Content) == 0 {
		t.Fatalf("read_me result = %#v", readMeCall)
	}

	pageCall, err := session.CallTool(context.Background(), &mcp.CallToolParams{
		Name:      "memory_get_page",
		Arguments: map[string]any{"path": "people/alice"},
	})
	if err != nil {
		t.Fatal(err)
	}
	page := structured[struct {
		Found bool   `json:"found"`
		Path  string `json:"path"`
	}](t, pageCall)
	if !page.Found || page.Path != "people/alice" {
		t.Fatalf("page = %#v", page)
	}
	if got := textContent(t, pageCall); got != "# Alice\n\nAlice works on Jaz tools.\n" {
		t.Fatalf("page text = %q", got)
	}

	createCall, err := session.CallTool(context.Background(), &mcp.CallToolParams{
		Name: "loop_create",
		Arguments: map[string]any{
			"name":    "Repo check",
			"prompt":  "check repo health",
			"runtime": "acp",
			"schedule": map[string]any{
				"kind":     loops.ScheduleCron,
				"expr":     "0 9 * * *",
				"timezone": "UTC",
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	created := structured[loops.Loop](t, createCall)
	if created.ID == "" || created.Name != "Repo check" || created.Runtime != loops.RuntimeACP {
		t.Fatalf("created = %#v", created)
	}

	listCall, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "loop_list"})
	if err != nil {
		t.Fatal(err)
	}
	list := structured[loops.MCPListOutput](t, listCall)
	if len(list.Loops) != 1 || list.Loops[0].ID != created.ID {
		t.Fatalf("list = %#v", list)
	}

	paused := loops.StatusPaused
	updateCall, err := session.CallTool(context.Background(), &mcp.CallToolParams{
		Name:      "loop_update",
		Arguments: map[string]any{"id": created.ID, "status": paused},
	})
	if err != nil {
		t.Fatal(err)
	}
	updated := structured[loops.Loop](t, updateCall)
	if updated.Status != loops.StatusPaused {
		t.Fatalf("updated = %#v", updated)
	}

	getCall, err := session.CallTool(context.Background(), &mcp.CallToolParams{
		Name:      "loop_get",
		Arguments: map[string]any{"id": created.ID},
	})
	if err != nil {
		t.Fatal(err)
	}
	detail := structured[loops.MCPDetailOutput](t, getCall)
	if detail.Loop.ID != created.ID {
		t.Fatalf("detail = %#v", detail)
	}

	runCall, err := session.CallTool(context.Background(), &mcp.CallToolParams{
		Name:      "loop_run",
		Arguments: map[string]any{"id": created.ID},
	})
	if err != nil {
		t.Fatal(err)
	}
	run := structured[loops.Run](t, runCall)
	select {
	case started := <-executor.started:
		if started.ID != run.ID {
			t.Fatalf("started = %s, run = %s", started.ID, run.ID)
		}
	case <-time.After(time.Second):
		t.Fatal("manual run did not dispatch")
	}

	deleteCall, err := session.CallTool(context.Background(), &mcp.CallToolParams{
		Name:      "loop_delete",
		Arguments: map[string]any{"id": created.ID},
	})
	if err != nil {
		t.Fatal(err)
	}
	deleted := structured[loops.MCPDeleteOutput](t, deleteCall)
	if !deleted.OK {
		t.Fatalf("deleted = %#v", deleted)
	}
}

func TestChatToolsFollowRegisteredSenders(t *testing.T) {
	withoutSenders := mcp.NewServer(&mcp.Implementation{Name: "test", Version: "1.0.0"}, nil)
	connections.NewWhatsAppMCPTools(nil, nil, nil).AddTo(withoutSenders)
	connections.NewTelegramMCPTools(nil, nil, nil).AddTo(withoutSenders)
	session, closeSession := connectClient(t, withoutSenders)
	defer closeSession()
	if hasTool(t, session, whatsapp.ToolSearch) || hasTool(t, session, whatsapp.ToolSendMessage) ||
		hasTool(t, session, telegram.ToolSearch) || hasTool(t, session, telegram.ToolSendMessage) {
		t.Fatal("chat tools must not be advertised without provider adapters")
	}

	withWhatsApp := mcp.NewServer(&mcp.Implementation{Name: "test", Version: "1.0.0"}, nil)
	connections.NewWhatsAppMCPTools(nil, fakeWhatsAppSender{}, nil).AddTo(withWhatsApp)
	session, closeSession = connectClient(t, withWhatsApp)
	defer closeSession()
	if !hasTool(t, session, whatsapp.ToolSendMessage) {
		t.Fatal("whatsapp sender was not advertised")
	}
	if hasTool(t, session, telegram.ToolSendMessage) {
		t.Fatal("telegram sender leaked without adapter")
	}
	if hasTool(t, session, whatsapp.ToolSearch) {
		t.Fatal("whatsapp search leaked from sender-only adapter")
	}

	withSearch := mcp.NewServer(&mcp.Implementation{Name: "test", Version: "1.0.0"}, nil)
	whatsappProvider := fakeWhatsAppProvider{}
	connections.NewWhatsAppMCPTools(nil, whatsappProvider, whatsappProvider).AddTo(withSearch)
	session, closeSession = connectClient(t, withSearch)
	defer closeSession()
	if !hasTool(t, session, whatsapp.ToolSearch) || !hasTool(t, session, whatsapp.ToolSendMessage) {
		t.Fatal("whatsapp provider did not advertise search and send")
	}
}

func TestPublishWidgetToolOnlyAdvertisedForWidgetSurfaceSessions(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	memory, err := jazmem.Open(jazmem.Config{Root: t.TempDir(), DBPath: filepath.Join(t.TempDir(), "memory.sqlite")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = memory.Close() })

	boardService := newTestBoards(store)
	events := sessionevents.New()
	service := New(
		memoryservice.New(memory, store, fakeScheduler{}, "http://127.0.0.1:5299/mcp/jaztools"),
		serverconfig.URLs{JazToolsMCP: "http://127.0.0.1:5299/mcp/jaztools"},
		events,
		store,
		store,
		&boards.SessionPublisher{Service: boardService, Sessions: store, Loops: store},
		testCalendarTools(t, store),
		testGmailTools(t, store),
		connections.NewWhatsAppMCPTools(store, nil, nil),
		connections.NewTelegramMCPTools(store, nil, nil),
		connections.NewService(connections.NewCatalog(nil), store),
		plugins.New(runtimefiles.New(t.TempDir())),
		visualize.NewService(store, store, events, canvas.NewService(runtimefiles.New(store.RootDir()))),
		atlas.New(runtimefiles.New(store.RootDir()), events),
	)
	service.SetLoops(loops.NewService(store, &fakeExecutor{started: make(chan loops.Run, 1)}, nil))
	service.SetAgents(fakeACPService{spawned: make(chan acp.SpawnRequest, 1)})

	ordinary, err := store.CreateSession(storage.CreateSession{Slug: "ordinary", Runtime: storage.RuntimeACP})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	plainLoop := loops.Loop{ID: store.NewLoopID(), Name: "Plain loop", Prompt: "check", Status: loops.StatusActive, Runtime: loops.RuntimeACP, CreatedAt: now, UpdatedAt: now}
	plainRun := loops.Run{ID: store.NewRunID(), LoopID: plainLoop.ID, Status: loops.RunStatusRunning, CreatedAt: now}
	if err := store.SaveLoop(plainLoop); err != nil {
		t.Fatal(err)
	}
	if err := store.SaveRun(plainRun); err != nil {
		t.Fatal(err)
	}
	plainLoopRun, err := store.CreateSession(storage.CreateSession{Slug: "plain-loop-run", Runtime: storage.RuntimeACP, SourceType: storage.SourceLoopRun, SourceID: plainRun.ID})
	if err != nil {
		t.Fatal(err)
	}
	widgetLoop := loops.Loop{ID: store.NewLoopID(), Name: "Widget loop", Prompt: "update", Status: loops.StatusActive, Runtime: loops.RuntimeACP, CreatedAt: now, UpdatedAt: now}
	widgetRun := loops.Run{ID: store.NewRunID(), LoopID: widgetLoop.ID, Status: loops.RunStatusRunning, CreatedAt: now}
	if err := store.SaveLoop(widgetLoop); err != nil {
		t.Fatal(err)
	}
	if err := store.SaveRun(widgetRun); err != nil {
		t.Fatal(err)
	}
	loopRun, err := store.CreateSession(storage.CreateSession{
		Slug:       "loop-run",
		Runtime:    storage.RuntimeACP,
		SourceType: storage.SourceLoopRun,
		SourceID:   widgetRun.ID,
		RuntimeRef: &storage.RuntimeRef{
			Type:            storage.RuntimeACP,
			ArtifactSurface: string(visualize.SurfaceWidget),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if service.isWidgetSession(ordinary.ID) {
		t.Fatal("ordinary session treated as a loop run")
	}
	if service.isWidgetSession(plainLoopRun.ID) {
		t.Fatal("loop run without board widget enabled widget publishing")
	}
	if !service.isWidgetSession(loopRun.ID) {
		t.Fatal("a loop run on the widget surface did not enable board app publishing")
	}
	widgetQueryReq, _ := http.NewRequest(http.MethodPost, "http://127.0.0.1/mcp/jaztools?jaztools_surface=widget", nil)
	if service.surface(widgetQueryReq) != widgetSurface {
		t.Fatal("widget surface query did not route to widget surface")
	}

	base, closeBase := connectClient(t, service.Server())
	defer closeBase()
	if !hasTool(t, base, "create_thread") {
		t.Fatal("base server did not advertise create_thread")
	}
	widget, closeWidget := connectClient(t, service.server(widgetSurface))
	defer closeWidget()
	if !hasTool(t, widget, "widget_guide") {
		t.Fatal("widget server did not advertise widget_guide")
	}
	if hasTool(t, widget, "show_widget") {
		t.Fatal("widget server advertised thread artifact renderer")
	}
	if !hasTool(t, widget, "create_thread") {
		t.Fatal("widget server did not advertise create_thread")
	}
	if !hasTool(t, widget, protocol.ToolCreateArtifact) {
		t.Fatal("widget server did not advertise create_artifact")
	}
}

func TestCanvasThreadsGetThreadToolsWithoutInlineArtifacts(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	memory, err := jazmem.Open(jazmem.Config{Root: t.TempDir(), DBPath: filepath.Join(t.TempDir(), "memory.sqlite")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = memory.Close() })
	events := sessionevents.New()
	service := New(
		memoryservice.New(memory, store, fakeScheduler{}, "http://127.0.0.1:5299/mcp/jaztools"),
		serverconfig.URLs{JazToolsMCP: "http://127.0.0.1:5299/mcp/jaztools"},
		events,
		store,
		store,
		&boards.SessionPublisher{Service: newTestBoards(store), Sessions: store, Loops: store},
		testCalendarTools(t, store),
		testGmailTools(t, store),
		connections.NewWhatsAppMCPTools(store, nil, nil),
		connections.NewTelegramMCPTools(store, nil, nil),
		connections.NewService(connections.NewCatalog(nil), store),
		plugins.New(runtimefiles.New(t.TempDir())),
		visualize.NewService(store, store, events, canvas.NewService(runtimefiles.New(store.RootDir()))),
		atlas.New(runtimefiles.New(store.RootDir()), events),
	)
	service.SetLoops(loops.NewService(store, &fakeExecutor{started: make(chan loops.Run, 1)}, nil))
	service.SetAgents(fakeACPService{spawned: make(chan acp.SpawnRequest, 1)})
	canvas, err := store.CreateSession(storage.CreateSession{
		Slug:       "canvas",
		Runtime:    storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{Type: storage.RuntimeACP, ArtifactSurface: string(visualize.SurfaceCanvas)},
	})
	if err != nil {
		t.Fatal(err)
	}
	if service.surface(sessionRequest(canvas.ID)) != canvasSurface {
		t.Fatal("canvas session did not route to the canvas surface")
	}
	client, closeClient := connectClient(t, service.server(canvasSurface))
	defer closeClient()
	if hasTool(t, client, "show_widget") || hasTool(t, client, "widget_guide") {
		t.Fatal("canvas threads put visuals on the board, not inline in the chat")
	}
	if !hasTool(t, client, "create_thread") {
		t.Fatal("canvas threads keep the ordinary thread tools")
	}
}

func TestSourceWorkerSurfaceIsRestrictedToMemoryTools(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	memory, err := jazmem.Open(jazmem.Config{Root: t.TempDir(), DBPath: filepath.Join(t.TempDir(), "memory.sqlite")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = memory.Close() })

	events := sessionevents.New()
	service := New(
		memoryservice.New(memory, store, fakeScheduler{}, "http://127.0.0.1:5299/mcp/jaztools"),
		serverconfig.URLs{JazToolsMCP: "http://127.0.0.1:5299/mcp/jaztools"},
		events,
		store,
		store,
		&boards.SessionPublisher{Service: newTestBoards(store), Sessions: store, Loops: store},
		testCalendarTools(t, store),
		testGmailTools(t, store),
		connections.NewWhatsAppMCPTools(store, nil, nil),
		connections.NewTelegramMCPTools(store, nil, nil),
		connections.NewService(connections.NewCatalog(nil), store),
		plugins.New(runtimefiles.New(t.TempDir())),
		visualize.NewService(store, store, events, canvas.NewService(runtimefiles.New(store.RootDir()))),
		atlas.New(runtimefiles.New(store.RootDir()), events),
	)
	// Configure the full kit so the absence of these tools proves a real
	// restriction, not just unconfigured services.
	service.SetLoops(loops.NewService(store, &fakeExecutor{started: make(chan loops.Run, 1)}, nil))
	service.SetThreads(threads.NewService(sqlitestore.NewSearchQueries(store), store))
	service.SetAgents(fakeACPService{spawned: make(chan acp.SpawnRequest, 1)})

	// Both routes (session source type and the acp-emitted query param) must
	// resolve to the restricted source surface.
	for _, sourceType := range []string{storage.SourceMemorySource, storage.SourceMemoryDream} {
		srcSession, err := store.CreateSession(storage.CreateSession{
			Slug:       sourceType,
			Runtime:    storage.RuntimeACP,
			SourceType: sourceType,
		})
		if err != nil {
			t.Fatal(err)
		}
		if service.surface(sessionRequest(srcSession.ID)) != sourceWorkerSurface {
			t.Fatalf("%s did not route to memory worker surface", sourceType)
		}
	}
	queryReq, _ := http.NewRequest(http.MethodPost, "http://127.0.0.1/mcp/jaztools?jaztools_surface=memory_source_worker", nil)
	if service.surface(queryReq) != sourceWorkerSurface {
		t.Fatal("memory-source surface query did not route to source worker surface")
	}

	source, closeSource := connectClient(t, service.server(sourceWorkerSurface))
	defer closeSource()

	for _, name := range []string{"jazmem_search_raw", "jazmem_get_page"} {
		if !hasTool(t, source, name) {
			t.Fatalf("source worker surface missing %s", name)
		}
	}
	for _, name := range []string{"memory_search", "memory_get_page", "create_thread", "read_thread", "list_threads", "search_threads", "google_calendar_get_events", "gmail_search_threads", "loop_list", "widget_guide"} {
		if hasTool(t, source, name) {
			t.Fatalf("source worker surface must not advertise %s", name)
		}
	}
}

func TestBotOnlyToolsStayOnTheBotSurface(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	memory, err := jazmem.Open(jazmem.Config{Root: t.TempDir(), DBPath: filepath.Join(t.TempDir(), "memory.sqlite")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = memory.Close() })
	events := sessionevents.New()
	service := New(
		memoryservice.New(memory, store, fakeScheduler{}, "http://127.0.0.1:5299/mcp/jaztools"),
		serverconfig.URLs{JazToolsMCP: "http://127.0.0.1:5299/mcp/jaztools"},
		events,
		store,
		store,
		&boards.SessionPublisher{Service: newTestBoards(store), Sessions: store, Loops: store},
		testCalendarTools(t, store),
		testGmailTools(t, store),
		connections.NewWhatsAppMCPTools(store, nil, nil),
		connections.NewTelegramMCPTools(store, nil, nil),
		connections.NewService(connections.NewCatalog(nil), store),
		plugins.New(runtimefiles.New(t.TempDir())),
		visualize.NewService(store, store, events, canvas.NewService(runtimefiles.New(store.RootDir()))),
		atlas.New(runtimefiles.New(store.RootDir()), events),
	)
	service.SetLoops(loops.NewService(store, &fakeExecutor{started: make(chan loops.Run, 1)}, nil))
	service.SetBots(bots.NewMCPTools(nil))
	for surface, botOnly := range map[toolSurface]bool{threadSurface: false, botSurface: true} {
		session, closeSession := connectClient(t, service.server(surface))
		if !hasTool(t, session, "message_bot") {
			t.Fatalf("surface %v cannot message bots", surface)
		}
		for _, name := range []string{"send_message", "bot_document_get", "bot_document_update"} {
			if hasTool(t, session, name) != botOnly {
				t.Fatalf("surface %v advertises %s = %v", surface, name, !botOnly)
			}
		}
		closeSession()
	}
	req, _ := http.NewRequest(http.MethodPost, "http://127.0.0.1/mcp/jaztools?jaztools_surface=bot", nil)
	if service.surface(req) != botSurface {
		t.Fatal("bot query did not select the bot surface")
	}
	// A bot's routine run speaks through the bot; a run with no bot cannot.
	bot, err := store.CreateSession(storage.CreateSession{Slug: "gimli", Runtime: storage.RuntimeACP, SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	for parent, want := range map[string]toolSurface{bot.ID: botSurface, "": threadSurface} {
		run, err := store.CreateSession(storage.CreateSession{Slug: "run", Runtime: storage.RuntimeACP, SourceType: storage.SourceLoopRun, ParentID: parent})
		if err != nil {
			t.Fatal(err)
		}
		if got := service.surface(sessionRequest(run.ID)); got != want {
			t.Fatalf("routine run with parent %q got surface %v, want %v", parent, got, want)
		}
	}
}

func TestLegacyBrowserTaskUsesRetiredEmptySurface(t *testing.T) {
	service := &Service{}
	req, _ := http.NewRequest(http.MethodPost, "http://127.0.0.1/mcp/jaztools?jaztools_surface=retired_worker", nil)
	if service.surface(req) != retiredWorkerSurface {
		t.Fatal("retired worker query did not select the retired surface")
	}
	legacyReq, _ := http.NewRequest(http.MethodPost, "http://127.0.0.1/mcp/jaztools?jaztools_surface=browser_worker", nil)
	if service.surface(legacyReq) != retiredWorkerSurface {
		t.Fatal("legacy browser worker query did not fail closed")
	}
	unknownReq, _ := http.NewRequest(http.MethodPost, "http://127.0.0.1/mcp/jaztools?jaztools_surface=typo", nil)
	if service.surface(unknownReq) != retiredWorkerSurface {
		t.Fatal("unknown tool surface did not fail closed")
	}
	session, closeSession := connectClient(t, service.server(retiredWorkerSurface))
	defer closeSession()
	tools, err := session.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(tools.Tools) != 0 {
		t.Fatalf("retired browser task exposed tools: %#v", tools.Tools)
	}
}

func TestWidgetSurfaceGetsAgentToolsAfterServerCreated(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	memory, err := jazmem.Open(jazmem.Config{Root: t.TempDir(), DBPath: filepath.Join(t.TempDir(), "memory.sqlite")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = memory.Close() })

	events := sessionevents.New()
	service := New(
		memoryservice.New(memory, store, fakeScheduler{}, "http://127.0.0.1:5299/mcp/jaztools"),
		serverconfig.URLs{JazToolsMCP: "http://127.0.0.1:5299/mcp/jaztools"},
		events,
		store,
		store,
		&boards.SessionPublisher{Service: newTestBoards(store), Sessions: store, Loops: store},
		testCalendarTools(t, store),
		testGmailTools(t, store),
		connections.NewWhatsAppMCPTools(store, nil, nil),
		connections.NewTelegramMCPTools(store, nil, nil),
		connections.NewService(connections.NewCatalog(nil), store),
		plugins.New(runtimefiles.New(t.TempDir())),
		visualize.NewService(store, store, events, canvas.NewService(runtimefiles.New(store.RootDir()))),
		atlas.New(runtimefiles.New(store.RootDir()), events),
	)
	service.SetLoops(loops.NewService(store, &fakeExecutor{started: make(chan loops.Run, 1)}, nil))

	widget, closeWidget := connectClient(t, service.server(widgetSurface))
	defer closeWidget()
	if hasTool(t, widget, "create_thread") {
		t.Fatal("widget server advertised create_thread before agents were configured")
	}
	service.SetAgents(fakeACPService{spawned: make(chan acp.SpawnRequest, 1)})
	if !hasTool(t, widget, "create_thread") {
		t.Fatal("widget server did not advertise create_thread after agents were configured")
	}
}

func TestSearchWorkerSurfaceOnlyAdvertisesRawMemoryTools(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	memory, err := jazmem.Open(jazmem.Config{Root: t.TempDir(), DBPath: filepath.Join(t.TempDir(), "memory.sqlite")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = memory.Close() })

	boardService := newTestBoards(store)
	events := sessionevents.New()
	service := New(
		memoryservice.New(memory, store, fakeScheduler{}, "http://127.0.0.1:5299/mcp/jaztools"),
		serverconfig.URLs{JazToolsMCP: "http://127.0.0.1:5299/mcp/jaztools"},
		events,
		store,
		store,
		&boards.SessionPublisher{Service: boardService, Sessions: store, Loops: store},
		testCalendarTools(t, store),
		testGmailTools(t, store),
		connections.NewWhatsAppMCPTools(store, nil, nil),
		connections.NewTelegramMCPTools(store, nil, nil),
		connections.NewService(connections.NewCatalog(nil), store),
		plugins.New(runtimefiles.New(t.TempDir())),
		visualize.NewService(store, store, events, canvas.NewService(runtimefiles.New(store.RootDir()))),
		atlas.New(runtimefiles.New(store.RootDir()), events),
	)
	service.SetLoops(loops.NewService(store, &fakeExecutor{started: make(chan loops.Run, 1)}, nil))

	searchSession, err := store.CreateSession(storage.CreateSession{
		Slug:       "memory-search",
		Runtime:    storage.RuntimeACP,
		SourceType: storage.SourceMemorySearch,
	})
	if err != nil {
		t.Fatal(err)
	}
	if service.surface(sessionRequest(searchSession.ID)) != searchWorkerSurface {
		t.Fatal("memory-search session did not route to search worker surface")
	}
	queryReq, _ := http.NewRequest(http.MethodPost, "http://127.0.0.1/mcp/jaztools?jaztools_surface=memory_search_worker", nil)
	if service.surface(queryReq) != searchWorkerSurface {
		t.Fatal("memory-search surface query did not route to search worker surface")
	}

	worker, closeWorker := connectClient(t, service.server(searchWorkerSurface))
	defer closeWorker()
	for _, name := range []string{"jazmem_search_raw", "jazmem_get_page"} {
		if !hasTool(t, worker, name) {
			t.Fatalf("worker server missing %s", name)
		}
	}
	for _, name := range []string{"memory_search", "memory_get_page", "read_thread", "list_threads", "search_threads", "loop_list", "create_thread", "widget_guide", "show_widget", "create_artifact"} {
		if hasTool(t, worker, name) {
			t.Fatalf("worker server advertised %s", name)
		}
	}
}

func TestMemoryToolsFollowEnabledSetting(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	if _, err := jazsettings.SaveMemorySettings(store, jazsettings.MemorySettings{Enabled: false}); err != nil {
		t.Fatal(err)
	}

	memory, err := jazmem.Open(jazmem.Config{Root: t.TempDir(), DBPath: filepath.Join(t.TempDir(), "memory.sqlite")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = memory.Close() })

	events := sessionevents.New()
	service := New(
		memoryservice.New(memory, store, fakeScheduler{}, "http://127.0.0.1:5299/mcp/jazmem"),
		serverconfig.URLs{JazToolsMCP: "http://127.0.0.1:5299/mcp/jaztools"},
		events,
		store,
		store,
		&boards.SessionPublisher{Service: newTestBoards(store), Sessions: store, Loops: store},
		testCalendarTools(t, store),
		testGmailTools(t, store),
		connections.NewWhatsAppMCPTools(store, nil, nil),
		connections.NewTelegramMCPTools(store, nil, nil),
		connections.NewService(connections.NewCatalog(nil), store),
		plugins.New(runtimefiles.New(t.TempDir())),
		visualize.NewService(store, store, events, canvas.NewService(runtimefiles.New(store.RootDir()))),
		atlas.New(runtimefiles.New(store.RootDir()), events),
	)
	service.SetLoops(loops.NewService(store, &fakeExecutor{started: make(chan loops.Run, 1)}, nil))

	session, closeSession := connectClient(t, service.Server())
	defer closeSession()
	if hasTool(t, session, "memory_get_page") {
		t.Fatal("memory tool advertised while memory is disabled")
	}
	if !hasTool(t, session, "loop_list") {
		t.Fatal("loop tools should remain available")
	}
	widgetSession, closeWidgetSession := connectClient(t, service.server(widgetSurface))
	defer closeWidgetSession()
	if hasTool(t, widgetSession, "memory_get_page") {
		t.Fatal("widget memory tool advertised while memory is disabled")
	}

	if _, err := jazsettings.SaveMemorySettings(store, jazsettings.MemorySettings{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	service.Sync()
	if !hasTool(t, session, "memory_get_page") {
		t.Fatal("memory tool not advertised after memory was enabled")
	}
	if !hasTool(t, widgetSession, "memory_get_page") {
		t.Fatal("widget memory tool not advertised after memory was enabled")
	}

	if _, err := jazsettings.SaveMemorySettings(store, jazsettings.MemorySettings{Enabled: false}); err != nil {
		t.Fatal(err)
	}
	service.Sync()
	if hasTool(t, session, "memory_get_page") {
		t.Fatal("memory tool still advertised after memory was disabled")
	}
	if hasTool(t, widgetSession, "memory_get_page") {
		t.Fatal("widget memory tool still advertised after memory was disabled")
	}
}

func TestBrowserToolsUseDirectThreadSurface(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	if _, err := jazsettings.SaveBrowserSettings(store, jazsettings.BrowserSettings{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	memory, err := jazmem.Open(jazmem.Config{Root: t.TempDir(), DBPath: filepath.Join(t.TempDir(), "memory.sqlite")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = memory.Close() })

	events := sessionevents.New()
	service := New(
		memoryservice.New(memory, store, fakeScheduler{}, "http://127.0.0.1:5299/mcp/jaztools"),
		serverconfig.URLs{JazToolsMCP: "http://127.0.0.1:5299/mcp/jaztools"},
		events,
		store,
		store,
		&boards.SessionPublisher{Service: newTestBoards(store), Sessions: store, Loops: store},
		testCalendarTools(t, store),
		testGmailTools(t, store),
		connections.NewWhatsAppMCPTools(store, nil, nil),
		connections.NewTelegramMCPTools(store, nil, nil),
		connections.NewService(connections.NewCatalog(nil), store),
		plugins.New(runtimefiles.New(t.TempDir())),
		visualize.NewService(store, store, events, canvas.NewService(runtimefiles.New(store.RootDir()))),
		atlas.New(runtimefiles.New(store.RootDir()), events),
	)
	service.SetLoops(loops.NewService(store, &fakeExecutor{started: make(chan loops.Run, 1)}, nil))
	service.SetBrowser(store, fakeBrowserBackend{})
	if _, err := jazsettings.SaveComputerSettings(store, jazsettings.ComputerSettings{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	service.SetComputer(store, fakeComputerBackend{})

	session, closeSession := connectClient(t, service.Server())
	defer closeSession()
	for _, name := range append(browsercontrol.MCPToolNames(), computercontrol.MCPToolNames()...) {
		if !hasTool(t, session, name) {
			t.Fatalf("ordinary server missing %s", name)
		}
		schema, err := json.Marshal(findTool(t, session, name).InputSchema)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(schema), `"selector"`) {
			t.Fatalf("%s still advertises a selector escape hatch: %s", name, schema)
		}
	}
	if !strings.Contains(findTool(t, session, browsercontrol.ToolReadPage).Description, "do not invent CSS selectors") {
		t.Fatal("read-page tool does not enforce the state/ref workflow")
	}
	if tool := findTool(t, session, browsercontrol.ToolReadPage); tool.Annotations == nil || !tool.Annotations.ReadOnlyHint {
		t.Fatal("read-page tool is not marked read-only")
	}
	if tool := findTool(t, session, browsercontrol.ToolClick); tool.Annotations == nil || tool.Annotations.DestructiveHint == nil || !*tool.Annotations.DestructiveHint {
		t.Fatal("click tool is not marked potentially destructive")
	}
	for _, name := range []string{"browser", "browser_do", "browser_get", "browser_check"} {
		if hasTool(t, session, name) {
			t.Fatalf("ordinary server advertised removed tool %s", name)
		}
	}

	widgetSession, closeWidget := connectClient(t, service.server(widgetSurface))
	defer closeWidget()
	for _, name := range append(browsercontrol.MCPToolNames(), computercontrol.MCPToolNames()...) {
		if !hasTool(t, widgetSession, name) {
			t.Fatalf("widget server missing %s", name)
		}
	}

	if _, err := jazsettings.SaveBrowserSettings(store, jazsettings.BrowserSettings{Enabled: false}); err != nil {
		t.Fatal(err)
	}
	if _, err := jazsettings.SaveComputerSettings(store, jazsettings.ComputerSettings{Enabled: false}); err != nil {
		t.Fatal(err)
	}
	service.Sync()
	for _, name := range append(browsercontrol.MCPToolNames(), computercontrol.MCPToolNames()...) {
		if hasTool(t, session, name) {
			t.Fatalf("ordinary server still advertised %s after browser tools were disabled", name)
		}
		if hasTool(t, widgetSession, name) {
			t.Fatalf("widget server still advertised %s after browser tools were disabled", name)
		}
	}
}

func connectClient(t *testing.T, server *mcp.Server) (*mcp.ClientSession, func()) {
	t.Helper()
	clientTransport, serverTransport := mcp.NewInMemoryTransports()
	serverSession, err := server.Connect(context.Background(), serverTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1.0.0"}, nil)
	clientSession, err := client.Connect(context.Background(), clientTransport, nil)
	if err != nil {
		_ = serverSession.Close()
		t.Fatal(err)
	}
	return clientSession, func() {
		_ = clientSession.Close()
		_ = serverSession.Close()
	}
}

func hasTool(t *testing.T, session *mcp.ClientSession, name string) bool {
	t.Helper()
	return findTool(t, session, name) != nil
}

func findTool(t *testing.T, session *mcp.ClientSession, name string) *mcp.Tool {
	t.Helper()
	tools, err := session.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, tool := range tools.Tools {
		if tool.Name == name {
			return tool
		}
	}
	return nil
}

func sessionRequest(sessionID string) *http.Request {
	req, _ := http.NewRequest(http.MethodPost, "http://127.0.0.1/mcp/jaztools", nil)
	req.Header.Set(mcpsession.HeaderName, sessionID)
	return req
}

func structured[T any](t *testing.T, res *mcp.CallToolResult) T {
	t.Helper()
	if res.IsError {
		t.Fatalf("tool error: %#v", res.Content)
	}
	data, err := json.Marshal(res.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	var out T
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func textContent(t *testing.T, res *mcp.CallToolResult) string {
	t.Helper()
	if res.IsError {
		t.Fatalf("tool error: %#v", res.Content)
	}
	var out string
	for _, content := range res.Content {
		text, ok := content.(*mcp.TextContent)
		if ok {
			out += text.Text
		}
	}
	return out
}

func newTestBoards(store *sqlitestore.Store) *boards.Service {
	local := func() string { return storage.LocalWorkspaceID }
	return boards.NewService(store, local, log.New(io.Discard))
}

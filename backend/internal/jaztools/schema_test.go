package jaztools

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/apps"
	"github.com/gluonfield/jaz/backend/internal/atlas"
	"github.com/gluonfield/jaz/backend/internal/boards"
	"github.com/gluonfield/jaz/backend/internal/bots"
	"github.com/gluonfield/jaz/backend/internal/canvas"
	"github.com/gluonfield/jaz/backend/internal/connections"
	"github.com/gluonfield/jaz/backend/internal/loops"
	mcpruntime "github.com/gluonfield/jaz/backend/internal/mcp"
	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/mcpdeferred"
	"github.com/gluonfield/jaz/backend/internal/mcpschema"
	"github.com/gluonfield/jaz/backend/internal/memoryservice"
	"github.com/gluonfield/jaz/backend/internal/plugins"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/serverconfig"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	jazsettings "github.com/gluonfield/jaz/backend/internal/settings"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/swarm"
	"github.com/gluonfield/jaz/backend/internal/threads"
	"github.com/gluonfield/jaz/backend/internal/tools"
	"github.com/gluonfield/jaz/backend/internal/vault"
	"github.com/gluonfield/jaz/backend/internal/visualize"
	"github.com/google/jsonschema-go/jsonschema"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestLocalToolInputsFitAntigravitySchema(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	if _, err := jazsettings.SaveBrowserSettings(store, jazsettings.BrowserSettings{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := jazsettings.SaveComputerSettings(store, jazsettings.ComputerSettings{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	events := sessionevents.New()
	files := runtimefiles.New(root)
	boardService := newTestBoards(store)
	service := New(memoryservice.New(nil, store, fakeScheduler{}, ""), serverconfig.URLs{}, events, store, store,
		&boards.SessionPublisher{Service: boardService, Sessions: store, Loops: store},
		testCalendarTools(t, store), testGmailTools(t, store),
		connections.NewWhatsAppMCPTools(store, fakeWhatsAppProvider{}, fakeWhatsAppProvider{}),
		connections.NewTelegramMCPTools(store, fakeTelegramProvider{}, fakeTelegramProvider{}),
		connections.NewService(connections.NewCatalog(nil), store), plugins.New(files),
		visualize.NewService(store, store, events, canvas.NewService(files)),
		atlas.New(files, events),
	)
	service.SetLoops(loops.NewService(store, &fakeExecutor{}, nil), loops.WithBoards(boardService.LoopBoards()))
	service.SetBots(bots.NewMCPTools(nil))
	service.SetApps(apps.NewService(store, store, nil, nil, root, t.TempDir()))
	service.SetProjects(&projects.MCPTools{Projects: projects.New(files, store, events), Sessions: store})
	history := threads.NewService(sqlitestore.NewSearchQueries(store), store)
	service.SetThreads(history)
	service.SetSwarm(swarm.New(store, store, history, nil, events, log.New(io.Discard)), new(acp.Manager))
	service.SetAgents(fakeACPService{})
	service.SetBrowser(store, fakeBrowserBackend{})
	service.SetComputer(store, fakeComputerBackend{})
	service.SetVault(vault.NewService(store), nil, nil)

	surfaceNames := [...]string{
		threadSurface: "thread", cloudThreadSurface: "cloud-thread", widgetSurface: "widget",
		botSurface: "bot", searchWorkerSurface: "memory-search", sourceWorkerSurface: "memory-source",
		retiredWorkerSurface: "retired", canvasSurface: "canvas",
	}
	for _, current := range service.slots() {
		t.Run(surfaceNames[current.surface], func(t *testing.T) {
			handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server {
				return service.server(current.surface)
			}, &mcp.StreamableHTTPOptions{JSONResponse: true})
			client := connectSchemaClient(t, handler, "", mcpschema.Gemini)
			names := checkLocalToolSchemas(t, client)
			if len(names) == 0 && current.surface != retiredWorkerSurface {
				t.Fatal("no tools listed")
			}
			standard := connectSchemaClient(t, handler, "", "")
			var original []string
			for tool, err := range standard.Tools(t.Context(), nil) {
				if err != nil {
					t.Fatal(err)
				}
				original = append(original, tool.Name)
			}
			slices.Sort(original)
			if !slices.Equal(names, original) {
				t.Fatalf("Antigravity tool names = %v, standard MCP = %v", names, original)
			}
			if current.surface == botSurface {
				for _, name := range []string{"loop_boards", "loop_create", "loop_delete", "loop_get", "loop_list", "loop_run", "loop_update", "send_message", "swarm"} {
					if !slices.Contains(names, name) {
						t.Errorf("%s missing from bot tools", name)
					}
				}
			}
		})
	}
	t.Run("drive", func(t *testing.T) {
		reader := schemaToolServers{{ID: "drive", Name: "drive", Enabled: true, Transport: mcpconfig.TransportInProcess,
			LocalServer: connections.NewDriveMCPServer(store, "test"),
		}}
		manager := mcpruntime.NewManager(reader, nil, tools.NewRegistry(), log.New(io.Discard))
		defer manager.Close()
		manager.Refresh(t.Context())
		client := connectSchemaClient(t, manager.Handler(), "", mcpschema.Gemini)
		if len(checkLocalToolSchemas(t, client)) == 0 {
			t.Fatal("no Drive tools listed")
		}
	})
	t.Run("deferred", func(t *testing.T) {
		client := connectSchemaClient(t, service.Handler(), "?"+mcpdeferred.QueryParam+"=1", mcpschema.Gemini)
		if len(checkLocalToolSchemas(t, client)) != 2 {
			t.Fatal("expected the deferred search and call tools")
		}
	})
	t.Run("standard MCP", func(t *testing.T) {
		client := connectSchemaClient(t, service.Handler(), "", "")
		tool := findTool(t, client, "show_map")
		if tool == nil {
			t.Fatal("show_map missing")
		}
		data, err := json.Marshal(tool.InputSchema)
		if err != nil {
			t.Fatal(err)
		}
		var schema jsonschema.Schema
		if err := json.Unmarshal(data, &schema); err != nil {
			t.Fatal(err)
		}
		places := schema.Properties["places"]
		if schema.AdditionalProperties == nil || places == nil || places.Items == nil || len(places.Items.Properties["latitude"].AnyOf) != 2 {
			t.Fatalf("standard MCP lost its original schema: %s", data)
		}
	})
}

type schemaToolServers []mcpconfig.Server

func (s schemaToolServers) ListMCPServers() ([]mcpconfig.Server, error) { return s, nil }

func connectSchemaClient(t *testing.T, handler http.Handler, query, profile string) *mcp.ClientSession {
	t.Helper()
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set(mcpschema.Header, profile)
		handler.ServeHTTP(w, r)
	}))
	t.Cleanup(host.Close)
	client, err := mcp.NewClient(&mcp.Implementation{Name: "test"}, nil).Connect(t.Context(), &mcp.StreamableClientTransport{
		Endpoint: host.URL + query,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return client
}

func checkLocalToolSchemas(t *testing.T, client *mcp.ClientSession) []string {
	t.Helper()
	var names []string
	for tool, err := range client.Tools(t.Context(), nil) {
		if err != nil {
			t.Fatal(err)
		}
		names = append(names, tool.Name)
		data, err := json.Marshal(tool.InputSchema)
		if err != nil {
			t.Errorf("%s: %v", tool.Name, err)
			continue
		}
		decoder := json.NewDecoder(bytes.NewReader(data))
		decoder.DisallowUnknownFields()
		var schema functionSchema
		if err := decoder.Decode(&schema); err != nil {
			t.Errorf("%s: %v", tool.Name, err)
			continue
		}
		if schema.Type != "object" {
			t.Errorf("%s: parameters must have type object, got %q", tool.Name, schema.Type)
		}
		schema.check(t, tool.Name)
		if tool.Name == "show_map" {
			for _, axis := range []string{"latitude", "longitude"} {
				coordinate := schema.Properties["places"].Items.Properties[axis]
				if coordinate.Type != "number" || !coordinate.Nullable {
					t.Errorf("show_map: %s must be a nullable number", axis)
				}
			}
		}
	}
	slices.Sort(names)
	t.Logf("validated %d tool declarations", len(names))
	return names
}

// FunctionDeclaration.parameters uses the shared fields of the Vertex and
// Gemini Schema protos. MCP uses lower-case names for the proto type enum.
type functionSchema struct {
	Type             string                    `json:"type"`
	Format           string                    `json:"format"`
	Title            string                    `json:"title"`
	Description      string                    `json:"description"`
	Nullable         bool                      `json:"nullable"`
	Default          any                       `json:"default"`
	Example          any                       `json:"example"`
	Enum             []string                  `json:"enum"`
	Items            *functionSchema           `json:"items"`
	Properties       map[string]functionSchema `json:"properties"`
	AnyOf            []functionSchema          `json:"anyOf"`
	Required         []string                  `json:"required"`
	PropertyOrdering []string                  `json:"propertyOrdering"`
	MinItems         int64                     `json:"minItems"`
	MaxItems         int64                     `json:"maxItems"`
	MinProperties    int64                     `json:"minProperties"`
	MaxProperties    int64                     `json:"maxProperties"`
	MinLength        int64                     `json:"minLength"`
	MaxLength        int64                     `json:"maxLength"`
	Minimum          float64                   `json:"minimum"`
	Maximum          float64                   `json:"maximum"`
	Pattern          string                    `json:"pattern"`
}

func (s functionSchema) check(t *testing.T, path string) {
	t.Helper()
	switch s.Type {
	case "string", "number", "integer", "boolean", "object":
	case "array":
		if s.Items == nil {
			t.Errorf("%s: array has no items schema", path)
		}
	case "":
		if len(s.AnyOf) == 0 {
			t.Errorf("%s: schema has neither type nor anyOf", path)
		}
	default:
		t.Errorf("%s: invalid Schema type %q", path, s.Type)
	}
	if s.Items != nil {
		s.Items.check(t, path+".items")
	}
	for name, property := range s.Properties {
		property.check(t, path+".properties."+name)
	}
	for i, branch := range s.AnyOf {
		branch.check(t, fmt.Sprintf("%s.anyOf[%d]", path, i))
	}
}

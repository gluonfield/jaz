package mcp

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/mcpapp"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

// AppMIMEType marks an MCP Apps UI resource (the io.modelcontextprotocol/ui
// extension): a self-contained HTML document the host renders in a sandbox.
const AppMIMEType = mcpapp.MIMEType

var (
	ErrAppNotFound   = errors.New("mcp app not found")
	ErrAppToolDenied = errors.New("tool is not available to apps")
)

// newClient connects Jaz to a server declaring the MCP Apps extension, without
// which a server following the extension registers text-only tools.
func newClient() *mcpsdk.Client {
	capabilities := &mcpsdk.ClientCapabilities{RootsV2: &mcpsdk.RootCapabilities{ListChanged: true}}
	capabilities.AddExtension("io.modelcontextprotocol/ui", map[string]any{"mimeTypes": []string{AppMIMEType, mcpapp.SkybridgeMIMEType}})
	return mcpsdk.NewClient(&mcpsdk.Implementation{Name: "jaz", Version: "0.1.0"}, &mcpsdk.ClientOptions{Capabilities: capabilities})
}

// Entrypoint is an MCP App a person opens directly rather than through the
// model, as OpenAI's MCP extensions declare in _meta["openai/ui"]: a
// fullscreen app in the sidebar ("global"), a tab in a thread's side panel
// ("thread"), or a viewer for files with the given extensions ("file").
type Entrypoint struct {
	ServerID   string   `json:"server_id"`
	Tool       string   `json:"tool"`
	Type       string   `json:"type"`
	Title      string   `json:"title"`
	Icon       string   `json:"icon,omitempty"`
	Extensions []string `json:"extensions,omitempty"`
}

func sameAppCatalog(a, b *serverSession) bool {
	return reflect.DeepEqual(a.apps.entrypoints, b.apps.entrypoints)
}

type appResource struct {
	uri    string
	legacy bool
}

// serverApps is what a server's tools declare for MCP Apps: the UI resource
// each linked tool opens, its entrypoints, and the tools apps may call.
type serverApps struct {
	serverID    string
	icon        string
	resources   map[string]appResource
	entrypoints []Entrypoint
	callable    map[string]bool
}

func newServerApps(server mcpconfig.Server, init *mcpsdk.InitializeResult) *serverApps {
	apps := &serverApps{serverID: server.ID, resources: map[string]appResource{}, callable: map[string]bool{}}
	if usableIcon(server.PluginIcon) {
		apps.icon = server.PluginIcon
	} else if init != nil && init.ServerInfo != nil {
		apps.icon = mcpIcon(init.ServerInfo.Icons)
	}
	return apps
}

func mcpIcon(icons []mcpsdk.Icon) string {
	for _, icon := range icons {
		if usableIcon(icon.Source) {
			return icon.Source
		}
	}
	return ""
}

// Calls persist in every transcript update. Larger icons stay in the plugin catalog.
func usableIcon(src string) bool {
	return len(src) <= 16<<10 && (strings.HasPrefix(src, "https://") || strings.HasPrefix(src, "data:image/"))
}

// add records what one tool declares. An entrypoint's tool is callable by the
// host whatever its visibility, as opening the entrypoint calls it.
func (a *serverApps) add(tool *mcpsdk.Tool, callable bool) {
	if callable {
		a.callable[tool.Name] = true
	}
	uri := mcpapp.ResourceURI(tool.Meta)
	if uri == "" {
		return
	}
	a.resources[tool.Name] = appResource{uri: uri, legacy: mcpapp.Legacy(tool.Meta)}
	if tool.Meta["openai/ui"] == nil {
		return
	}
	var ui struct {
		Entrypoints []struct {
			Type       string   `json:"type"`
			Extensions []string `json:"extensions"`
		} `json:"entrypoints"`
	}
	data, err := json.Marshal(tool.Meta["openai/ui"])
	if err != nil || json.Unmarshal(data, &ui) != nil {
		return
	}
	for _, declared := range ui.Entrypoints {
		point := Entrypoint{ServerID: a.serverID, Tool: tool.Name, Type: declared.Type, Title: toolTitle(tool), Icon: a.icon}
		switch declared.Type {
		case "global", "thread":
		case "file":
			for _, ext := range declared.Extensions {
				if strings.HasPrefix(ext, ".") {
					point.Extensions = append(point.Extensions, strings.ToLower(ext))
				}
			}
			if len(point.Extensions) == 0 {
				continue
			}
		default:
			continue
		}
		a.entrypoints = append(a.entrypoints, point)
		a.callable[tool.Name] = true
	}
}

func toolTitle(tool *mcpsdk.Tool) string {
	if tool.Title != "" {
		return tool.Title
	}
	if tool.Annotations != nil && tool.Annotations.Title != "" {
		return tool.Annotations.Title
	}
	return tool.Name
}

// Entrypoints lists the MCP Apps people can open from connected servers. It
// waits for the first full refresh, so a client asking as Jaz starts gets
// them instead of an empty list.
func (m *Manager) Entrypoints(ctx context.Context) ([]Entrypoint, error) {
	select {
	case <-m.refreshed:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	servers, err := m.store.ListMCPServers()
	if err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := []Entrypoint{}
	for _, server := range servers {
		if session := m.sessions[server.ID]; session != nil {
			out = append(out, session.apps.entrypoints...)
		}
	}
	return out, nil
}

// ReadApp returns the HTML document of the MCP App a server's tool opens,
// held to the policy its resource declares.
func (m *Manager) ReadApp(ctx context.Context, serverID, tool string) (string, error) {
	session := m.session(serverID)
	if session == nil || session.apps.resources[tool].uri == "" {
		return "", ErrAppNotFound
	}
	resource := session.apps.resources[tool]
	result, err := session.readResource(ctx, resource.uri)
	if err != nil {
		return "", err
	}
	for _, content := range result.Contents {
		if !mcpapp.IsHTML(content.MIMEType) {
			continue
		}
		html := content.Text
		if html == "" {
			html = string(content.Blob)
		}
		if html == "" {
			continue
		}
		return mcpapp.Document(html, mcpapp.ResourceMIME(content.MIMEType, resource.legacy), content.Meta), nil
	}
	return "", fmt.Errorf("mcp app %s has no %s content", resource.uri, AppMIMEType)
}

// CallAppTool relays a tool call from an app, or from the host opening an
// entrypoint, to the app's own server. Only tools visible to apps and
// entrypoint tools may be called.
func (m *Manager) CallAppTool(ctx context.Context, serverID, name string, arguments json.RawMessage, meta mcpsdk.Meta) (*mcpsdk.CallToolResult, error) {
	session := m.session(serverID)
	if session == nil || len(session.apps.resources) == 0 {
		return nil, ErrAppNotFound
	}
	// A tool the catalog has never seen may have come with a new deploy of
	// the server's app, so the catalogs reload once before it is refused.
	if !session.apps.callable[name] && !slices.ContainsFunc(session.tools, func(tool remoteTool) bool { return tool.spec.Name == name }) {
		m.Refresh(context.WithoutCancel(ctx))
		session = m.session(serverID)
	}
	if session == nil || !session.apps.callable[name] {
		return nil, fmt.Errorf("%w: %s", ErrAppToolDenied, name)
	}
	return session.callTool(ctx, &mcpsdk.CallToolParams{Name: name, Arguments: arguments, Meta: meta})
}

// CallAppBridgeTool resolves an allowlisted tool across connected MCP servers
// for a Jaz App's window.jaz.tools.call bridge, respecting app visibility.
func (m *Manager) CallAppBridgeTool(ctx context.Context, name string, arguments json.RawMessage) (*mcpsdk.CallToolResult, error) {
	m.mu.RLock()
	var target *serverSession
	for _, session := range m.sessions {
		if session != nil && session.apps.callable[name] {
			target = session
			break
		}
	}
	m.mu.RUnlock()
	if target == nil {
		return nil, fmt.Errorf("%w: %s", ErrAppToolDenied, name)
	}
	return target.callTool(ctx, &mcpsdk.CallToolParams{Name: name, Arguments: arguments})
}

type sessionEventAppender interface {
	AppendSessionEvents(id string, events ...sessionevents.Event) error
}

type sessionEventPublisher interface {
	Publish(event sessionevents.Event)
}

// WithSessionEvents shows the apps agents open in their threads.
func WithSessionEvents(store sessionEventAppender, bus sessionEventPublisher) Option {
	return func(m *Manager) {
		m.eventStore = store
		m.eventBus = bus
	}
}

func (m *Manager) proxyCall(tool remoteTool, hasView bool) mcpsdk.ToolHandler {
	return func(ctx context.Context, req *mcpsdk.CallToolRequest) (*mcpsdk.CallToolResult, error) {
		result, data, err := tool.callForAgent(ctx, req.Params.Arguments)
		if err != nil {
			return nil, err
		}
		call := tool.invocation
		call.InvocationID = rand.Text()
		if hasView && !result.IsError {
			m.PresentApp(mcpsession.SessionID(req), &sessionevents.MCPAppEvent{
				MCP: &call, ServerID: call.ServerID, Tool: call.Tool, Presented: true, Arguments: req.Params.Arguments, Result: data,
			})
		}
		result.Meta = mcpsdk.Meta{protocol.MCPInvocationMetaKey: call}
		return result, nil
	}
}

func (m *Manager) PresentApp(sessionID string, app *sessionevents.MCPAppEvent) {
	if m.eventStore == nil || sessionID == "" || (m.AppVisible != nil && !m.AppVisible(sessionID)) {
		return
	}
	events := []sessionevents.Event{{
		SessionID: sessionID,
		Type:      sessionevents.TypeMCPApp,
		MCPApp:    app,
		At:        time.Now().UTC(),
	}}
	// AppendSessionEvents assigns Seq in place; publish the stored event.
	if err := m.eventStore.AppendSessionEvents(sessionID, events...); err != nil {
		m.log.Warn("save MCP app", "session", sessionID, "error", err)
		return
	}
	m.eventBus.Publish(events[0])
}

func (m *Manager) session(serverID string) *serverSession {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.sessions[serverID]
}

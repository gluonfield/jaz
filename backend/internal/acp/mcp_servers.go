package acp

import (
	"context"
	"encoding/json"
	"net/url"
	"strings"

	acpschema "github.com/gluonfield/acp-transport/acp"
	mcpconfig "github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
)

const jaztoolsSurfaceQueryParam = "jaztools_surface"

type httpMCPServer struct {
	Type    string             `json:"type"`
	Name    string             `json:"name"`
	URL     string             `json:"url"`
	Headers []mcpconfig.Header `json:"headers"`
}

type mcpProcess struct {
	mcpPolicy   string
	mcpAttached bool
	mcpRefresh  string
	mcpRevision uint64
}

func supportsHTTPMCP(initRaw json.RawMessage) bool {
	var init struct {
		AgentCapabilities acpschema.AgentCapabilities `json:"agentCapabilities"`
	}
	return json.Unmarshal(initRaw, &init) == nil && init.AgentCapabilities.MCPCapabilities != nil && init.AgentCapabilities.MCPCapabilities.HTTP
}

func (m *Manager) mcpServersForAgent(ctx context.Context, initRaw json.RawMessage, policy string) []json.RawMessage {
	if !supportsHTTPMCP(initRaw) {
		return []json.RawMessage{}
	}
	servers, err := enabledHTTPMCPServers(ctx, m.cfg.MCPServers, policy)
	if err != nil {
		m.log.Warn("load mcp servers for acp failed", "error", err)
		servers = nil
	}
	if servers == nil {
		return []json.RawMessage{}
	}
	return servers
}

type SessionMCPServers interface {
	ListMCPServersForSession(string) ([]mcpconfig.Server, error)
}

func enabledHTTPMCPServers(ctx context.Context, source SessionMCPServers, policy string) ([]json.RawMessage, error) {
	servers, err := sessionHTTPMCPServers(ctx, source, policy)
	if err != nil {
		return nil, err
	}
	var out []json.RawMessage
	for _, server := range servers {
		data, err := json.Marshal(server)
		if err != nil {
			return nil, err
		}
		out = append(out, data)
	}
	return out, nil
}

func sessionHTTPMCPServers(ctx context.Context, source SessionMCPServers, policy string) ([]httpMCPServer, error) {
	if source == nil {
		return nil, nil
	}
	servers, err := source.ListMCPServersForSession(mcpsession.ID(ctx))
	if err != nil {
		return nil, err
	}
	var out []httpMCPServer
	for _, server := range servers {
		if !server.Enabled {
			continue
		}
		if server.Transport != mcpconfig.TransportStreamableHTTP {
			continue
		}
		if !mcpServerAllowed(policy, server) {
			continue
		}
		headers := resolvedACPHeaders(ctx, server)
		if headers == nil {
			// codex-acp's schema requires an array; null fails session/new.
			headers = []mcpconfig.Header{}
		}
		out = append(out, httpMCPServer{
			Type:    "http",
			Name:    server.Name,
			URL:     mcpServerURL(policy, server),
			Headers: headers,
		})
	}
	return out, nil
}

func mcpServerAllowed(policy string, server mcpconfig.Server) bool {
	policy = strings.TrimSpace(policy)
	if restrictedWorkerPolicy(policy) {
		return isJaztoolsServer(server)
	}
	return fullMCPPolicy(policy)
}

// mcpServerURL routes the jaztools server to the tool surface named by the
// policy itself: the policy string and the jaztools surface query param are one
// and the same, so they cannot drift out of sync.
func mcpServerURL(policy string, server mcpconfig.Server) string {
	policy = strings.TrimSpace(policy)
	if policy != MCPServerPolicyAll && isJaztoolsServer(server) {
		return jaztoolsSurfaceURL(server.URL, policy)
	}
	return server.URL
}

func isJaztoolsServer(server mcpconfig.Server) bool {
	return strings.EqualFold(strings.TrimSpace(server.ID), "jaztools") ||
		strings.EqualFold(strings.TrimSpace(server.Name), "jaztools")
}

func jaztoolsSurfaceURL(raw, surface string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	q := u.Query()
	q.Set(jaztoolsSurfaceQueryParam, surface)
	u.RawQuery = q.Encode()
	return u.String()
}

func resolvedACPHeaders(ctx context.Context, server mcpconfig.Server) []mcpconfig.Header {
	server.Headers = resolveSessionHeaderValues(ctx, server.Headers)
	headers, err := mcpconfig.ResolvedHeaders(server, false)
	if err != nil {
		return nil
	}
	return headers
}

func resolveSessionHeaderValues(ctx context.Context, headers []mcpconfig.Header) []mcpconfig.Header {
	sessionID := mcpsession.ID(ctx)
	out := make([]mcpconfig.Header, 0, len(headers))
	for _, header := range headers {
		header.Name = strings.TrimSpace(header.Name)
		if !strings.EqualFold(header.Name, mcpsession.HeaderName) {
			out = append(out, header)
			continue
		}
		if header.Value != mcpsession.HeaderPlaceholder {
			if strings.TrimSpace(header.Value) != "" {
				out = append(out, header)
			}
			continue
		}
		if sessionID != "" {
			header.Value = sessionID
			out = append(out, header)
		}
	}
	return out
}

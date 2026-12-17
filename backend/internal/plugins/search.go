package plugins

import (
	"context"

	"github.com/gluonfield/jaz/backend/internal/connections"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/pluginsearch"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func AddSearchTools(server *mcp.Server, store *Store, connService *connections.Service) {
	var state storage.PluginStore
	if store != nil {
		state = store.stateStore
	}
	svc := &Service{store: store, state: state, connections: connService}
	svc.AddSearchTo(server)
}

func (s *Service) AddSearchTo(server *mcp.Server) {
	tool := protocol.BuiltinTools()[protocol.ToolPluginsSearch]
	mcp.AddTool(server, &mcp.Tool{
		Name:        SearchMCPToolName,
		InputSchema: tool.InputSchema,
		Title:       "Search plugins",
		Description: tool.Description,
	}, s.searchMCP)
}

func (s *Service) searchMCP(ctx context.Context, _ *mcp.CallToolRequest, input pluginsearch.Input) (*mcp.CallToolResult, pluginsearch.Output, error) {
	catalog, err := s.List(ctx, false)
	if err != nil {
		return nil, pluginsearch.Output{}, err
	}
	entries := make([]pluginsearch.Entry, 0, len(catalog.Plugins))
	for _, p := range catalog.Plugins {
		entry := pluginsearch.Entry{
			Result: pluginsearch.Result{ID: p.ID, Name: p.DisplayName, Description: p.Description, Installed: p.Installed, Enabled: p.Enabled},
			Terms:  append([]string{p.Author, p.Category}, p.Keywords...),
		}
		for _, skill := range p.Skills {
			entry.Terms = append(entry.Terms, skill.Name)
		}
		for _, variable := range p.ConfigVariables {
			if variable.Required && !p.ConfigSet[variable.Name] {
				entry.Status = "configuration_required"
				break
			}
		}
		if auth := p.Auth; auth != nil {
			entry.Connected = &auth.Connected
			entry.CanConnect = (!p.Installed || p.Enabled) && auth.Status == "available" && (!auth.Connected || auth.MultiAccount)
			for _, account := range auth.Accounts {
				entry.Accounts = append(entry.Accounts, connections.AccountLabel(account))
			}
		}
		entries = append(entries, entry)
	}
	return nil, pluginsearch.Search(input.Query, entries), nil
}

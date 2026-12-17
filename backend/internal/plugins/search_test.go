package plugins

import (
	"testing"

	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol/pluginsearch"
)

func TestSearchMarketplaceAcrossInstallAndRemoval(t *testing.T) {
	ctx := t.Context()
	repo := makeGitRepo(t, map[string]string{
		".jaz-plugin/marketplace.json": `{"plugins":[{"name":"wolfram","source":"./plugins/wolfram"}]}`,
		"plugins/wolfram/plugin.json":  `{"name":"wolfram","displayName":"Wolfram","mcpAuth":"public","mcpServers":{"main":{"type":"http","url":"https://example.org/mcp"}}}`,
	})
	layout := runtimefiles.New(t.TempDir())
	db, err := sqlitestore.New(layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	svc := NewService(New(layout), db, nil, nil, nil, nil)
	if _, err := svc.AddSource(ctx, RepositoryInput{Repository: repo}); err != nil {
		t.Fatal(err)
	}
	check := func(query string, installed bool) {
		t.Helper()
		_, result, err := svc.searchMCP(ctx, nil, pluginsearch.Input{Query: query})
		if err != nil || len(result.Plugins) != 1 {
			t.Fatalf("search %q: %+v, %v", query, result, err)
		}
		p := result.Plugins[0]
		if p.ID != "wolfram" || p.Installed != installed || p.Enabled != installed || p.ConnectLink != "" || p.PreviewLink != "jaz://plugin/wolfram" {
			t.Fatalf("search %q, installed=%t: %+v", query, installed, p)
		}
		servers, err := svc.ListMCPServers()
		if err != nil || (len(servers) != 0) != installed {
			t.Fatalf("installed=%t: servers=%v, %v", installed, servers, err)
		}
	}
	check("Wolfram plugin", false)
	if _, err := svc.Install(ctx, RepositoryInput{PluginID: "wolfram"}); err != nil {
		t.Fatal(err)
	}
	check("WolframAlpha", true)
	if err := svc.Remove(ctx, "wolfram"); err != nil {
		t.Fatal(err)
	}
	check("wolfram", false)
}

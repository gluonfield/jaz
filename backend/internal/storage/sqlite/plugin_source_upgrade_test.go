package sqlite

import (
	"encoding/json"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func TestMarketplaceMovePreservesInstalledPlugins(t *testing.T) {
	ctx := t.Context()
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	downgradeSchema(t, store, 123)

	const old = "cambridgeadvancedsystems/jaz-plugins-official"
	const current = "gluonfield/jaz-plugins-official"
	const catalog = `[
		{"id":"tasks","source_repo":"` + old + `","repository":"` + old + `","description":"` + old + `"},
		{"id":"external","source_repo":"` + old + `","repository":"publisher/other","upstream_repo":"https://github.com/` + old + `"}
	]`
	for _, workspace := range []string{storage.LocalWorkspaceID, "both"} {
		if err := store.SavePluginSource(ctx, storage.PluginSourceRecord{
			WorkspaceID: workspace, ID: old, Repository: old, URL: "https://github.com/" + old + ".git",
			AutoUpdate: true, CatalogJSON: []byte(catalog), CatalogImportKey: "previous",
		}); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.SavePluginSource(ctx, storage.PluginSourceRecord{WorkspaceID: "both", ID: current, CommitSHA: "newer"}); err != nil {
		t.Fatal(err)
	}
	for id, repo := range map[string]string{"tasks": old, "other": old + "-extra"} {
		state := storage.PluginStateRecord{PluginID: id, SourceID: old, SourceRepository: repo, CommitSHA: "pinned"}
		if err := store.SavePluginState(ctx, state); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.migrate(); err != nil {
		t.Fatal(err)
	}
	sources, err := store.ListPluginSources(ctx, storage.LocalWorkspaceID)
	if err != nil || len(sources) != 1 {
		t.Fatalf("upgraded sources = %+v, err = %v", sources, err)
	}
	got := sources[0]
	if got.ID != current || got.Repository != current || got.URL != "https://github.com/"+current+".git" ||
		!got.AutoUpdate || got.CatalogImportKey != "" {
		t.Fatalf("upgraded marketplace = %+v", got)
	}
	var entries []map[string]string
	if err := json.Unmarshal(got.CatalogJSON, &entries); err != nil || len(entries) != 2 ||
		entries[0]["source_repo"] != current || entries[0]["repository"] != current || entries[0]["description"] != old ||
		entries[1]["repository"] != "publisher/other" || entries[1]["upstream_repo"] != "https://github.com/"+current {
		t.Fatalf("upgraded catalog = %s, err = %v", got.CatalogJSON, err)
	}
	both, err := store.ListPluginSources(ctx, "both")
	if err != nil || len(both) != 1 || both[0].CommitSHA != "newer" {
		t.Fatalf("existing marketplace overwritten or duplicated: %+v, err = %v", both, err)
	}
	for id, repo := range map[string]string{"tasks": current, "other": old + "-extra"} {
		state, found, err := store.GetPluginState(ctx, storage.LocalWorkspaceID, id)
		if err != nil || !found || state.SourceID != current || state.SourceRepository != repo || state.CommitSHA != "pinned" {
			t.Fatalf("upgraded %s = %+v, err = %v", id, state, err)
		}
	}
}

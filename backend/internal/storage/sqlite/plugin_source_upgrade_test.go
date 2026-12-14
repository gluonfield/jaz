package sqlite

import (
	"io/fs"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/pressly/goose/v3"
)

func TestMarketplaceMovePreservesInstalledPlugins(t *testing.T) {
	ctx := t.Context()
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	migrations, err := fs.Sub(sqliteMigrations, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	provider, err := goose.NewProvider(goose.DialectSQLite3, store.db, migrations, goose.WithDisableGlobalRegistry(true))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, 123); err != nil {
		t.Fatal(err)
	}

	const old = "cambridgeadvancedsystems/jaz-plugins-official"
	const current = "gluonfield/jaz-plugins-official"
	source := storage.PluginSourceRecord{
		ID: old, Repository: old, URL: "https://github.com/" + old + ".git", AutoUpdate: true,
		CatalogJSON: []byte(`[{"id":"tasks","source_repo":"` + old + `"}]`),
	}
	if err := store.SavePluginSource(ctx, source); err != nil {
		t.Fatal(err)
	}
	source.WorkspaceID = "both"
	if err := store.SavePluginSource(ctx, source); err != nil {
		t.Fatal(err)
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
		!got.AutoUpdate || string(got.CatalogJSON) != `[{"id":"tasks","source_repo":"`+current+`"}]` {
		t.Fatalf("upgraded marketplace = %+v", got)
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

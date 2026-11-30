package plugins

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/wins/jaz/backend/internal/runtimefiles"
	"github.com/wins/jaz/backend/internal/storage"
	sqlitestore "github.com/wins/jaz/backend/internal/storage/sqlite"
)

func TestMarketplaceRepairsLegacyCatalogAtSameCommit(t *testing.T) {
	const legacyCount, fullCount = 6, 232
	legacy := make([]MarketplaceEntry, 0, legacyCount)
	shared := make([]map[string]any, 0, legacyCount)
	extra := make([]map[string]any, 0, fullCount-legacyCount)
	files := map[string]string{}
	for i := range fullCount {
		id := fmt.Sprintf("plugin-%03d", i)
		if i < legacyCount {
			path := "packages/" + id
			files[path+"/plugin.json"] = manifestJSON(t, map[string]any{"name": id})
			shared = append(shared, map[string]any{"name": id, "source": "./" + path})
			legacy = append(legacy, MarketplaceEntry{ID: id, DisplayName: id})
			continue
		}
		extra = append(extra, map[string]any{
			"name":   id,
			"source": map[string]string{"source": "github", "repo": "example/" + id},
		})
	}
	files[".agents/plugins/marketplace.json"] = manifestJSON(t, map[string]any{"plugins": shared})
	files[".jaz-plugin/marketplace.json"] = manifestJSON(t, map[string]any{"plugins": extra})
	repo := makeGitRepo(t, files)
	sha := fixtureGit(t, repo, "rev-parse", "HEAD")
	officialURL, err := repositoryURL(DefaultMarketplaceRepo)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_CONFIG_COUNT", "1")
	t.Setenv("GIT_CONFIG_KEY_0", "url."+repo+".insteadOf")
	t.Setenv("GIT_CONFIG_VALUE_0", officialURL)
	legacyJSON, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name string
		sync func(*Service, context.Context) error
	}{
		{"startup sync", (*Service).SyncSources},
		{"refresh", (*Service).RefreshSources},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			layout := runtimefiles.New(t.TempDir())
			db, err := sqlitestore.New(layout.Root)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			svc := NewService(New(layout), db, nil, nil, nil, nil)
			seed := storage.PluginSourceRecord{
				ID:            DefaultMarketplaceSourceID(),
				Repository:    DefaultMarketplaceRepo,
				URL:           officialURL,
				CommitSHA:     sha,
				AutoUpdate:    true,
				IsMarketplace: true,
				CatalogJSON:   legacyJSON,
				UpdatedAt:     time.Unix(1, 0).UTC(),
			}
			if err := db.SavePluginSource(ctx, seed); err != nil {
				t.Fatal(err)
			}
			assertCatalog := func(count int) {
				t.Helper()
				sources, err := svc.ListSources(ctx)
				if err != nil || len(sources) != 1 {
					t.Fatalf("marketplace sources = %d, err = %v", len(sources), err)
				}
				src := sources[0]
				if src.CommitSHA != sha || !src.BuiltIn || !src.AutoUpdate || len(src.Plugins) != count {
					t.Fatalf("catalog at %s: built-in = %v, auto-update = %v, entries = %d; want %d at %s", src.CommitSHA, src.BuiltIn, src.AutoUpdate, len(src.Plugins), count, sha)
				}
				for i, entry := range src.Plugins {
					if want := fmt.Sprintf("plugin-%03d", i); entry.ID != want {
						t.Fatalf("entry %d = %q, want %q", i, entry.ID, want)
					}
				}
			}

			assertCatalog(legacyCount)
			if err := tc.sync(svc, ctx); err != nil {
				t.Fatal(err)
			}
			assertCatalog(fullCount)

			repaired, found, err := db.GetPluginSource(ctx, storage.LocalWorkspaceID, seed.ID)
			if err != nil || !found {
				t.Fatalf("load repaired catalog: found = %v, err = %v", found, err)
			}
			var legacyRead []MarketplaceEntry
			if err := json.Unmarshal(repaired.CatalogJSON, &legacyRead); err != nil || len(legacyRead) != fullCount {
				t.Fatalf("legacy catalog reader got %d entries, err = %v", len(legacyRead), err)
			}
			repaired.UpdatedAt = seed.UpdatedAt
			if err := db.SavePluginSource(ctx, repaired); err != nil {
				t.Fatal(err)
			}
			if err := tc.sync(svc, ctx); err != nil {
				t.Fatal(err)
			}
			current, _, err := db.GetPluginSource(ctx, storage.LocalWorkspaceID, seed.ID)
			if err != nil || !current.UpdatedAt.Equal(repaired.UpdatedAt) {
				t.Fatalf("same-commit sync reimported current catalog: updated_at = %v, err = %v", current.UpdatedAt, err)
			}
		})
	}
}

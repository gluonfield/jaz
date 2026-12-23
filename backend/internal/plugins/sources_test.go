package plugins

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/testgit"
)

func seedTestSkills(t *testing.T) (*Service, string, string) {
	t.Helper()
	repo := makeGitRepo(t, map[string]string{
		".agents/plugins/marketplace.json":          `{"plugins":[{"name":"jaz-skills","source":"./plugins/jaz-skills"}]}`,
		"plugins/jaz-skills/plugin.json":            `{"name":"jaz-skills"}`,
		"plugins/jaz-skills/skills/review/SKILL.md": "---\nname: review\ndescription: Review code\n---\nReview",
	})
	url, err := repositoryURL(DefaultMarketplaceRepo)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_CONFIG_COUNT", "1")
	t.Setenv("GIT_CONFIG_KEY_0", "url."+repo+".insteadOf")
	t.Setenv("GIT_CONFIG_VALUE_0", url)
	layout := runtimefiles.New(t.TempDir())
	db, err := sqlitestore.New(layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	svc := NewService(New(layout), db, nil, nil, nil, nil)
	ctx := t.Context()
	if err := svc.SyncSources(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(layout.Plugins, "jaz-skills", "skills", "review", "SKILL.md")); err != nil {
		t.Fatal(err)
	}
	if !svc.IsEnabled(ctx, "jaz-skills") {
		t.Fatal("missing default skills")
	}
	return svc, repo, filepath.Join(layout.Plugins, "jaz-skills")
}

func TestJazSkillsUpdatesStaySkillsOnly(t *testing.T) {
	svc, repo, dir := seedTestSkills(t)
	update := func(manifest string) error {
		t.Helper()
		fixtureFiles(t, repo, map[string]string{"plugins/jaz-skills/plugin.json": manifest})
		fixtureGit(t, repo, "add", "--all")
		testgit.Snapshot(t, repo)
		return svc.SyncSources(t.Context())
	}
	const valid = `{"name":"jaz-skills","version":"2"}`
	if err := update(valid); err != nil {
		t.Fatal(err)
	}
	const expanded = `{"name":"jaz-skills","version":"3","mcpServers":{"main":{"url":"https://example.org/mcp"}}}`
	if err := update(expanded); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected skills-only rejection, got %v", err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "plugin.json"))
	if err != nil || string(data) != valid {
		t.Fatalf("expected previous skills revision, got %q, %v", data, err)
	}
}

func TestJazSkillsSeedRespectsRemoval(t *testing.T) {
	svc, _, dir := seedTestSkills(t)
	ctx := t.Context()
	if err := svc.store.Remove("jaz-skills"); err != nil {
		t.Fatal(err)
	}
	// Simulate another fetch completing after the first seed was removed.
	if done, err := svc.store.commitSkillsSeed(ctx, []preparedPlugin{{}}); !done || err != nil {
		t.Fatalf("stale fetch was not ignored: %v", err)
	}
	if err := svc.SyncSources(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("removed skills restored: %v", err)
	}
}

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
			sync := func() {
				t.Helper()
				if err := tc.sync(svc, ctx); err != nil {
					t.Fatal(err)
				}
			}

			assertCatalog(legacyCount)
			sync()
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
			sync()
			current, _, err := db.GetPluginSource(ctx, storage.LocalWorkspaceID, seed.ID)
			if err != nil || !current.UpdatedAt.Equal(repaired.UpdatedAt) {
				t.Fatalf("same-commit sync reimported current catalog: updated_at = %v, err = %v", current.UpdatedAt, err)
			}

			// Older binaries can replace the catalog while leaving the key untouched.
			current.CatalogJSON = legacyJSON
			if err := db.SavePluginSource(ctx, current); err != nil {
				t.Fatal(err)
			}
			sync()
			assertCatalog(fullCount)
		})
	}
}

func TestRefreshKeepsEmptyCatalogAtSameCommit(t *testing.T) {
	repo := makeGitRepo(t, map[string]string{
		".agents/plugins/marketplace.json": `{"plugins":[{"name":"unsupported","source":{"source":"unsupported"}}]}`,
	})
	sha := fixtureGit(t, repo, "rev-parse", "HEAD")
	layout := runtimefiles.New(t.TempDir())
	db, err := sqlitestore.New(layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	svc := NewService(New(layout), db, nil, nil, nil, nil)
	source, err := svc.AddSource(t.Context(), RepositoryInput{Repository: repo, Ref: sha})
	if err != nil || source.CommitSHA != sha || len(source.Plugins) != 0 {
		t.Fatalf("empty catalog = %+v, err = %v", source, err)
	}
	// A pinned ref can be checked without the repository, but reimport needs it.
	if err := os.Rename(repo, filepath.Join(t.TempDir(), "offline")); err != nil {
		t.Fatal(err)
	}
	if err := svc.RefreshSources(t.Context()); err != nil {
		t.Fatalf("refresh reimported a current empty catalog: %v", err)
	}
}

func TestMarketplaceKeepsUpstreamMetadataSeparateFromInstallSource(t *testing.T) {
	const logo = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>`
	repo := makeGitRepo(t, map[string]string{
		".jaz-plugin/marketplace.json": `{"plugins":[
			{"name":"wrapped","source":"./plugins/wrapped"},
			{"name":"external","source":{"source":"github","repo":"publisher/external","path":"plugin"}}
		]}`,
		"plugins/wrapped/plugin.json": `{"name":"wrapped","repository":{"url":"https://github.com/publisher/wrapped"},"logo":"./icon.svg"}`,
		"plugins/wrapped/icon.svg":    logo,
	})
	upstream := makeGitRepo(t, map[string]string{"plugin/plugin.json": `{"name":"external"}`})
	t.Setenv("GIT_CONFIG_COUNT", "1")
	t.Setenv("GIT_CONFIG_KEY_0", "url."+upstream+".insteadOf")
	t.Setenv("GIT_CONFIG_VALUE_0", "https://github.com/publisher/external.git")
	registryCommit := fixtureGit(t, repo, "rev-parse", "HEAD")
	layout := runtimefiles.New(t.TempDir())
	db, err := sqlitestore.New(layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	svc := NewService(New(layout).WithStateStore(db), db, nil, nil, nil, nil)
	ctx := t.Context()
	source, err := svc.AddSource(ctx, RepositoryInput{Repository: repo, Ref: registryCommit})
	if err != nil {
		t.Fatal(err)
	}
	legacy, found, err := db.GetPluginSource(ctx, storage.LocalWorkspaceID, source.ID)
	if err != nil || !found {
		t.Fatalf("missing marketplace cache: %v", err)
	}
	for i := range source.Plugins {
		entry := &source.Plugins[i]
		entry.UpstreamRepo = ""
		if entry.InstallRepo == "" {
			entry.InstallRepo = source.Repository
		}
	}
	legacy.CatalogJSON, err = json.Marshal(source.Plugins)
	if err != nil {
		t.Fatal(err)
	}
	_, suffix, _ := strings.Cut(catalogImportKey(legacy), ":")
	legacy.CatalogImportKey = "1:" + suffix
	if err := db.SavePluginSource(ctx, legacy); err != nil {
		t.Fatal(err)
	}
	if err := svc.RefreshSources(ctx); err != nil {
		t.Fatal(err)
	}
	wrapped, err := svc.Get(ctx, "wrapped", false)
	if err != nil {
		t.Fatal(err)
	}
	if wrapped.Repository != "https://github.com/publisher/wrapped" || wrapped.Source == nil ||
		wrapped.Source.ID != source.ID || wrapped.Source.Repository != repo || wrapped.Source.Path != "plugins/wrapped" {
		t.Fatalf("wrapped plugin metadata = %+v, source = %+v", wrapped, wrapped.Source)
	}
	if wrapped.Icon.Kind != "data" || wrapped.Icon.Value != "data:image/svg+xml;base64,"+base64.StdEncoding.EncodeToString([]byte(logo)) {
		t.Fatalf("wrapped plugin icon = %+v", wrapped.Icon)
	}
	external, err := svc.Get(ctx, "external", false)
	if err != nil {
		t.Fatal(err)
	}
	if external.Repository != "publisher/external" || external.Source == nil ||
		external.Source.Repository != external.Repository || external.Source.Path != "plugin" ||
		external.Source.Ref != "" || external.Source.Commit != "" {
		t.Fatalf("external plugin metadata = %+v, source = %+v", external, external.Source)
	}
	result, err := svc.Install(ctx, RepositoryInput{PluginID: wrapped.ID})
	if err != nil || len(result.Plugins) != 1 || result.Plugins[0].Source == nil || *result.Plugins[0].Source != *wrapped.Source ||
		result.Plugins[0].Repository != wrapped.Repository || result.Plugins[0].Icon != wrapped.Icon {
		t.Fatalf("install from marketplace = %+v, err = %v", result, err)
	}
	result, err = svc.Install(ctx, RepositoryInput{PluginID: external.ID})
	upstreamCommit := fixtureGit(t, upstream, "rev-parse", "HEAD")
	if err != nil || len(result.Plugins) != 1 || result.Plugins[0].Source == nil || result.Plugins[0].Source.Commit != upstreamCommit {
		t.Fatalf("install external plugin = %+v, err = %v", result, err)
	}
}

func TestInstalledPluginFollowsItsMarketplaceListing(t *testing.T) {
	const logo = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M0 0h16v16z"/></svg>`
	registry := makeGitRepo(t, map[string]string{
		".agents/plugins/marketplace.json": `{"plugins":[{"name":"viewer","source":"./plugins/viewer"}]}`,
		"plugins/viewer/plugin.json":       `{"name":"viewer","version":"1"}`,
	})
	upstream := makeGitRepo(t, map[string]string{
		".agents/plugins/marketplace.json": `{"plugins":[{"name":"viewer","source":"./"}]}`,
		"plugin.json":                      `{"name":"viewer","version":"2"}`,
	})
	t.Setenv("GIT_CONFIG_COUNT", "1")
	t.Setenv("GIT_CONFIG_KEY_0", "url."+upstream+".insteadOf")
	t.Setenv("GIT_CONFIG_VALUE_0", "https://github.com/publisher/viewer.git")
	layout := runtimefiles.New(t.TempDir())
	db, err := sqlitestore.New(layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	svc := NewService(New(layout).WithStateStore(db), db, nil, nil, nil, nil)
	ctx := t.Context()
	branch := fixtureGit(t, registry, "branch", "--show-current")
	if _, err := svc.AddSource(ctx, RepositoryInput{Repository: registry, Ref: branch, AutoUpdate: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Install(ctx, RepositoryInput{PluginID: "viewer"}); err != nil {
		t.Fatal(err)
	}

	list := func(commit string) {
		t.Helper()
		if err := os.RemoveAll(filepath.Join(registry, "plugins")); err != nil {
			t.Fatal(err)
		}
		fixtureFiles(t, registry, map[string]string{
			".agents/plugins/marketplace.json": `{"plugins":[{"name":"viewer","logo":"./logos/viewer.svg","source":{"source":"github","repo":"publisher/viewer","sha":"` + commit + `"}}]}`,
			"logos/viewer.svg":                 logo,
		})
		fixtureGit(t, registry, "add", "--all")
		testgit.Snapshot(t, registry)
		if err := svc.RefreshSources(ctx); err != nil {
			t.Fatal(err)
		}
		viewer, err := svc.Get(ctx, "viewer", false)
		if err != nil || viewer.Source == nil || viewer.Source.Repository != "publisher/viewer" || viewer.Source.Commit != commit {
			t.Fatalf("installed plugin did not follow its listing to %s: %+v, %v", commit, viewer.Source, err)
		}
	}
	list(fixtureGit(t, upstream, "rev-parse", "HEAD"))
	fixtureFiles(t, upstream, map[string]string{"plugin.json": `{"name":"viewer","version":"3"}`})
	fixtureGit(t, upstream, "add", "--all")
	testgit.Snapshot(t, upstream)
	list(fixtureGit(t, upstream, "rev-parse", "HEAD"))

	sources, err := svc.ListSources(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, src := range sources {
		if src.Repository == registry && src.Plugins[0].IconDataURL != "data:image/svg+xml;base64,"+base64.StdEncoding.EncodeToString([]byte(logo)) {
			t.Fatalf("listing logo = %q", src.Plugins[0].IconDataURL)
		}
	}
}

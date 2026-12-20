package plugins

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/connections"
	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/testgit"
	"github.com/gluonfield/jaz/backend/pkg/integrations"
	integrationoauth "github.com/gluonfield/jaz/backend/pkg/integrations/oauth"
	"github.com/gluonfield/jaz/protocol/pluginsearch"
)

func fixtureGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	command := exec.Command("git", append([]string{"-c", "core.hooksPath=" + os.DevNull}, args...)...)
	command.Dir = dir
	data, err := command.Output()
	if err != nil {
		t.Fatalf("Git fixture operation failed: %v", err)
	}
	return strings.TrimSpace(string(data))
}

func fixtureFiles(t *testing.T, root string, files map[string]string) {
	t.Helper()
	for path, body := range files {
		path = filepath.Join(root, filepath.FromSlash(path))
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestRepositoryMarketplaceUpdateAndFailedReplacement(t *testing.T) {
	repo := t.TempDir()
	fixtureGit(t, repo, "init", "--quiet")
	fixtureFiles(t, repo, map[string]string{
		".agents/plugins/marketplace.json":        `{"plugins":[{"name":"alpha","source":"./plugins/alpha"},{"name":"beta","source":{"source":"local","path":"./plugins/beta"}},{"name":"script","source":{"source":"command","command":"never-run"}}],"owner":{"ignored":true},"policy":"ignored"}`,
		".claude-plugin/marketplace.json":         `{"plugins":[{"name":"excluded","source":"./plugins/excluded"}]}`,
		"plugins/alpha/plugin.json":               `{"name":"alpha"}`,
		"plugins/alpha/views/status.html":         "first",
		"plugins/beta/.claude-plugin/plugin.json": `{"name":"beta","version":"1"}`,
		"plugins/excluded/plugin.json":            `{"name":"excluded"}`,
	})
	fixtureGit(t, repo, "add", "--all")
	testgit.Snapshot(t, repo)
	first := fixtureGit(t, repo, "rev-parse", "HEAD")
	ref := fixtureGit(t, repo, "branch", "--show-current")
	layout := runtimefiles.New(t.TempDir())
	db, err := sqlitestore.New(layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	store := New(layout).WithStateStore(db)
	result, err := store.InstallRepository(t.Context(), RepositoryInput{Repository: repo, Ref: ref})
	if err != nil || len(result.Plugins) != 2 || len(result.Skipped) != 1 || result.Skipped[0].Name != "script" {
		t.Fatalf("marketplace install = %+v %v", result, err)
	}
	for _, plugin := range result.Plugins {
		if plugin.Source == nil || plugin.Source.Repository != repo || plugin.Source.Ref != ref || plugin.Source.Commit != first {
			t.Fatalf("origin = %+v", plugin)
		}
	}
	fixtureFiles(t, repo, map[string]string{"plugins/alpha/views/status.html": "second"})
	fixtureGit(t, repo, "add", "--all")
	testgit.Snapshot(t, repo)
	second := fixtureGit(t, repo, "rev-parse", "HEAD")
	updated, err := store.Update(t.Context(), "alpha")
	if err != nil || len(updated.Plugins) != 1 || updated.Plugins[0].Source.Commit != second {
		t.Fatalf("update = %+v %v", updated, err)
	}
	if view, err := store.View("alpha/status"); err != nil || view != "second" {
		t.Fatalf("updated view = %q %v", view, err)
	}
	listed, err := store.List()
	if err != nil || listed[1].Source.Commit != first {
		t.Fatalf("updating alpha also updated beta: %+v %v", listed, err)
	}
	fixtureFiles(t, repo, map[string]string{"plugins/alpha/views/status.html": "unpublished"})
	fixtureGit(t, repo, "add", "--all")
	testgit.Snapshot(t, repo)
	candidate, err := readPackage(filepath.Join(repo, "plugins", "alpha"), store.dataDir, nil)
	if err != nil {
		t.Fatal(err)
	}
	previous := *updated.Plugins[0].Source
	beta, err := readPackage(filepath.Join(repo, "plugins", "beta"), store.dataDir, nil)
	if err != nil {
		t.Fatal(err)
	}
	prepared, err := stagePackages(repo, []preparedPlugin{
		{plugin: candidate, path: filepath.Join(repo, "plugins", "alpha"), source: &Source{Repository: repo, Ref: ref, Commit: fixtureGit(t, repo, "rev-parse", "HEAD")}, expected: previous.Commit},
		{plugin: beta, path: filepath.Join(repo, "plugins", "beta"), source: &Source{Repository: repo, Ref: ref, Commit: first}},
	}, filepath.Join(t.TempDir(), "ready"), store.dataDir)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(prepared[1].path); err != nil {
		t.Fatal(err)
	}
	if _, err := store.publish(t.Context(), prepared); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("missing staged package did not fail its real rename: %v", err)
	}
	view, viewErr := store.View("alpha/status")
	listed, listErr := store.List()
	if viewErr != nil || listErr != nil || view != "second" || *listed[0].Source != previous || listed[1].Source.Commit != first {
		t.Fatalf("failed rename changed last good package/origin: %+v %q %v %v", listed, view, listErr, viewErr)
	}
}

func TestRepositoryMaterializesInRepoSymlinksAndRejectsEscapes(t *testing.T) {
	// Simulates base44/skills layout where plugins/base44/skills/app -> ../../../skills/app
	repo := t.TempDir()
	fixtureGit(t, repo, "init", "--quiet")
	fixtureFiles(t, repo, map[string]string{
		"skills/app/SKILL.md":                      "---\nname: base44-app\ndescription: Build Base44 apps\n---\n",
		"plugins/base44/.codex-plugin/plugin.json": `{"name":"base44","interface":{"displayName":"Base44"}}`,
	})
	skillsDir := filepath.Join(repo, "plugins", "base44", "skills")
	if err := os.MkdirAll(skillsDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join("..", "..", "..", "skills", "app"), filepath.Join(skillsDir, "app")); err != nil {
		t.Fatal(err)
	}
	fixtureGit(t, repo, "add", "--all")
	testgit.Snapshot(t, repo)

	store := New(runtimefiles.New(t.TempDir()))
	result, err := store.InstallRepository(t.Context(), RepositoryInput{Repository: repo})
	if err != nil || len(result.Plugins) != 1 || !slices.Equal(skillNames(result.Plugins[0].Skills), []string{"base44:base44-app"}) {
		t.Fatalf("symlink materialization failed = %+v, %v", result, err)
	}

	// Escaping symlink outside the repo must fail.
	outside := filepath.Join(t.TempDir(), "secret.txt")
	if err := os.WriteFile(outside, []byte("nope"), 0o600); err != nil {
		t.Fatal(err)
	}
	badRepo := t.TempDir()
	fixtureGit(t, badRepo, "init", "--quiet")
	fixtureFiles(t, badRepo, map[string]string{"plugin.json": `{"name":"escape"}`})
	if err := os.Symlink(outside, filepath.Join(badRepo, "leak.txt")); err != nil {
		t.Fatal(err)
	}
	fixtureGit(t, badRepo, "add", "--all")
	testgit.Snapshot(t, badRepo)
	if _, err := store.InstallRepository(t.Context(), RepositoryInput{Repository: badRepo}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("escaping symlink accepted: %v", err)
	}
}

func TestRepositorySourceConflictAndMarketplaceCatalogRefresh(t *testing.T) {
	repoA := makeGitRepo(t, map[string]string{
		".agents/plugins/marketplace.json": `{"plugins":[{"name":"alpha","source":"./plugins/alpha"}]}`,
		"plugins/alpha/plugin.json":        `{"name":"alpha","displayName":"Alpha A"}`,
		"plugins/alpha/.mcp.json":          `{"mcpServers":{"alpha":{"type":"http","url":"https://alpha.example/mcp"}}}`,
	})
	repoB := makeGitRepo(t, map[string]string{
		"plugins/alpha/plugin.json": `{"name":"alpha","displayName":"Alpha B"}`,
	})
	layout := runtimefiles.New(t.TempDir())
	db, err := sqlitestore.New(layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	svc := NewService(New(layout), db, nil, nil, nil, nil)

	src, err := svc.AddSource(t.Context(), RepositoryInput{Repository: repoA})
	if err != nil || !src.IsMarketplace || len(src.Plugins) != 1 || src.Plugins[0].ID != "alpha" {
		t.Fatalf("marketplace source = %+v, %v", src, err)
	}
	catalog, err := svc.List(t.Context(), false)
	if err != nil || len(catalog.Plugins) != 1 || catalog.Plugins[0].Installed || catalog.Plugins[0].Origin != "marketplace" {
		t.Fatalf("browse catalog = %+v, %v", catalog, err)
	}
	if catalog.Plugins[0].Auth == nil || catalog.Plugins[0].Auth.Kind != "mcp_oauth" || catalog.Plugins[0].Auth.Status != "available" {
		t.Fatalf("marketplace remote MCP auth = %+v", catalog.Plugins[0].Auth)
	}
	_, searchOut, err := svc.searchMCP(t.Context(), nil, pluginsearch.Input{Query: "alpha"})
	if err != nil || len(searchOut.Plugins) != 1 || searchOut.Plugins[0].ConnectLink != "jaz://plugin/alpha/connect" {
		t.Fatalf("marketplace search connect link = %+v, %v", searchOut, err)
	}
	if _, err := svc.Install(t.Context(), RepositoryInput{Repository: repoA, Paths: []string{"./plugins/alpha"}}); err != nil {
		t.Fatal(err)
	}
	// Installing same ID from a different repo must return ErrConflict.
	if _, err := svc.Install(t.Context(), RepositoryInput{Repository: repoB}); !errors.Is(err, ErrConflict) {
		t.Fatalf("cross-source conflict = %v, want ErrConflict", err)
	}
	// Push a new commit to repoA and refresh sources -> update_available becomes true.
	fixtureFiles(t, repoA, map[string]string{"plugins/alpha/plugin.json": `{"name":"alpha","displayName":"Alpha A2","version":"2.0.0"}`})
	fixtureGit(t, repoA, "add", "--all")
	testgit.Snapshot(t, repoA)
	if err := svc.RefreshSources(t.Context()); err != nil {
		t.Fatal(err)
	}
	got, err := svc.Get(t.Context(), "alpha", false)
	if err != nil || got.Source == nil || !got.Source.UpdateAvailable {
		t.Fatalf("expected UpdateAvailable after remote commit: %+v, %v", got, err)
	}
}

func TestMarketplaceRejectsDuplicatePluginIDs(t *testing.T) {
	repo := makeGitRepo(t, map[string]string{
		".agents/plugins/marketplace.json": `{"plugins":[{"name":"repeat","source":"./plugins/one"}]}`,
		".jaz-plugin/marketplace.json":     `{"plugins":[{"name":"repeat","source":"./plugins/two"}]}`,
		"plugins/one/plugin.json":          `{"name":"repeat","displayName":"First"}`,
		"plugins/two/plugin.json":          `{"name":"repeat","displayName":"Second"}`,
	})
	store := New(runtimefiles.New(t.TempDir()))
	if _, _, err := store.InspectSource(t.Context(), RepositoryInput{Repository: repo}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("accepted duplicate source IDs: %v", err)
	}
}

func TestMarketplacePublicAndAPIKeyPluginsInstallWithoutOAuth(t *testing.T) {
	repo := makeGitRepo(t, map[string]string{
		".agents/plugins/marketplace.json": `{"plugins":[{"name":"docs","source":"./plugins/docs"}]}`,
		".jaz-plugin/marketplace.json":     `{"plugins":[{"name":"reports","source":"./plugins/reports"}]}`,
		"plugins/docs/plugin.json":         `{"name":"docs","mcpAuth":"public","keywords":["reference"],"mcpServers":{"main":{"url":"https://docs.example/mcp","type":"http"}}}`,
		"plugins/reports/plugin.json":      `{"name":"reports","mcpAuth":"api_key","mcpServers":{"main":{"url":"https://reports.example/mcp","type":"http","headers":{"Authorization":"Bearer ${REPORTS_TEST_KEY}"},"variables":[{"name":"REPORTS_TEST_KEY","required":true,"secret":true}]}}}`,
	})
	t.Setenv("REPORTS_TEST_KEY", "")
	layout := runtimefiles.New(t.TempDir())
	db, err := sqlitestore.New(layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	svc := NewService(New(layout), db, nil, nil, nil, nil)
	if _, err := svc.AddSource(t.Context(), RepositoryInput{Repository: repo}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"docs", "reports"} {
		item, err := svc.Get(t.Context(), id, false)
		if err != nil || item.Installed || item.Auth != nil {
			t.Fatalf("browse %s: %+v, %v", id, item, err)
		}
		if _, err := svc.Install(t.Context(), RepositoryInput{PluginID: id}); err != nil {
			t.Fatal(err)
		}
		item, err = svc.Get(t.Context(), id, false)
		if err != nil || !item.Installed || item.Auth != nil {
			t.Fatalf("installed %s: %+v, %v", id, item, err)
		}
	}
	servers, err := svc.ListMCPServers()
	if err != nil || len(servers) != 1 || servers[0].Name != "docs:main" {
		t.Fatalf("MCP servers before a key is configured: %+v, %v", servers, err)
	}
	_, hits, err := svc.searchMCP(t.Context(), nil, pluginsearch.Input{Query: "reports"})
	if err != nil || len(hits.Plugins) != 1 || hits.Plugins[0].Status != "configuration_required" {
		t.Fatalf("reports must not appear ready without its API key: %+v, %v", hits, err)
	}
	t.Setenv("REPORTS_TEST_KEY", "fixture-environment-key")
	item, err := svc.Get(t.Context(), "reports", false)
	if err != nil || !item.ConfigSet["REPORTS_TEST_KEY"] {
		t.Fatalf("environment-configured reports: %+v, %v", item, err)
	}
	item, err = svc.SaveConfig(t.Context(), "reports", map[string]string{"REPORTS_TEST_KEY": "fixture-key"})
	if err != nil || !item.ConfigSet["REPORTS_TEST_KEY"] || item.Auth != nil {
		t.Fatalf("configured reports: %+v, %v", item, err)
	}
	servers, err = svc.ListMCPServers()
	if err != nil || len(servers) != 2 || servers[1].Name != "reports:main" || len(servers[1].Headers) != 1 || servers[1].Headers[0].Value != "Bearer fixture-key" {
		t.Fatalf("MCP servers after a key is configured: %+v, %v", servers, err)
	}
}

func TestRepositoryFallbackDiscoveryAndSafeFailures(t *testing.T) {
	repo := t.TempDir()
	fixtureGit(t, repo, "init", "--quiet")
	fixtureFiles(t, repo, map[string]string{
		"bundle/one/.codex-plugin/plugin.json": `{"name":"one"}`,
		"bundle/two/plugin.json":               `{"name":"two"}`,
	})
	fixtureGit(t, repo, "add", "--all")
	testgit.Snapshot(t, repo)
	store := New(runtimefiles.New(t.TempDir()))
	result, err := store.InstallRepository(context.Background(), RepositoryInput{Repository: repo})
	if err != nil || len(result.Plugins) != 2 {
		t.Fatalf("recursive discovery = %+v %v", result, err)
	}
	for _, input := range []RepositoryInput{{Repository: "--upload-pack=never"}, {Repository: "https://user:secret@example.invalid/plugins.git"}, {Repository: "ssh://user:secret@127.0.0.1:1/plugins.git"}, {Repository: repo, Ref: "--danger"}} {
		if _, err := store.InstallRepository(t.Context(), input); !errors.Is(err, ErrInvalid) || strings.Contains(err.Error(), "secret") {
			t.Fatalf("unsafe input = %v", err)
		}
	}
	if _, err := store.InstallRepository(t.Context(), RepositoryInput{Repository: filepath.Join(repo, "missing")}); err == nil || !strings.Contains(err.Error(), "backend machine needs access") {
		t.Fatalf("inaccessible repository = %v", err)
	}
	listed, err := store.List()
	var names []string
	for _, plugin := range listed {
		names = append(names, plugin.Name)
	}
	if err != nil || !slices.Equal(names, []string{"one", "two"}) {
		t.Fatalf("failed fetch changed installed packages: %+v %v", listed, err)
	}
}

func TestDisconnectAndRemoveClearPluginConnectionsAndMCPTokens(t *testing.T) {
	repo := makeGitRepo(t, map[string]string{
		"plugins/granola/plugin.json": `{"name":"granola","displayName":"Granola"}`,
		"plugins/granola/.mcp.json":   `{"mcpServers":{"granola":{"type":"http","url":"https://mcp.granola.ai/mcp"}}}`,
	})
	layout := runtimefiles.New(t.TempDir())
	db, err := sqlitestore.New(layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	connSvc := connections.NewService(connections.NewCatalog(nil), db)
	svc := NewService(New(layout), db, connSvc, nil, nil, nil)

	installed, err := svc.Install(t.Context(), RepositoryInput{Repository: repo})
	if err != nil {
		t.Fatal(err)
	}
	if auth := installed.Plugins[0].Auth; auth == nil || auth.Connected {
		t.Fatalf("install says auth = %+v, want a sign-in still to do", auth)
	}

	serverID := MCPServerID("granola", "granola")
	tokenKey := mcpconfig.OAuthConnectionID(serverID)
	legacyConn := integrations.Connection{
		ID:          "granola:https-mcp-granola-ai-mcp-legacy",
		Provider:    "granola",
		AccountID:   "https://mcp.granola.ai/mcp",
		AccountName: "Granola",
	}
	saveConnected := func() {
		t.Helper()
		if err := db.SaveConnection(t.Context(), legacyConn); err != nil {
			t.Fatal(err)
		}
		if err := db.SaveToken(t.Context(), tokenKey, integrationoauth.Token{AccessToken: "secret"}); err != nil {
			t.Fatal(err)
		}
	}

	// Disconnect must remove the legacy connection row, the MCP OAuth token, and
	// auto-uninstall a pure remote-MCP plugin so no ghost server remains.
	saveConnected()
	res, err := svc.DisconnectAccount(t.Context(), legacyConn.ID)
	if err != nil || !res.MCPServersChanged {
		t.Fatalf("DisconnectAccount = %+v, %v", res, err)
	}
	if _, ok, err := db.LoadToken(t.Context(), tokenKey); err != nil || ok {
		t.Fatalf("expected MCP OAuth token deleted after disconnect, ok=%v err=%v", ok, err)
	}
	if _, err := svc.Get(t.Context(), "granola", false); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected pure remote-MCP granola removed after disconnect, got err=%v", err)
	}

	// Reinstall + connect, then Remove must also disconnect accounts and wipe tokens
	// so reinstalling again starts disconnected.
	if _, err := svc.Install(t.Context(), RepositoryInput{Repository: repo}); err != nil {
		t.Fatal(err)
	}
	saveConnected()
	if err := svc.Remove(t.Context(), "granola"); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := db.LoadToken(t.Context(), tokenKey); err != nil || ok {
		t.Fatalf("expected MCP OAuth token deleted after remove, ok=%v err=%v", ok, err)
	}
	if _, err := svc.Install(t.Context(), RepositoryInput{Repository: repo}); err != nil {
		t.Fatal(err)
	}
	reinstalled, err := svc.Get(t.Context(), "granola", false)
	if err != nil || reinstalled.Auth == nil || reinstalled.Auth.Connected || len(reinstalled.Auth.Accounts) != 0 {
		t.Fatalf("expected reinstalled granola to start disconnected: %+v, %v", reinstalled.Auth, err)
	}

	// Official marketplace source cannot be deleted.
	if err := svc.RemoveSource(t.Context(), DefaultMarketplaceSourceID()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("RemoveSource(official) = %v, want ErrInvalid", err)
	}
}

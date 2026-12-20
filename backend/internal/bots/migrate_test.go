package bots

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol/botdoc"
)

func TestBotHomeMigrationOnlyMovesLegacyInstructionsOnce(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	newHome := func() string {
		t.Helper()
		home := t.TempDir()
		bot, err := store.CreateSession(storage.CreateSession{
			SourceType: storage.SourceBot,
			RuntimeRef: &storage.RuntimeRef{Cwd: home},
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := store.SaveBot(storage.BotRecord{ThreadID: bot.ID, Kind: KindBot}); err != nil {
			t.Fatal(err)
		}
		return home
	}
	legacy, scoped, empty := newHome(), newHome(), newHome()
	write(t, filepath.Join(legacy, "AGENTS.md"), "Legacy coordinator rules.")
	write(t, filepath.Join(scoped, "BOTS.md"), "Scoped coordinator rules.")
	write(t, filepath.Join(scoped, "AGENTS.md"), "Shared workspace rules.")
	if err := MigrateHomes(store); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(legacy, "AGENTS.md")); !os.IsNotExist(err) {
		t.Fatalf("legacy identity is still inherited by workers: %v", err)
	}
	write(t, filepath.Join(empty, "AGENTS.md"), "New workspace rules.")
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	store = reopened
	createdLater := newHome()
	write(t, filepath.Join(createdLater, "AGENTS.md"), "Later workspace rules.")
	if err := MigrateHomes(store); err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string]string{
		filepath.Join(legacy, "BOTS.md"):         "Legacy coordinator rules.",
		filepath.Join(scoped, "BOTS.md"):         "Scoped coordinator rules.",
		filepath.Join(scoped, "AGENTS.md"):       "Shared workspace rules.",
		filepath.Join(empty, "AGENTS.md"):        "New workspace rules.",
		filepath.Join(createdLater, "AGENTS.md"): "Later workspace rules.",
	} {
		if data, err := os.ReadFile(path); err != nil || string(data) != want {
			t.Fatalf("instructions at %s changed: %q, %v", path, data, err)
		}
	}
}

func TestImportBotDocumentsOnce(t *testing.T) {
	service, store, _ := newHomeService(t)
	ctx := t.Context()
	syncBot, err := service.Create(ctx, CreateBot{Name: "Sync", Prompt: "My original role."})
	if err != nil {
		t.Fatal(err)
	}
	peer, err := service.Create(ctx, CreateBot{Name: "Other"})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SaveLoop(loops.Loop{ID: "sync", Name: "Granola to CRM sync", BotID: syncBot.ID, Status: loops.StatusPaused, WorkspaceID: storage.LocalWorkspaceID}); err != nil {
		t.Fatal(err)
	}
	const rules = "This bot's role is Granola-to-CRM synchronization.\n"
	write(t, filepath.Join(store.RootDir(), "BOTS.md"), rules)
	home := homeOf(t, store, syncBot.ID)
	write(t, filepath.Join(home, "BOTS.md"), "Keep this.")
	write(t, filepath.Join(home, "MEMORY.md"), "Notes\n")
	write(t, filepath.Join(homeOf(t, store, peer.ID), "BOTS.md"), "Private.")
	if err := MigrateHomes(store); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(home, "MEMORY.md"), "Stale")
	for _, tc := range []struct{ id, kind, body string }{
		{syncBot.ID, "bots", "My original role.\n\nKeep this.\n\n" + rules},
		{syncBot.ID, "memory", "Notes\n"},
		{peer.ID, "bots", "Private."},
	} {
		row, found, err := store.GetLocalInstruction(ctx, "bot", tc.id, tc.kind)
		if err != nil || !found || row.BodyMD != tc.body || row.Version == "" {
			t.Fatalf("import %s: %+v, %v", tc.kind, row, err)
		}
	}
	files, err := service.Files(t.Context(), syncBot.ID)
	if err != nil || files[1].Content != "Notes\n" {
		t.Fatalf("files = %+v, %v", files, err)
	}
	for _, file := range files {
		if _, err := service.SaveFile(ctx, syncBot.ID, file.Name, botdoc.Edit{Version: file.Version}); err != nil {
			t.Fatal(err)
		}
	}
	write(t, filepath.Join(homeOf(t, store, peer.ID), "MEMORY.md"), "Late")
	if err := MigrateHomes(store); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{syncBot.ID, peer.ID} {
		docs, err := service.Files(t.Context(), id)
		if err != nil || docs[1].Content != "" || id == syncBot.ID && docs[0].Content != "" {
			t.Fatalf("reimported legacy data: %+v, %v", docs, err)
		}
	}
}

package apps_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/apps"
	"github.com/gluonfield/jaz/backend/internal/provider"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol/appbundle"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
	"golang.org/x/sync/errgroup"
)

type fakeProvider struct {
	reply string
}

func (f fakeProvider) Complete(_ context.Context, _ provider.Request) (provider.Response, error) {
	return provider.Response{
		Message: provider.AssistantMessage(f.reply, nil),
		Usage:   provider.Usage{InputTokens: 10, OutputTokens: 5},
	}, nil
}

func (f fakeProvider) StreamComplete(_ context.Context, _ provider.Request) (<-chan provider.Event, error) {
	return nil, errors.New("unused")
}

type fakeTools struct {
	lastTool string
}

func (f *fakeTools) CallAppBridgeTool(_ context.Context, name string, _ json.RawMessage) (*mcpsdk.CallToolResult, error) {
	f.lastTool = name
	return &mcpsdk.CallToolResult{Content: []mcpsdk.Content{&mcpsdk.TextContent{Text: "ok"}}}, nil
}

func TestLocalAppsLifecycleKVTicketsAndAI(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	workspace := filepath.Join(root, "workspace")
	if err := os.MkdirAll(workspace, 0o755); err != nil {
		t.Fatal(err)
	}
	store, err := sqlite.New(root)
	if err != nil {
		t.Fatalf("sqlite.New: %v", err)
	}
	defer store.Close()

	tools := &fakeTools{}
	svc := apps.NewService(store, store, fakeProvider{reply: "hello from ai"}, tools, root, workspace)

	bundle1, err := appbundle.PackFiles(appbundle.Manifest{
		Format:       appbundle.Format,
		Title:        "Budget App",
		Kind:         appbundle.KindArtifact,
		Entry:        "index.html",
		Capabilities: []string{appbundle.CapStoragePersonal, appbundle.CapAIComplete, appbundle.CapToolsCall},
		AllowedTools: []string{"crm_search"},
	}, map[string][]byte{
		"index.html": []byte("<h1>Budget v1</h1>"),
	})
	if err != nil {
		t.Fatalf("PackFiles v1: %v", err)
	}

	draft1, err := svc.StageDraft(ctx, bundle1, apps.AppSource{})
	if err != nil {
		t.Fatalf("StageDraft: %v", err)
	}

	// Wrong SHA must fail closed.
	if _, _, err := svc.PublishFromDraft(ctx, apps.PublishInput{
		RequestedID:  "new",
		DraftID:      draft1.ID,
		BundleSHA256: "0000000000000000000000000000000000000000000000000000000000000000",
	}); !errors.Is(err, storage.ErrAppDraftMismatch) {
		t.Fatalf("expected ErrAppDraftMismatch, got %v", err)
	}

	app, isNew, err := svc.PublishFromDraft(ctx, apps.PublishInput{
		RequestedID:  "new",
		DraftID:      draft1.ID,
		BundleSHA256: draft1.BundleSHA256,
		Visibility:   storage.AppVisibilityPrivate,
	})
	if err != nil {
		t.Fatalf("PublishFromDraft v1: %v", err)
	}
	if !isNew || app.CurrentVersion != 1 {
		t.Fatalf("unexpected publish result: isNew=%v app=%+v", isNew, app)
	}

	// Ticket + bundle content serving.
	ticket, err := svc.IssueTicket(ctx, app.ID, "http://127.0.0.1:4242")
	if err != nil {
		t.Fatalf("IssueTicket: %v", err)
	}
	claims, err := svc.ParseTicket(ticket.Ticket)
	if err != nil {
		t.Fatalf("ParseTicket: %v", err)
	}
	fileRead, err := svc.ReadBundleFile(ctx, claims, "index.html")
	if err != nil || string(fileRead.Data) != "<h1>Budget v1</h1>" {
		t.Fatalf("ReadBundleFile: %q err=%v", string(fileRead.Data), err)
	}

	// Personal KV works with optimistic concurrency; shared KV is disabled locally.
	if _, _, err := svc.PutKV(ctx, app.ID, storage.AppKVScopeShared, "k", "v", nil); !errors.Is(err, apps.ErrSharedKVDisabled) {
		t.Fatalf("expected ErrSharedKVDisabled, got %v", err)
	}
	kv1, rev1, err := svc.PutKV(ctx, app.ID, storage.AppKVScopePersonal, "theme", "warm", nil)
	if err != nil || rev1 != 1 || kv1.Value != "warm" {
		t.Fatalf("PutKV: %+v rev=%d err=%v", kv1, rev1, err)
	}
	stale := int64(99)
	if _, curRev, err := svc.PutKV(ctx, app.ID, storage.AppKVScopePersonal, "theme", "cool", &stale); !errors.Is(err, storage.ErrAppKVConflict) || curRev != 1 {
		t.Fatalf("expected ErrAppKVConflict with curRev=1, got curRev=%d err=%v", curRev, err)
	}

	// AI completion & strict tool allowlist.
	aiRes, err := svc.AIComplete(ctx, app.ID, apps.AICompleteRequest{Prompt: "hi"})
	if err != nil || aiRes.Text != "hello from ai" {
		t.Fatalf("AIComplete: %+v err=%v", aiRes, err)
	}
	if _, err := svc.CallTool(ctx, app.ID, "not_allowed", nil); !errors.Is(err, apps.ErrToolNotAllowed) {
		t.Fatalf("expected ErrToolNotAllowed, got %v", err)
	}
	if _, err := svc.CallTool(ctx, app.ID, "crm_search", json.RawMessage(`{"q":"test"}`)); err != nil || tools.lastTool != "crm_search" {
		t.Fatalf("CallTool allowed failed: tool=%q err=%v", tools.lastTool, err)
	}

	// A copy opens in a new thread with the bundle files and none of the KV.
	threadCopy, err := svc.CopyToThread(ctx, app.ID, "")
	if err != nil {
		t.Fatalf("CopyToThread: %v", err)
	}
	if threadCopy.Thread.RuntimeRef == nil || threadCopy.Thread.RuntimeRef.Cwd == "" || len(threadCopy.HydratedFiles) < 2 {
		t.Fatalf("unexpected copy: %+v", threadCopy)
	}
	if _, err := os.Stat(filepath.Join(threadCopy.Thread.RuntimeRef.Cwd, "index.html")); err != nil {
		t.Fatalf("expected hydrated index.html: %v", err)
	}

	previous, err := store.GetAppBundle(ctx, app.ID)
	if err != nil {
		t.Fatal(err)
	}
	updatedBundle, err := appbundle.PackFiles(bundle1.Manifest, map[string][]byte{"index.html": []byte("<h1>Updated budget</h1>")})
	if err != nil {
		t.Fatal(err)
	}
	draft, err := svc.StageDraft(ctx, updatedBundle, apps.AppSource{TargetAppID: app.ID})
	if err != nil {
		t.Fatal(err)
	}
	updated, isNew, err := svc.PublishFromDraft(ctx, apps.PublishInput{
		RequestedID: app.ID, DraftID: draft.ID, BundleSHA256: draft.BundleSHA256,
	})
	if err != nil || isNew || updated.ID != app.ID || updated.BundleSHA256 != draft.BundleSHA256 {
		t.Fatalf("update in place: %+v new=%v err=%v", updated, isNew, err)
	}
	if _, err := os.Stat(previous.StorageDir); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("superseded bundle directory still exists: %v", err)
	}
	if _, err := svc.ReadBundleFile(ctx, claims, "index.html"); !errors.Is(err, storage.ErrAppNotFound) {
		t.Fatalf("superseded ticket can still read content: %v", err)
	}
	newTicket, err := svc.IssueTicket(ctx, app.ID, "http://127.0.0.1:4242")
	if err != nil {
		t.Fatal(err)
	}
	claims, err = svc.ParseTicket(newTicket.Ticket)
	if err != nil {
		t.Fatal(err)
	}
	fileRead, err = svc.ReadBundleFile(ctx, claims, "index.html")
	if err != nil || string(fileRead.Data) != "<h1>Updated budget</h1>" {
		t.Fatalf("updated content: %q, %v", fileRead.Data, err)
	}
	if entry, err := svc.GetKV(ctx, app.ID, storage.AppKVScopePersonal, "theme"); err != nil || entry.Value != "warm" {
		t.Fatalf("update lost personal storage: %+v, %v", entry, err)
	}

	// Delete immediately invalidates ticket reads.
	if err := svc.DeleteApp(ctx, app.ID); err != nil {
		t.Fatalf("DeleteApp: %v", err)
	}
	if _, err := svc.ReadBundleFile(ctx, claims, "index.html"); !errors.Is(err, storage.ErrAppNotFound) {
		t.Fatalf("expected deleted app read to fail closed, got %v", err)
	}
}

func TestBoardIsAnAppThatHoldsNoBundle(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	store, err := sqlite.New(root)
	if err != nil {
		t.Fatalf("sqlite.New: %v", err)
	}
	defer store.Close()
	svc := apps.NewService(store, store, nil, nil, root, root)

	if _, err := svc.CreateBoard(ctx, "  "); err == nil {
		t.Fatal("a board without a title was created")
	}
	board, err := svc.CreateBoard(ctx, "  Desk  ")
	if err != nil || board.Kind != storage.AppKindBoard || board.Title != "Desk" || board.CurrentVersion != 0 {
		t.Fatalf("CreateBoard: %+v err=%v", board, err)
	}
	listed, err := svc.ListApps(ctx, storage.AppListFilter{Query: "Desk"})
	if err != nil || len(listed) != 1 || listed[0].ID != board.ID {
		t.Fatalf("a board must list in the library before it holds anything: %+v err=%v", listed, err)
	}
	if _, err := svc.PublishLoopApp(ctx, board.ID, "Desk", "<p>hi</p>", "", nil); !errors.Is(err, storage.ErrAppConflict) {
		t.Fatalf("publishing a bundle into a board: %v", err)
	}

	title := "Ops"
	renamed, err := svc.UpdateApp(ctx, board.ID, storage.AppPatch{Title: &title})
	if err != nil || renamed.Title != "Ops" {
		t.Fatalf("rename: %+v err=%v", renamed, err)
	}
	if err := svc.DeleteApp(ctx, board.ID); err != nil {
		t.Fatalf("DeleteApp: %v", err)
	}
	if _, err := svc.GetApp(ctx, board.ID); !errors.Is(err, storage.ErrAppNotFound) {
		t.Fatalf("deleted board: %v", err)
	}
}

func TestSavingTheSameSourceKeepsOneApp(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	store, err := sqlite.New(root)
	if err != nil {
		t.Fatalf("sqlite.New: %v", err)
	}
	defer store.Close()
	svc := apps.NewService(store, store, nil, nil, root, root)

	document := func(markdown string) appbundle.Bundle {
		bundle, err := appbundle.PackFiles(appbundle.Manifest{
			Format: appbundle.Format,
			Title:  "Report",
			Kind:   appbundle.KindDocument,
			Entry:  "index.md",
		}, map[string][]byte{"index.md": []byte(markdown)})
		if err != nil {
			t.Fatalf("PackFiles: %v", err)
		}
		return bundle
	}
	library := func() []storage.App {
		listed, err := svc.ListApps(ctx, storage.AppListFilter{Kind: storage.AppKindDocument})
		if err != nil {
			t.Fatalf("ListApps: %v", err)
		}
		return listed
	}

	const savers = 8
	ids := make(chan string, savers)
	var group errgroup.Group
	for range savers {
		group.Go(func() error {
			app, _, err := svc.PublishBundle(ctx, document("# Report"), apps.AppSource{ThreadID: "thread", Key: "docs/report.md"})
			ids <- app.ID
			return err
		})
	}
	if err := group.Wait(); err != nil {
		t.Fatalf("saving at once: %v", err)
	}
	close(ids)
	saved := library()
	if len(saved) != 1 || saved[0].CurrentVersion != 1 || saved[0].SourceKey != "docs/report.md" {
		t.Fatalf("saving one document %d times at once: %+v", savers, saved)
	}
	for id := range ids {
		if id != saved[0].ID {
			t.Fatalf("a save returned app %s, the library holds %s", id, saved[0].ID)
		}
	}

	edited, isNew, err := svc.PublishBundle(ctx, document("# Report\n\nEdited."), apps.AppSource{ThreadID: "thread", Key: "docs/report.md"})
	if err != nil || isNew || edited.ID != saved[0].ID || edited.CurrentVersion != 2 {
		t.Fatalf("saving the edited document: %+v new=%v err=%v", edited, isNew, err)
	}
	unchanged, _, err := svc.PublishBundle(ctx, document("# Report\n\nEdited."), apps.AppSource{TargetAppID: edited.ID, ThreadID: "thread", Key: "docs/report.md"})
	if err != nil || unchanged.CurrentVersion != 2 {
		t.Fatalf("saving an app's own content again: %+v err=%v", unchanged, err)
	}
	for _, other := range [][2]string{{"thread", "docs/other.md"}, {"other-thread", "docs/report.md"}} {
		if _, isNew, err := svc.PublishBundle(ctx, document("# Report"), apps.AppSource{ThreadID: other[0], Key: other[1]}); err != nil || !isNew {
			t.Fatalf("saving %v: new=%v err=%v", other, isNew, err)
		}
	}
	if len(library()) != 3 {
		t.Fatalf("another document and another thread each keep their own app: %+v", library())
	}

	if err := svc.DeleteApp(ctx, edited.ID); err != nil {
		t.Fatalf("DeleteApp: %v", err)
	}
	again, isNew, err := svc.PublishBundle(ctx, document("# Report"), apps.AppSource{ThreadID: "thread", Key: "docs/report.md"})
	if err != nil || !isNew || again.ID == edited.ID || again.CurrentVersion != 1 || len(library()) != 3 {
		t.Fatalf("saving a removed document again: %+v new=%v err=%v", again, isNew, err)
	}
}
